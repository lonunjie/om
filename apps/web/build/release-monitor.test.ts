// The public log's answers here are built from the real receipts in deploy/release-log; nothing talks to it.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { entryPayload } from "./digest-log.mjs";
import { LOGS, readCheckpoint, RECEIPTS, signedLines, type Receipt } from "./public-log.mjs";
import { consistent, init, keygen, reader, run, signObservation, verifyObservation } from "./release-monitor.mjs";

const tmp = mkdtempSync(join(tmpdir(), "om-monitor-test-"));
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });
const h = (...b: (Buffer | number[])[]): Buffer => createHash("sha256").update(Buffer.concat(b.map((x) => Buffer.from(x)))).digest();

const receipts = readFileSync(RECEIPTS, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Receipt);
const lines = LOGS.flatMap((f) => signedLines(f));
const newest = receipts.reduce((a, b) => (b.inclusionProof.treeSize > a.inclusionProof.treeSize ? b : a));
const checkpoint = newest.inclusionProof.checkpoint;
const tree = readCheckpoint(checkpoint);
const info = { treeID: tree.origin.split(" - ")[1] ?? "", treeSize: tree.size, rootHash: tree.root.toString("hex"), signedTreeHead: checkpoint, inactiveShards: [] };
const byUuid = new Map(receipts.map((r) => [r.uuid, r]));
const uuidFor = (data: string): string[] => lines.filter((l) => h(entryPayload(l.entry)).toString("hex") === data).map((l) => receipts.find((r) => r.log === l.log && r.version === l.entry.version)?.uuid ?? "");

const rekor = (more: { stray?: string; hide?: string } = {}) => (url: string, init?: RequestInit): Promise<Response> => {
  const path = new URL(url).pathname;
  if (path === "/api/v1/log") return Promise.resolve(Response.json(info));
  if (path === "/api/v1/index/retrieve") {
    const q = JSON.parse(init?.body as string) as { hash?: string };
    const found = q.hash === undefined ? [...byUuid.keys(), ...(more.stray === undefined ? [] : [more.stray])] : uuidFor(q.hash.slice(7)).filter((u) => u !== more.hide);
    return Promise.resolve(Response.json(found));
  }
  const uuid = path.split("/").pop() ?? "";
  const r = byUuid.get(uuid) ?? { ...newest, uuid };
  return Promise.resolve(Response.json({ [uuid]: { ...r, verification: { signedEntryTimestamp: r.signedEntryTimestamp, inclusionProof: r.inclusionProof } } }));
};
const read = reader(join(LOGS[0] ?? "", ".."));
const keys = keygen();

describe("an outside monitor", () => {
  it("observes every release once, with both signatures", async () => {
    const first = await run({ read, send: rekor(), privatePem: keys.privatePem });
    expect(first.alarms).toEqual([]);
    expect(first.observations).toHaveLength(lines.length);
    const o = first.observations[0];
    if (o === undefined) throw new Error("none");
    expect(o.signatures?.map((s) => s.alg)).toEqual(["ed25519", "ml-dsa-65"]);
    expect(verifyObservation(o, keys.publicPem)).toBe(true);
    expect(verifyObservation({ ...o, releaseDigest: "0".repeat(64) }, keys.publicPem)).toBe(false);
    expect(verifyObservation({ ...o, signatures: o.signatures?.slice(0, 1) ?? [] }, keys.publicPem)).toBe(false);
    expect(verifyObservation(o, keygen().publicPem)).toBe(false);
    const again = await run({ read, send: rekor(), privatePem: keys.privatePem, state: first.state });
    expect(again).toMatchObject({ alarms: [], observations: [] });
  });

  it("raises an alarm when a release key signed something OM does not list, but not in the minutes while OM publishes", async () => {
    const stray = "f".repeat(80);
    const at = newest.integratedTime * 1000;
    expect((await run({ read, send: rekor({ stray }), now: at + 3 * 3_600_000 })).alarms.join()).toMatch(/not in OM's release logs/);
    const soon = await run({ read, send: rekor({ stray }), now: at + 60_000 });
    expect(soon.alarms).toEqual([]);
    expect(soon.notes.join()).toMatch(/not in OM's release logs/);
  });

  it("raises an alarm when a release is missing from the public log, when OM rewrites a line, and when the public log goes back", async () => {
    const hidden = receipts[0]?.uuid ?? "";
    expect((await run({ read, send: rekor({ hide: hidden }), now: Date.parse("2027-06-01") })).alarms.join()).toMatch(/not proven to be on the public log/);
    const ok = await run({ read, send: rekor() });
    const rewritten = await run({ read, send: rekor(), state: { ...ok.state, logs: { "digests.jsonl": ["00".repeat(32)] } } });
    expect(rewritten.alarms.join()).toMatch(/changed or removed/);
    const bigger = { treeID: info.treeID, size: info.treeSize + 5, root: "11".repeat(32), checkpoint };
    const back = await run({ read, send: rekor(), state: { ...ok.state, rekor: bigger } });
    expect(back.alarms.join()).toMatch(/public log was rewritten/);
    expect(back.state.rekor).toEqual(bigger); // the evidence is kept
    const gone = await run({ read: () => Promise.resolve(undefined), send: rekor() });
    expect(gone.alarms.join()).toMatch(/no longer publishes/);
  });

  it("accepts a grown tree and refuses any other (RFC 9162 consistency)", () => {
    const leaves = Array.from({ length: 13 }, (_, i) => h([0, i]));
    const split = (n: number): number => { let k = 1; while (k * 2 < n) k *= 2; return k; };
    const root = (d: Buffer[]): Buffer => (d.length === 1 ? d[0] as Buffer : h([1], root(d.slice(0, split(d.length))), root(d.slice(split(d.length)))));
    const proof = (m: number, d: Buffer[], whole = true): Buffer[] => {
      if (m === d.length) return whole ? [] : [root(d)];
      const k = split(d.length);
      return m <= k ? [...proof(m, d.slice(0, k), whole), root(d.slice(k))] : [...proof(m - k, d.slice(k), false), root(d.slice(0, k))];
    };
    for (let n = 1; n <= leaves.length; n++) for (let m = 1; m <= n; m++) {
      const [old, now, p] = [root(leaves.slice(0, m)), root(leaves.slice(0, n)), proof(m, leaves.slice(0, n))];
      expect(consistent(m, old, n, now, p), `${String(m)} of ${String(n)}`).toBe(true);
      expect(consistent(m, h([9]), n, now, p)).toBe(false);
      expect(consistent(m, old, n, h([9]), p)).toBe(false);
    }
  });

  it("sets up a new monitor pinned to one commit, with the private key outside the folder", () => {
    const { dir, keyFile } = init(join(tmp, "mon"), { commit: "a".repeat(40) });
    const job = readFileSync(join(dir, ".github/workflows/monitor.yml"), "utf8");
    expect(job).toContain(`ref: ${"a".repeat(40)}`);
    expect(job).not.toContain("OM_COMMIT");
    for (const use of job.match(/uses: \S+/g) ?? []) expect(use).toMatch(/@[0-9a-f]{40}$/);
    expect(statSync(keyFile).mode & 0o077).toBe(0);
    expect(readFileSync(join(dir, "monitor.pub"), "utf8")).not.toContain("PRIVATE");
    const o = signObservation({ type: "om.release-observation/0", distribution: "om-web", version: "1", commit: "c", releaseDigest: "d", sha256sumsDigest: "e", logId: "l", logIndex: 1, checkpoint: "k", observedAt: "t" }, readFileSync(keyFile, "utf8"));
    expect(verifyObservation(o, readFileSync(join(dir, "monitor.pub"), "utf8"))).toBe(true);
    expect(() => init(join(tmp, "mon"), { commit: "a".repeat(40) })).toThrow(/already exists/);
    expect(existsSync(join(dir, "mon.key"))).toBe(false);
  });
});
