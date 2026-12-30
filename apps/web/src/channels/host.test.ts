// The channel host over the real Core module and a fake Beacon (home-api.md section 9).
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createCoreRuntime, instantiateCore, type ChannelOp, type WasmCoreClient } from "@om/core-wasm";
import { createMemoryKv, createMemoryProvider, type MemoryKv } from "@om/core-wasm/test-support";
import { createPublicationClient } from "@om/provider-http";
import { HomeError, encodeHomeError, quotaDetail } from "@om/home-wire";
import { asProfileId, type ProfileExecutionContext } from "@om/platform-api";
import { CHANNEL_BACKOFF_MS, CHANNEL_REFRESH_MS, createChannelStore, type ChannelPorts } from "./host";
import { DEFAULT_CHANNEL_PREFS } from "./prefs";
import { problemOf, type ChannelCore } from "./mirror";
import { createFakeBeacon, type FakeBeacon } from "./test-support";
import type { ChannelStore } from "./types";

const wasm = new URL("../../../../packages/om-core-wasm/dist/om_wasm.wasm", import.meta.url);
const PROFILE = asProfileId("me");

/**
 * Lets a set number of steps that change something durable happen (a Core change, a stored value, an upload or removal), then every later
 * call fails: the tab died. Reads change nothing, so cutting beside one is the same as cutting between its neighbours.
 */
interface Fuse { left: number }
const burn = (f: Fuse, changes: boolean): void => {
  if (f.left <= 0) throw new Error("the tab died");
  if (changes) f.left--;
};
const DURABLE: ReadonlySet<ChannelOp["kind"]> = new Set(["create", "post", "edit", "retract", "discuss", "rotate", "uploaded", "sync", "delete", "add_poster", "remove_poster", "join", "renew", "publish_follower_key"]);

interface Device {
  readonly kv: MemoryKv;
  readonly beacon: FakeBeacon;
  readonly rt: WasmCoreClient;
  readonly ctx: ProfileExecutionContext;
  readonly store: ChannelStore;
  readonly fuse: Fuse;
  time: number;
}

/** A fresh runtime and store over what is already stored: opening the app. Effects are counted before and after they happen. */
async function openApp(kv: MemoryKv, beacon: FakeBeacon, others: readonly FakeBeacon[] = [], ports: Partial<ChannelPorts> = {}): Promise<Device> {
  const at = (url: string): FakeBeacon => others.find((b) => b.url === url) ?? beacon;
  const rt = await createCoreRuntime({
    core: await instantiateCore(readFileSync(wasm)), provider: createMemoryProvider(), storage: () => kv, autoDrain: false,
    home: { tier: "none", observers: ["no_third_party"], migrationAvailable: false, clientOriginChoice: ["default_origin"] },
  });
  const ctx = await rt.openProfile(PROFILE);
  const fuse: Fuse = { left: Number.POSITIVE_INFINITY };
  const around = async <T>(changes: boolean, work: () => Promise<T>): Promise<T> => {
    burn(fuse, false);
    const out = await work();
    burn(fuse, changes); // thrown here: the step happened and nothing after it did
    return out;
  };
  const d = { kv, beacon, rt, ctx, fuse, time: 1_800_000_000_000 } as Device & { store: ChannelStore };
  const core: ChannelCore = (op) => around(DURABLE.has(op.kind), () => rt.channels.do(ctx, op));
  (d as { store: ChannelStore }).store = createChannelStore({
    core,
    kv: {
      get: (k) => kv.get(k), list: () => kv.list(),
      put: (k, v) => around(true, () => kv.put(k, v)),
      delete: (k) => around(true, () => kv.delete(k)),
    },
    beacon: (url) => Promise.resolve(createPublicationClient({ config: { baseUrl: url }, admission: new Uint8Array(32), fetch: (i, init) => around((init?.method ?? "GET") !== "GET", () => at(url).fetch(i, init)) })),
    ownBeacon: () => Promise.resolve(beacon.url),
    origin: "https://om.example",
    now: () => d.time,
    ...ports,
  });
  return d;
}

const newDevice = (beacon = createFakeBeacon()): Promise<Device> => openApp(createMemoryKv(), beacon);
const copy = (kv: MemoryKv): MemoryKv => {
  const out = createMemoryKv();
  for (const [k, v] of kv.snapshot()) void out.put(k, v);
  return out;
};
const only = (d: Device) => {
  const c = d.store.getSnapshot().channels[0];
  if (c === undefined) throw new Error("no channel");
  return c;
};
async function made(d: Device): Promise<string> {
  const r = await d.store.create("News", "Daily");
  if (!("id" in r)) throw new Error(r.problem);
  return r.id;
}
const photoOf = (length: number) => ({ bytes: Uint8Array.from({ length }, (_, i) => (i * 31) & 255), mediaType: "image/jpeg" as const, width: 40, height: 30 });
/** What a stranger with the link sees. */
async function seenBy(beacon: FakeBeacon, link: string): Promise<string[]> {
  const f = await newDevice(beacon);
  const r = await f.store.preview(link);
  if (!("channel" in r)) throw new Error(r.problem);
  return r.channel.posts.map((p) => (p.retracted ? "(taken back)" : p.text));
}
const reads = (b: FakeBeacon): number => b.log.filter((l) => l.startsWith("GET")).length;
const restore = async (from: Device, beacon: FakeBeacon): Promise<Device> => {
  const plan = from.rt.backupPlan();
  const key = new Uint8Array(32).fill(7);
  const file = from.rt.exportBackup(from.ctx, plan, key);
  const to = await newDevice(beacon);
  await to.rt.importBackup(to.ctx, file, key);
  // The store reads the channel list when it is first used, so this is the app opened after the restore.
  return openApp(to.kv, beacon);
};

/**
 * Cuts `act` off before and after every effect it has (Core call, stored value, request), opens the app again each time and hands the
 * new device to `check`. Returns how many cut points there were.
 */
async function cutEverywhere(base: Device, act: (d: Device) => Promise<unknown>, check: (d: Device, cut: number) => Promise<void>): Promise<number> {
  for (let cut = 0; ; cut++) {
    const kv = copy(base.kv);
    const beacon = base.beacon.clone();
    const d = await openApp(kv, beacon);
    await d.store.resume();
    d.fuse.left = cut;
    await act(d).catch(() => undefined);
    const finished = d.fuse.left > 0;
    await check(await openApp(kv, beacon), cut);
    if (finished) return cut;
  }
}

describe.skipIf(!existsSync(wasm))("channels over the real Core", () => {
  it("is written by the owner and read, edited and taken back under a follower's eyes", async () => {
    const owner = await newDevice();
    const id = await made(owner);
    expect(await owner.store.post(id, "first")).toEqual({ kind: "sent" });
    const link = only(owner).link;

    const f = await newDevice(owner.beacon);
    await f.store.resume();
    const quiet = owner.beacon.log.length;
    await f.store.resume();
    expect(owner.beacon.log.length).toBe(quiet); // nothing is asked before a link is opened
    const preview = await f.store.preview(link);
    expect("channel" in preview && preview.channel.name).toBe("News");
    expect(f.kv.snapshot().size).toBe(0); // a preview keeps nothing
    expect(await f.store.follow(link)).toEqual({});
    expect(only(f).unread).toBe(0);

    expect(await owner.store.post(id, "second")).toEqual({ kind: "sent" });
    await f.store.open(id);
    expect(only(f).posts.map((p) => p.text)).toEqual(["first", "second"]);
    expect(only(f).unread).toBe(1);
    await f.store.markRead(id);
    expect(only(f).unread).toBe(0);

    const [one, two] = only(owner).posts;
    expect(await owner.store.edit(id, one?.postId ?? "", "first, fixed")).toEqual({ kind: "sent" });
    expect(await owner.store.retract(id, two?.postId ?? "")).toEqual({ kind: "sent" });
    await f.store.open(id);
    expect(only(f).posts.map((p) => [p.text, p.edited, p.retracted])).toEqual([["first, fixed", true, false], ["", false, true]]);
    expect(only(f).lastPost?.text).toBe("first, fixed");

    // Kept across a restart, readable offline.
    owner.beacon.offline = true;
    const again = await openApp(f.kv, owner.beacon);
    await again.store.resume();
    expect(only(again).lastPost?.text).toBe("first, fixed");
    await again.store.open(id);
    expect(only(again).posts).toHaveLength(2);
    expect(only(again).problem).toBe("offline");
    await again.store.unfollow(id);
    expect([...again.kv.snapshot().keys()].filter((k) => k.startsWith("ui/"))).toEqual(["ui/channels/holds"].filter((k) => again.kv.snapshot().has(k)));
  });

  it("stores a photo on the owner's Beacon, shows it to a follower, keeps it on an edit and removes it when taken back (ADR-0452)", async () => {
    const owner = await newDevice();
    const id = await made(owner);
    const photo = photoOf(150_000);
    expect(await owner.store.post(id, "", photo)).toEqual({ kind: "sent" });
    const postId = only(owner).posts[0]?.postId ?? "";
    expect(only(owner).posts[0]?.photos).toHaveLength(1);

    const f = await newDevice(owner.beacon);
    await f.store.follow(only(owner).link);
    const read = await f.store.photo(id, postId, 0);
    expect("bytes" in read && [read.mediaType, Buffer.from(read.bytes).equals(Buffer.from(photo.bytes))]).toEqual(["image/jpeg", true]);
    const stored = owner.beacon.pages.size;

    expect(await owner.store.edit(id, postId, "a caption")).toEqual({ kind: "sent" });
    await f.store.open(id);
    expect(only(f).posts.map((p) => [p.text, p.photos?.length])).toEqual([["a caption", 1]]);

    expect(await owner.store.retract(id, postId)).toEqual({ kind: "sent" });
    expect(owner.beacon.pages.size).toBe(stored - 3); // the photo's three pages are gone
    await f.store.open(id);
    expect(await f.store.photo(id, postId, 0)).toEqual({ problem: "not_found" });
    expect([...owner.kv.snapshot().keys()].filter((k) => k.includes("unstore/"))).toEqual([]);
  });

  it("signs nothing when the photo cannot be stored", async () => {
    const owner = await newDevice();
    const id = await made(owner);
    owner.beacon.offline = true;
    const r = await owner.store.post(id, "with a photo", photoOf(10));
    expect(r.kind).toBe("refused");
    expect(only(owner).posts).toEqual([]);
  });

  it("names a discussion group to readers, and keeps, changes and removes it (ADR-0439)", async () => {
    const owner = await newDevice();
    const id = await made(owner);
    const group = "07".repeat(32);
    const f = await newDevice(owner.beacon);
    expect(await f.store.follow(only(owner).link)).toEqual({});
    expect(only(f).discussion).toBeUndefined();

    expect(await owner.store.setDiscussion(id, group)).toEqual({ kind: "sent" });
    expect(only(owner).discussion).toBe(group);
    expect(only(owner).waiting).toBe(false);
    await f.store.open(id);
    expect(only(f).discussion).toBe(group);
    // Kept across a restart, without asking the Beacon.
    owner.beacon.offline = true;
    const again = await openApp(f.kv, owner.beacon);
    await again.store.resume();
    expect(only(again).discussion).toBe(group);
    owner.beacon.offline = false;
    expect(await owner.store.post(id, "after")).toEqual({ kind: "sent" });
    await f.store.open(id);
    expect([only(f).discussion, only(f).posts.map((p) => p.text)]).toEqual([group, ["after"]]);

    expect(await owner.store.setDiscussion(id, "not an id")).toMatchObject({ kind: "refused" });
    expect(await owner.store.setDiscussion(id, null)).toEqual({ kind: "sent" });
    expect(only(owner).discussion).toBeUndefined();
    await f.store.open(id);
    expect(only(f).discussion).toBeUndefined();
  });

  it("asks a followed channel when opened, and otherwise at most every 15 minutes", async () => {
    const owner = await newDevice();
    const id = await made(owner);
    await owner.store.post(id, "a");
    const f = await newDevice(owner.beacon.clone());
    await f.store.follow(only(owner).link);
    const start = reads(f.beacon);
    await f.store.refreshDue();
    f.time += CHANNEL_REFRESH_MS - 1;
    await f.store.refreshDue();
    expect(reads(f.beacon)).toBe(start);
    f.time += 1;
    await f.store.refreshDue();
    const after = reads(f.beacon);
    expect(after).toBeGreaterThan(start);
    await f.store.refreshDue();
    expect(reads(f.beacon)).toBe(after);
    await f.store.open(id);
    expect(reads(f.beacon)).toBeGreaterThan(after);
  });

  it("leaves a held or limited Beacon alone, and names each state", async () => {
    const owner = await newDevice();
    const id = await made(owner);
    await owner.store.post(id, "a");
    const link = only(owner).link;
    const beacon = owner.beacon.clone();
    const f = await newDevice(beacon);
    await f.store.follow(link);

    beacon.rateLimit = 120;
    await f.store.open(id);
    expect([only(f).problem, only(f).retryAtMs]).toEqual(["held", f.time + 120_000]);
    let asked = reads(beacon);
    await f.store.open(id);
    expect(reads(beacon)).toBe(asked);
    beacon.rateLimit = undefined;
    f.time += 120_000;
    await f.store.open(id);
    expect(only(f).problem).toBeUndefined();

    beacon.heldReads = true;
    await f.store.open(id);
    asked = reads(beacon);
    expect(only(f).problem).toBe("held");
    await f.store.open(id);
    expect(reads(beacon)).toBe(asked);
    beacon.heldReads = false;
    f.time += CHANNEL_REFRESH_MS;

    beacon.old = true;
    expect(await f.store.preview(link)).toMatchObject({ followed: true });
    expect(await (await newDevice(beacon)).store.preview(link)).toMatchObject({ problem: "beacon_old" });
    expect(await (await newDevice(beacon)).store.create("x", "")).toEqual({ problem: "beacon_old" });
    beacon.old = false;

    const wrong = link.replace(/~(.)/, (_m, c: string) => `~${c === "A" ? "B" : "A"}`);
    expect(await (await newDevice(beacon)).store.preview(wrong)).toMatchObject({ problem: "link_mismatch" });

    expect(await owner.store.remove(id)).toEqual({});
    expect(owner.store.getSnapshot().channels).toEqual([]);
    expect(await (await newDevice(owner.beacon)).store.preview(link)).toMatchObject({ problem: "not_found" });
    for (const k of [...beacon.pages.keys()]) beacon.pages.delete(k);
    await f.store.open(id);
    expect(only(f).problem).toBe("deleted");
  });

  it("keeps a post signed while offline and sends the same bytes later", async () => {
    const owner = await newDevice();
    const id = await made(owner);
    await owner.store.post(id, "a");
    owner.beacon.offline = true;
    expect(await owner.store.post(id, "b")).toEqual({ kind: "waiting", problem: "offline" });
    expect(only(owner).waiting).toBe(true);
    expect(only(owner).posts.map((p) => p.text)).toEqual(["a", "b"]);
    expect(await owner.store.post(id, "c")).toEqual({ kind: "refused", problem: "offline" });
    owner.beacon.offline = false;
    const again = await openApp(owner.kv, owner.beacon);
    await again.store.resume();
    expect(only(again).waiting).toBe(false);
    expect(await seenBy(owner.beacon, only(again).link)).toEqual(["a", "b"]);

    // Writes held for free use: the post waits, and nothing more is sent until the hold is over.
    owner.beacon.heldWrites = true;
    expect(await again.store.post(id, "c")).toEqual({ kind: "waiting", problem: "held" });
    expect(only(again).retryAtMs).toBe(again.time + CHANNEL_BACKOFF_MS);
    const sent = owner.beacon.log.length;
    expect(await again.store.post(id, "d")).toEqual({ kind: "refused", problem: "held" });
    expect(owner.beacon.log.length).toBe(sent);
    owner.beacon.heldWrites = false;
    again.time += CHANNEL_BACKOFF_MS;
    expect(await again.store.post(id, "d")).toEqual({ kind: "sent" });
    expect(await seenBy(owner.beacon, only(again).link)).toEqual(["a", "b", "c", "d"]);
  });

  it("resumes a new channel and its first post after a stop at any step", async () => {
    const base = await newDevice();
    const cuts = await cutEverywhere(base, async (d) => {
      const id = await made(d);
      await d.store.post(id, "one");
    }, async (d, cut) => {
      await d.store.resume();
      const c = d.store.getSnapshot().channels[0];
      if (c === undefined) return; // stopped before Core stored it
      expect(await d.store.post(c.id, "two"), `cut ${String(cut)}`).toEqual({ kind: "sent" });
      const seen = await seenBy(d.beacon, only(d).link);
      expect([["one", "two"], ["two"]], `cut ${String(cut)}`).toContainEqual(seen);
      expect(d.beacon.log.length).toBeGreaterThan(0);
    });
    expect(cuts).toBeGreaterThanOrEqual(8); // intent, create, record, control log, post, two uploads, confirmations
  }, 120_000);

  it("resumes a post after a reopen, stopped at any step, without doubling or losing an entry", async () => {
    const base = await newDevice();
    const id = await made(base);
    await base.store.post(id, "one");
    const cuts = await cutEverywhere(base, (d) => d.store.post(id, "two"), async (d, cut) => {
      await d.store.resume();
      expect(await d.store.post(id, "three"), `cut ${String(cut)}`).toEqual({ kind: "sent" });
      const seen = await seenBy(d.beacon, only(d).link);
      expect([["one", "two", "three"], ["one", "three"]], `cut ${String(cut)}`).toContainEqual(seen);
      expect(only(d).posts.map((p) => p.text), `cut ${String(cut)}`).toEqual(seen);
    });
    expect(cuts).toBeGreaterThanOrEqual(4); // read back, post, upload, keep, confirm
  }, 120_000);

  it("finishes a removal stopped at any step", async () => {
    const base = await newDevice();
    const id = await made(base);
    await base.store.post(id, "one");
    await cutEverywhere(base, (d) => d.store.remove(id), async (d, cut) => {
      await d.store.resume();
      const c = d.store.getSnapshot().channels[0];
      if (c !== undefined) {
        expect(await d.store.post(id, "still here"), `cut ${String(cut)}`).toEqual({ kind: "sent" }); // the removal was never begun
      } else {
        expect(d.beacon.pages.size, `cut ${String(cut)}`).toBe(0);
        expect([...d.kv.snapshot().keys()].filter((k) => k.startsWith("ui/channels/")), `cut ${String(cut)}`).toEqual([]);
      }
    });
  }, 120_000);

  it("reads the logs back after a restore from a backup, stopped at any step", async () => {
    const owner = await newDevice();
    const id = await made(owner);
    await owner.store.post(id, "one");
    const backedUp = copy(owner.kv);
    const old = await openApp(backedUp, owner.beacon);
    await owner.store.post(id, "two"); // after the backup
    const restored = await restore(old, owner.beacon);
    await restored.store.resume();
    expect(only(restored).link).toBe("");
    await cutEverywhere(restored, (d) => d.store.post(id, "three"), async (d, cut) => {
      await d.store.resume();
      expect(await d.store.post(id, "four"), `cut ${String(cut)}`).toEqual({ kind: "sent" });
      const seen = await seenBy(d.beacon, only(d).link);
      expect([["one", "two", "three", "four"], ["one", "two", "four"]], `cut ${String(cut)}`).toContainEqual(seen);
    });
  }, 120_000);

  it("moves to the next key on its own, stopped at any step", async () => {
    const base = await newDevice();
    const id = await made(base);
    for (let i = 0; i < 500; i++) expect((await base.store.post(id, `p${String(i)}`)).kind).toBe("sent");
    await cutEverywhere(base, (d) => d.store.post(id, "next"), async (d, cut) => {
      await d.store.resume();
      expect(await d.store.post(id, "last"), `cut ${String(cut)}`).toEqual({ kind: "sent" });
      const seen = await seenBy(d.beacon, only(d).link);
      expect(seen.slice(499), `cut ${String(cut)}`).toContainEqual("last");
      expect(seen.length, `cut ${String(cut)}`).toBeGreaterThanOrEqual(501);
    });
  }, 230_000);
});

describe("a Beacon's quota answer", () => {
  it("tells a full channel (storage) from a free-use hold", () => {
    expect(problemOf({ kind: "home", name: "quota", retryable: false, quotaClass: 4 })).toBe("full");
    expect(problemOf({ kind: "home", name: "quota", retryable: true, quotaClass: 3 })).toBe("held");
    expect(problemOf({ kind: "home", name: "quota", retryable: true })).toBe("held");
  });
});

describe("the publication client's quota class", () => {
  it("is read from the Beacon's answer", async () => {
    const body = encodeHomeError(new HomeError("quota", { detail: quotaDetail(4, false) }));
    const client = createPublicationClient({
      config: { baseUrl: "https://beacon.example.test" },
      fetch: () => Promise.resolve(new Response(body.slice(), { status: 429, headers: { "content-type": "application/cbor" } })),
    });
    const r = await client.readPage(new Uint8Array(32), "control", 0);
    expect(r).toMatchObject({ ok: false, failure: { kind: "home", name: "quota", quotaClass: 4 } });
  });
});

describe.skipIf(!existsSync(wasm))("several people posting, each on their own Beacon (ADR-0444)", () => {
  /** An owner with a channel on one Beacon and Ana, who follows it, on another. */
  async function team() {
    const home = createFakeBeacon();
    const hers = createFakeBeacon(undefined, "ana.example");
    const owner = await openApp(createMemoryKv(), home, [hers]);
    const id = await made(owner);
    await owner.store.post(id, "from the owner");
    const link = only(owner).link;
    const ana = await openApp(createMemoryKv(), hers, [home]);
    await ana.store.resume();
    await ana.store.follow(link);
    return { home, hers, owner, ana, id, link };
  }
  const letIn = async (t: Awaited<ReturnType<typeof team>>): Promise<void> => {
    const asked = await t.ana.store.requestPost(t.id);
    if (!("link" in asked)) throw new Error(asked.problem);
    expect(await t.owner.store.addPoster(asked.link, "Ana", true)).toEqual({});
    await t.ana.store.open(t.id);
  };
  const texts = (d: Device) => only(d).posts.map((p) => (p.retracted ? "(taken back)" : p.text));
  const follower = async (t: Awaited<ReturnType<typeof team>>): Promise<Device> => {
    const f = await openApp(createMemoryKv(), t.home, [t.hers]);
    await f.store.resume();
    return f;
  };
  const writes = (b: FakeBeacon): number => b.log.filter((l) => l.startsWith("PUT")).length;

  it("lets a poster's second device post beside the first, shown to the owner as one person", async () => {
    const t = await team();
    await letIn(t);
    expect(await t.ana.store.post(t.id, "from the phone")).toEqual({ kind: "sent" });
    const laptop = await openApp(createMemoryKv(), t.hers, [t.home]);
    await laptop.store.resume();
    await laptop.store.follow(t.link);
    const asked = await laptop.store.requestPost(t.id, "Ana R.");
    if (!("link" in asked)) throw new Error(asked.problem);
    expect(await t.owner.store.addPoster(asked.link, "Ana", true)).toEqual({});
    await laptop.store.open(t.id);
    expect(await laptop.store.post(t.id, "from the laptop")).toEqual({ kind: "sent" });
    await t.owner.store.open(t.id);
    expect(texts(t.owner)).toEqual(["from the owner", "from the phone", "from the laptop"]);
    const posters = only(t.owner).posters ?? [];
    expect(posters.map((p) => [p.label, p.name])).toEqual([["Ana", undefined], ["Ana", "Ana R."]]);
    expect(new Set(posters.map((p) => p.beacon)).size).toBe(1);
    const f = await follower(t);
    await f.store.follow(t.link);
    await f.store.open(t.id);
    expect(only(f).posts.map((p) => p.by)).toEqual([undefined, undefined, "Ana R."]);
  });

  it("lets a follower ask, be let in and post from their own Beacon, which readers collect from", async () => {
    const t = await team();
    const asked = await t.ana.store.requestPost(t.id);
    expect("link" in asked && asked.link).toMatch(/#channel-poster\//);
    expect(only(t.ana).posting).toBe("waiting");
    expect(await t.ana.store.post(t.id, "too early")).toEqual({ kind: "refused", problem: "not_listed" });
    expect(t.hers.pages.size).toBe(0); // asking writes nothing anywhere
    await letIn(t);
    expect(only(t.ana).posting).toBe("listed");
    expect(only(t.owner).posters?.map((p) => p.label)).toEqual(["Ana"]);

    const atHome = writes(t.home);
    expect(await t.ana.store.post(t.id, "from Ana")).toEqual({ kind: "sent" });
    expect(t.hers.pages.size).toBe(1);
    expect(writes(t.home)).toBe(atHome); // nobody else writes to the owner's Beacon
    expect(texts(t.ana)).toEqual(["from the owner", "from Ana"]);
    expect(only(t.ana).posts.map((p) => p.mine)).toEqual([false, true]);
    expect(only(t.ana).unread).toBe(0);
    await t.owner.store.open(t.id);
    expect(only(t.owner).posts.map((p) => [p.text, p.mine, p.by])).toEqual([["from the owner", true, undefined], ["from Ana", false, "Ana"]]);

    // A preview asks the owner's Beacon alone; following asks the poster's too.
    const f = await follower(t);
    const before = reads(t.hers);
    const preview = await f.store.preview(t.link);
    expect("channel" in preview && preview.channel.posts.map((p) => p.text)).toEqual(["from the owner"]);
    expect("channel" in preview && preview.channel.posterServices).toBe(1);
    expect(reads(t.hers)).toBe(before);
    await f.store.follow(t.link);
    expect(texts(f)).toEqual(["from the owner", "from Ana"]);
    expect(only(f).posts.every((p) => !p.mine && p.by === undefined)).toBe(true);

    const mine = only(t.ana).posts[1]?.postId ?? "";
    expect(await t.ana.store.edit(t.id, mine, "from Ana, edited")).toEqual({ kind: "sent" });
    await f.store.open(t.id);
    expect(texts(f)).toEqual(["from the owner", "from Ana, edited"]);
    // The owner takes back a poster's post.
    expect(await t.owner.store.retract(t.id, mine)).toEqual({ kind: "sent" });
    await f.store.open(t.id);
    expect(texts(f)).toEqual(["from the owner", "(taken back)"]);
  });

  it("puts a poster's photo on the poster's Beacon and reads it from there", async () => {
    const t = await team();
    await letIn(t);
    const photo = photoOf(70_000);
    expect(await t.ana.store.post(t.id, "mine", photo)).toEqual({ kind: "sent" });
    const f = await follower(t);
    await f.store.follow(t.link);
    const postId = only(f).posts[1]?.postId ?? "";
    const read = await f.store.photo(t.id, postId, 0);
    expect("bytes" in read && Buffer.from(read.bytes).equals(Buffer.from(photo.bytes))).toBe(true);
    const held = t.hers.pages.size;
    expect(await t.ana.store.retract(t.id, postId)).toEqual({ kind: "sent" });
    expect(t.hers.pages.size).toBe(held - 2);
  });

  it("keeps what was read of a removed poster and shows nothing they write afterwards", async () => {
    const t = await team();
    await letIn(t);
    await t.ana.store.post(t.id, "kept");
    await t.owner.store.open(t.id);
    const keyRef = only(t.owner).posters?.[0]?.keyRef ?? "";
    expect(await t.owner.store.removePoster(t.id, keyRef)).toEqual({});
    expect(only(t.owner).posters).toEqual([]);
    expect(await t.ana.store.post(t.id, "after")).toEqual({ kind: "refused", problem: "not_listed" });
    expect(only(t.ana).posting).toBe("removed");
    const f = await follower(t);
    await f.store.follow(t.link);
    expect(texts(f)).toEqual(["from the owner", "kept"]);
  });

  it("shows the rest of the channel when a poster's Beacon is away, with what was already read", async () => {
    const t = await team();
    await letIn(t);
    await t.ana.store.post(t.id, "from Ana");
    const f = await follower(t);
    await f.store.follow(t.link);
    t.hers.offline = true;
    await t.owner.store.post(t.id, "still here");
    await f.store.open(t.id);
    expect(texts(f)).toEqual(["from the owner", "from Ana", "still here"]);
    expect(only(f).problem).toBeUndefined();
    const fresh = await follower(t);
    await fresh.store.follow(t.link);
    expect(texts(fresh)).toEqual(["from the owner", "still here"]);
  });

  it("sends a poster's post later when their Beacon refuses it, and keeps their key across unfollowing", async () => {
    const t = await team();
    await letIn(t);
    t.hers.heldWrites = true;
    expect(await t.ana.store.post(t.id, "later")).toEqual({ kind: "waiting", problem: "held" });
    expect(only(t.ana).waiting).toBe(true);
    t.hers.heldWrites = false;
    const reopened = await openApp(t.ana.kv, t.hers, [t.home]);
    reopened.time += CHANNEL_BACKOFF_MS * 2;
    await reopened.store.resume();
    expect(only(reopened).waiting).toBe(false);
    expect(await reopened.store.post(t.id, "next")).toEqual({ kind: "sent" });
    await t.owner.store.open(t.id);
    expect(texts(t.owner)).toEqual(["from the owner", "later", "next"]);

    await reopened.store.unfollow(t.id);
    const again = await openApp(reopened.kv, t.hers, [t.home]);
    again.time += CHANNEL_BACKOFF_MS * 2; // past the hold, as the app before it was
    await again.store.resume();
    expect(again.store.getSnapshot().channels).toEqual([]); // unfollowing stays
    await again.store.follow(t.link);
    expect(only(again).posting).toBe("listed");
    expect(await again.store.post(t.id, "back")).toEqual({ kind: "sent" });
  });

  it("takes a poster's posts off their Beacon when they stop sharing them", async () => {
    const t = await team();
    await letIn(t);
    await t.ana.store.post(t.id, "from Ana");
    t.hers.offline = true;
    expect(await t.ana.store.stopServing(t.id)).toEqual({ problem: "offline" });
    expect(only(t.ana).posting).toBe("listed");
    t.hers.offline = false;
    expect(await t.ana.store.stopServing(t.id)).toEqual({});
    expect(only(t.ana).posting).toBeUndefined();
    expect(texts(t.ana)).toEqual(["from the owner"]);
    const f = await follower(t);
    await f.store.follow(t.link);
    expect(texts(f)).toEqual(["from the owner"]);
    expect(await t.ana.store.requestPost(t.id)).toEqual({ problem: "stopped" });
  });

  it("counts followers, shows the owner only the names people allow, and drops one who unfollows (ADR-0365 amendment)", async () => {
    const beacon = createFakeBeacon();
    const owner = await newDevice(beacon);
    const id = await made(owner);
    const link = only(owner).link;
    const ana = await openApp(createMemoryKv(), beacon, [], { myName: () => "Ana Cruz" });
    const ben = await openApp(createMemoryKv(), beacon, [], { myName: () => "Ben" });
    await ana.store.follow(link);
    await ben.store.follow(link);
    await owner.store.open(id);
    expect(only(owner).followers).toEqual({ count: 2, names: [] });
    await ana.store.setShowName(id, true);
    expect([...beacon.followers.values()].filter((v) => v.length > 0)).toHaveLength(1);
    owner.time += CHANNEL_REFRESH_MS;
    await owner.store.refreshDue();
    expect(only(owner).followers).toEqual({ count: 2, names: ["Ana Cruz"] });
    await ana.store.setShowName(id, false);
    await ben.store.unfollow(id);
    owner.time += CHANNEL_REFRESH_MS;
    await owner.store.refreshDue();
    expect(only(owner).followers).toEqual({ count: 1, names: [] });
  });

  it("watches a followed channel only once its alerts are on, for this channel or for all", async () => {
    const beacon = createFakeBeacon();
    const owner = await newDevice(beacon);
    const id = await made(owner);
    await owner.store.post(id, "one");
    const sent: (readonly { readonly log: string }[])[] = [];
    let prefs = DEFAULT_CHANNEL_PREFS;
    const reader = await openApp(createMemoryKv(), beacon, [], { prefs: () => prefs, watch: { state: () => Promise.resolve("ready" as const), set: (w) => { sent.push(w); return Promise.resolve(true); } } });
    await reader.store.follow(only(owner).link);
    await reader.store.refreshDue();
    expect(sent.at(-1)).toEqual([]);
    await reader.store.setAlerts(id, true);
    expect(sent.at(-1)?.map((w) => w.log === "control")).toEqual([true, false]);
    await reader.store.setAlerts(id, false);
    prefs = { ...prefs, followAlerts: true };
    await reader.store.prefsChanged();
    expect(sent.at(-1)).toEqual([]); // the channel's own "off" wins
    await reader.store.setAlerts(id, null);
    expect(sent.at(-1)).toHaveLength(2);
  });

  it("counts posters' posts the owner has not seen", async () => {
    const t = await team();
    await letIn(t);
    await t.ana.store.post(t.id, "one");
    await t.owner.store.open(t.id);
    expect(only(t.owner).unread).toBe(1);
    await t.owner.store.markRead(t.id);
    expect(only(t.owner).unread).toBe(0);
    await t.ana.store.post(t.id, "two");
    await t.owner.store.post(t.id, "mine");
    await t.owner.store.open(t.id);
    expect(only(t.owner).unread).toBe(1);
  });

  it("refuses a request link for a channel this device does not own", async () => {
    const t = await team();
    const asked = await t.ana.store.requestPost(t.id);
    if (!("link" in asked)) throw new Error(asked.problem);
    expect(await t.ana.store.addPoster(asked.link, "me", true)).toEqual({ problem: "not_yours" });
    expect(await t.owner.store.addPoster("not a link", "me", true)).toEqual({ problem: "invalid" });
  });
});
