// SPDX-License-Identifier: AGPL-3.0-or-later
// om.publication.mirror.v1 (ADR-0365, home-api.md section 9) against the real Worker bundle, through the provider client: only the
// owner writes and deletes, anyone with the address reads, a log only grows at its end, the bounds and the free-use holds.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ADMISSION_HEADER, PUBLICATION_PAGE_MAX_BYTES, USAGE_PATH, admissionHash, decodeHomeError, encodePublicationPage, parseUsageState,
  publicationPagePath, publicationPath, toBase64Url,
} from "@om/home-wire";
import { createPublicationClient, type PublicationClient, type PublicationResult, type PublicationTail } from "@om/provider-http";
import { providerFetch, startHome, type Home } from "./harness";
import { asBody, rand } from "./kit";

const owner = rand(32);
const adm = { [ADMISSION_HEADER]: toBase64Url(owner) };
const vars = async (extra: Record<string, string> = {}) => ({ OM_ADMISSION: await admissionHash(owner), ...extra });
const clientOf = (h: Home, admission?: Uint8Array): PublicationClient => createPublicationClient({ config: { baseUrl: h.url.replace(/\/+$/, "") }, fetch: providerFetch(h), ...(admission ? { admission } : {}) });
const value = <T>(r: PublicationResult<T>): T => { if (!r.ok) throw new Error(JSON.stringify(r.failure)); return r.value; };
const nameOf = (r: PublicationResult<unknown>): string => (r.ok ? "ok" : r.failure.kind === "home" ? r.failure.name : r.failure.kind);
const rawPut = (h: Home, id: Uint8Array, cap: Uint8Array | undefined, page: number, bytes: Uint8Array, headers: Record<string, string> = adm) => h.fetch(publicationPagePath(id, "control", page), {
  method: "PUT", body: asBody(bytes), headers: { "content-type": "application/cbor-seq", ...(cap ? { authorization: `Bearer ${toBase64Url(cap)}` } : {}), ...headers },
});
const errorName = async (r: Response): Promise<string> => (r.status < 300 || r.status === 304 ? "ok" : decodeHomeError(new Uint8Array(await r.arrayBuffer())).name);
const page = (...entries: Uint8Array[]): Uint8Array => encodePublicationPage(entries);

describe("publication mirror (om.publication.mirror.v1)", () => {
  let home: Home;
  let mine: PublicationClient;
  let reader: PublicationClient;
  beforeAll(async () => { home = await startHome({ vars: await vars() }); mine = clientOf(home, owner); reader = clientOf(home); }, 120_000);
  afterAll(async () => { await home.dispose(); });

  it("is advertised with its limits, and a Home without it is told apart", async () => {
    expect(await reader.supported()).toBe("yes");
    const doc = (await (await home.fetch("/.well-known/om-provider-capabilities")).json()) as { limits: Record<string, unknown> };
    expect(doc.limits).toMatchObject({ max_publications: 10, max_publication_bytes: 64 * 1024 * 1024, max_publication_page_bytes: 65536, publication_read_rate: { burst: 600, per_second: 1 } });
    for (const off of [await vars({ OM_PUBLICATIONS: "0" }), {}]) { // switched off, and a Home with no owner admission
      const h = await startHome({ vars: off });
      try {
        expect(await clientOf(h).supported()).toBe("no");
        expect(nameOf(await clientOf(h, owner).append(rand(32), rand(32), "control", [rand(10)]))).toBe("not_found");
        expect(nameOf(await clientOf(h).readPage(rand(32), "control", 0))).toBe("not_found");
      } finally { await h.dispose(); }
    }
  }, 120_000);

  it("the owner appends, anyone reads the same bytes, and an unchanged page is not sent again", async () => {
    const id = rand(32);
    const cap = rand(32);
    const key = rand(32);
    const control = [rand(900), rand(200)];
    value(await mine.append(id, cap, "control", control));
    const entries = [rand(1984), rand(20_000), rand(30_000), rand(20_000), rand(100)];
    let tail = value(await mine.append(id, cap, key, entries.slice(0, 2)));
    const before = tail;
    tail = value(await mine.append(id, cap, key, entries.slice(2), tail));
    expect(tail.page).toBe(1);
    // A retry of the same call, and one that repeats entries the tail already holds, change nothing.
    expect(value(await mine.append(id, cap, key, entries.slice(2), before))).toEqual(tail);
    expect(value(await mine.append(id, cap, key, entries.slice(3), tail))).toEqual(tail);

    const got: Uint8Array[] = [];
    for (let n = 0; n <= tail.page; n++) {
      const r = value(await reader.readPage(id, key, n));
      if (r.kind === "page") got.push(...r.entries);
    }
    expect(got).toEqual(entries);
    expect(value(await reader.readTail(id, key))).toEqual(tail);
    const c = value(await reader.readPage(id, "control", 0));
    if (c.kind !== "page") throw new Error("no page");
    expect(c.entries).toEqual(control);
    expect(value(await reader.readPage(id, "control", 0, c.etag))).toEqual({ kind: "unchanged" });
    value(await mine.append(id, cap, "control", [rand(50)], { page: 0, bytes: c.bytes }));
    expect(value(await reader.readPage(id, "control", 0, c.etag)).kind).toBe("page");
    expect(nameOf(await reader.readPage(id, "control", 1))).toBe("not_found");

    const raw = await home.fetch(publicationPagePath(id, "control", 0));
    expect(raw.headers.get("set-cookie")).toBeNull();
    expect(raw.headers.get("content-type")).toBe("application/cbor-seq");
  });

  it("only the owner writes or deletes", async () => {
    const id = rand(32);
    const cap = rand(32);
    value(await mine.append(id, cap, "control", [rand(10)]));
    const stored = page(rand(10));
    expect(await errorName(await rawPut(home, id, cap, 0, stored, {}))).toBe("unauthorized"); // the capability without the owner's admission
    expect(await errorName(await rawPut(home, id, cap, 0, stored, { [ADMISSION_HEADER]: toBase64Url(rand(32)) }))).toBe("unauthorized");
    expect(await errorName(await rawPut(home, id, undefined, 0, stored))).toBe("unauthorized"); // admission without the capability
    expect(await errorName(await rawPut(home, id, rand(32), 0, stored))).toBe("unauthorized"); // another capability
    expect(nameOf(await reader.remove(id, cap))).toBe("unauthorized");
    expect(nameOf(await mine.remove(id, rand(32)))).toBe("unauthorized");
    expect(value(await reader.readTail(id, "control")).bytes.length).toBeGreaterThan(0);
  });

  it("lets a second device keep its own posts log beside the first, and no more than that", async () => {
    const id = rand(32);
    const [phone, laptop, one, two] = [rand(32), rand(32), rand(32), rand(32)];
    value(await mine.append(id, phone, one, [rand(100)]));
    value(await mine.append(id, laptop, two, [rand(100)]));
    expect(nameOf(await mine.append(id, laptop, one, [rand(10)]))).toBe("unauthorized"); // not the other's log
    expect(nameOf(await mine.append(id, laptop, "control", [rand(10)]))).toBe("unauthorized"); // nor the control log
    expect(nameOf(await mine.remove(id, rand(32)))).toBe("unauthorized");
    value(await mine.remove(id, laptop)); // either device stops sharing them all
    expect(nameOf(await reader.readPage(id, one, 0))).toBe("not_found");
    expect(nameOf(await mine.append(id, phone, one, [rand(10)]))).toBe("revoked");
  });

  it("only the last page changes, and only by growing", async () => {
    const id = rand(32);
    const cap = rand(32);
    const a = rand(100);
    const b = rand(100);
    expect(await errorName(await rawPut(home, id, cap, 1, page(a)))).toBe("stale_generation"); // a log starts at page 0
    expect((await rawPut(home, id, cap, 0, page(a))).status).toBe(204);
    expect((await rawPut(home, id, cap, 0, page(a))).status).toBe(204); // the same bytes again
    expect((await rawPut(home, id, cap, 0, page(a, b))).status).toBe(204);
    expect((await rawPut(home, id, cap, 0, page(a))).status).toBe(204); // a late retry of the shorter write takes nothing away
    expect(await errorName(await rawPut(home, id, cap, 0, page(b)))).toBe("stale_generation");
    expect(await errorName(await rawPut(home, id, cap, 0, page(a, rand(100))))).toBe("stale_generation");
    expect(await errorName(await rawPut(home, id, cap, 2, page(a)))).toBe("stale_generation"); // no gap
    expect((await rawPut(home, id, cap, 1, page(a))).status).toBe(204);
    expect(await errorName(await rawPut(home, id, cap, 0, page(a, b, a)))).toBe("stale_generation"); // page 0 is final now
    expect((await rawPut(home, id, cap, 0, page(a, b))).status).toBe(204);
    const stored = value(await reader.readPage(id, "control", 0));
    expect(stored.kind === "page" && stored.entries).toEqual([a, b]);
    // A writer whose tail is behind is told so instead of overwriting.
    expect(nameOf(await mine.append(id, cap, "control", [rand(5)]))).toBe("stale_generation");

    expect(await errorName(await rawPut(home, id, cap, 2, rand(PUBLICATION_PAGE_MAX_BYTES + 1)))).toBe("payload_too_large");
    expect(await errorName(await rawPut(home, id, cap, 2, new Uint8Array(0)))).toBe("invalid_request");
  });

  it("holds ten channels of 64 MiB; a delete removes one for good and frees its place", async () => {
    const h = await startHome({ vars: await vars() });
    try {
      const me = clientOf(h, owner);
      const cap = rand(32);
      const ids = Array.from({ length: 10 }, () => rand(32));
      for (const id of ids) value(await me.append(id, cap, "control", [rand(10)]));
      expect(nameOf(await me.append(rand(32), cap, "control", [rand(10)]))).toBe("quota");

      const full = ids[0] as Uint8Array;
      let tail: PublicationTail = value(await me.readTail(full, "control"));
      value(await me.remove(full, cap));
      value(await me.remove(full, cap)); // idempotent
      expect(nameOf(await me.readPage(full, "control", 0))).toBe("not_found");
      expect(nameOf(await me.append(full, cap, "control", [rand(10)], tail))).toBe("revoked");
      expect(await errorName(await rawPut(h, full, rand(32), 0, page(rand(10))))).toBe("revoked"); // nobody else can claim the id either

      const big = rand(32);
      tail = { page: 0, bytes: new Uint8Array(0) };
      const chunk = rand(PUBLICATION_PAGE_MAX_BYTES - 3); // one entry fills a page
      for (let i = 0; i < 1024; i++) tail = value(await me.append(big, cap, "control", [rand(chunk.length)], tail));
      expect(tail.page).toBe(1023);
      expect(nameOf(await me.append(big, cap, "control", [rand(1)], tail))).toBe("quota");
      expect((await h.fetch(publicationPath(big), { method: "DELETE", headers: { ...adm, authorization: `Bearer ${toBase64Url(cap)}` } })).status).toBe(204);
    } finally { await h.dispose(); }
  }, 300_000);

  it("removes one log (a photo), only for the owner, and keeps the rest", async () => {
    const id = rand(32);
    const cap = rand(32);
    const photo = rand(32);
    value(await mine.append(id, cap, "control", [rand(10)]));
    value(await mine.append(id, cap, photo, [rand(60_000), rand(60_000)]));
    expect(nameOf(await reader.removeLog(id, cap, photo))).toBe("unauthorized");
    expect(nameOf(await mine.removeLog(id, rand(32), photo))).toBe("unauthorized");
    value(await mine.removeLog(id, cap, photo));
    value(await mine.removeLog(id, cap, photo)); // idempotent
    expect(nameOf(await reader.readPage(id, photo, 0))).toBe("not_found");
    expect(nameOf(await reader.readPage(id, photo, 1))).toBe("not_found");
    expect(value(await reader.readTail(id, "control")).bytes.length).toBeGreaterThan(0);
    value(await mine.append(id, cap, photo, [rand(10)]));
  });

  it("bounds reads of each channel", async () => {
    const id = rand(32);
    const other = rand(32);
    const cap = rand(32);
    value(await mine.append(id, cap, "control", [rand(10)]));
    value(await mine.append(other, cap, "control", [rand(10)]));
    let held: string | undefined;
    for (let i = 0; i < 700 && held === undefined; i++) {
      const r = await reader.readPage(id, "control", 0);
      if (!r.ok) held = nameOf(r);
    }
    expect(held).toBe("rate_limited");
    expect((await reader.readPage(other, "control", 0)).ok).toBe(true);
  }, 120_000);
});

describe("publication mirror and free use (ADR-0365 decision 6)", () => {
  it("counts its rows, holds reads from 80% and writes from 90%, and never a delete", async () => {
    const raw = await startHome({ vars: await vars({ OM_USAGE_BATCH: "1", OM_USAGE_ROWS_BATCH: "1", OM_USAGE_CEILING_WORKER: "100" }) });
    try {
      let sent = 0;
      const home: Home = { url: raw.url, dispose: () => raw.dispose(), fetch: (p, init) => { sent++; return raw.fetch(p, init); } };
      const me = clientOf(home, owner);
      const anyone = clientOf(home);
      const id = rand(32);
      const cap = rand(32);
      const usage = async () => parseUsageState(await (await home.fetch(USAGE_PATH, { headers: adm })).json());
      const upTo = async (n: number) => { while (sent < n) await home.fetch("/healthz"); };
      let tail = value(await me.append(id, cap, "control", [rand(10)]));
      const rows = async () => (await usage()).metrics.find((m) => m.name === "rows_written")?.used ?? 0;
      let written = await rows();
      for (let i = 0; i < 20 && written === 0; i++) written = await rows();
      expect(written).toBeGreaterThan(0);

      await upTo(78);
      expect((await anyone.readPage(id, "control", 0)).ok).toBe(true); // 79%
      expect(nameOf(await anyone.readPage(id, "control", 0))).toBe("quota"); // 80%: reads wait
      tail = value(await me.append(id, cap, "control", [rand(10)], tail)); // writes still go
      await upTo(89);
      expect(nameOf(await me.append(id, cap, "control", [rand(10)], tail))).toBe("quota"); // 90%: writes too
      expect((await me.remove(id, cap)).ok).toBe(true);
    } finally { await raw.dispose(); }
  }, 120_000);
});
