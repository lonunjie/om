// SPDX-License-Identifier: MPL-2.0
// TEST ONLY: a Beacon that keeps publication pages as home-api.md section 9 says, behind `fetch`.
import { HTTP_STATUS, FEATURES, encodeHomeError, HomeError, quotaDetail, parsePublicationPath, parseFollowerPath, toBase64Url, type HomeErrorName } from "@om/home-wire";
import { publicationEtag } from "./mirror";

export interface FakeBeacon {
  readonly url: string;
  readonly fetch: typeof fetch;
  readonly pages: Map<string, Uint8Array>;
  /** `GET /path` and `PUT /path` in order. */
  readonly log: string[];
  /** Follower entries by path, with what each holds. Kept apart from `log`. */
  readonly followers: Map<string, Uint8Array>;
  old: boolean;
  offline: boolean;
  /** Reads (and writes) answered `quota` for free use. */
  heldReads: boolean;
  heldWrites: boolean;
  rateLimit: number | undefined;
  clone(): FakeBeacon;
}

export function createFakeBeacon(seed?: { pages: Map<string, Uint8Array>; caps: Map<string, string>; gone: Set<string> }, host = "beacon.example"): FakeBeacon {
  const pages = new Map(seed?.pages);
  const caps = new Map(seed?.caps);
  const gone = new Set(seed?.gone);
  const followers = new Map<string, Uint8Array>();
  const url = ["https", host].join("://"); // a reserved name, never a real Beacon
  const error = (name: HomeErrorName, options: ConstructorParameters<typeof HomeError>[1] = {}): Response =>
    new Response(new Uint8Array(encodeHomeError(new HomeError(name, options))), { status: HTTP_STATUS[name], headers: { "content-type": "application/cbor" } });

  const beacon: FakeBeacon = {
    url, pages, followers, log: [], old: false, offline: false, heldReads: false, heldWrites: false, rateLimit: undefined,
    clone: () => createFakeBeacon({ pages, caps, gone }, host),
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      if (beacon.offline) throw new TypeError("offline");
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
      const method = init?.method ?? "GET";
      if (path === "/.well-known/om-provider-capabilities") {
        return new Response(JSON.stringify({ features: beacon.old ? [] : [FEATURES.publicationMirror] }), { status: 200 });
      }
      const follower = beacon.old ? undefined : parseFollowerPath(path);
      if (follower !== undefined) {
        if (follower.follower === undefined) {
          const prefix = `${path}/`;
          const mine = [...followers].filter(([k]) => k.startsWith(prefix));
          return new Response(JSON.stringify({ count: mine.length, named: mine.filter(([, v]) => v.length > 0).map(([k, v]) => [k.slice(prefix.length), toBase64Url(v)]) }), { status: 200 });
        }
        if (method === "DELETE") followers.delete(path);
        else followers.set(path, new Uint8Array(await new Response(init?.body).arrayBuffer()));
        return new Response(null, { status: 204 });
      }
      beacon.log.push(`${method} ${path}`);
      const at = beacon.old ? undefined : (parsePublicationPath(path) as { id: Uint8Array; log?: string; page?: number } | undefined);
      if (at === undefined) return error("not_found");
      const id = toBase64Url(at.id);
      const headers = new Headers(init?.headers);
      if (method === "GET" && at.page !== undefined) {
        if (beacon.rateLimit !== undefined) return error("rate_limited", { retryAfterSeconds: beacon.rateLimit });
        if (beacon.heldReads) return error("quota", { detail: quotaDetail(3, true) });
        const page = pages.get(path);
        if (page === undefined) return error("not_found");
        const etag = `"${await publicationEtag(page)}"`;
        return headers.get("if-none-match") === etag ? new Response(null, { status: 304, headers: { etag } }) : new Response(page.slice(), { status: 200, headers: { etag } });
      }
      if (beacon.heldWrites && method === "PUT") return error("quota", { detail: quotaDetail(3, true) });
      const cap = headers.get("authorization") ?? "";
      if (gone.has(id)) return method === "DELETE" ? new Response(null, { status: 204 }) : error("revoked");
      // Each log is claimed by the capability that first wrote it; the control log stays with the publication's first one.
      const log = path.slice(0, path.lastIndexOf("/"));
      const claim = at.page === undefined ? undefined : caps.get(log);
      if (at.page !== undefined && (claim !== undefined ? claim !== cap : log.endsWith("/control") && (caps.get(id) ?? cap) !== cap)) return error("unauthorized");
      if (method === "DELETE" && at.log !== undefined && at.page === undefined) {
        // One log goes: its own capability or the publication's first may remove it.
        const claimed = caps.get(path);
        if (claimed !== undefined && claimed !== cap && caps.get(id) !== cap) return error("unauthorized");
        for (const k of [...pages.keys()]) if (k.includes(`/${id}/${at.log}/`)) pages.delete(k);
        caps.delete(path);
        return new Response(null, { status: 204 });
      }
      if (method === "DELETE") {
        if (caps.has(id) && ![...caps].some(([k, v]) => v === cap && (k === id || k.includes(`/${id}/`)))) return error("unauthorized");
        for (const k of [...pages.keys()]) if (k.includes(`/${id}/`)) pages.delete(k);
        gone.add(id);
        return new Response(null, { status: 204 });
      }
      if (at.page === undefined) return error("invalid_request");
      const body = new Uint8Array(await new Response(init?.body).arrayBuffer());
      const prefix = path.slice(0, path.lastIndexOf("/") + 1);
      const stored = pages.get(path);
      const starts = (a: Uint8Array, b: Uint8Array): boolean => a.length >= b.length && b.every((x, i) => a[i] === x);
      const last = !pages.has(`${prefix}${String(at.page + 1)}`);
      if (stored !== undefined) {
        if (!starts(stored, body) && !(last && starts(body, stored))) return error("stale_generation");
        if (starts(body, stored)) pages.set(path, body);
      } else {
        if (at.page > 0 && !pages.has(`${prefix}${String(at.page - 1)}`)) return error("stale_generation");
        pages.set(path, body);
      }
      if (!caps.has(id)) caps.set(id, cap);
      caps.set(log, cap);
      return new Response(null, { status: 204, headers: { etag: `"${await publicationEtag(pages.get(path) as Uint8Array)}"` } });
    },
  };
  return beacon;
}
