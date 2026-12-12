// SPDX-License-Identifier: AGPL-3.0-or-later
// The Cloudflare Realtime TURN backend behind om.media.turn.v1 (ADR-0304 rule 6): the owner's own TURN key
// (OM_REALTIME_TURN_KEY_ID, secret OM_REALTIME_TURN_KEY_TOKEN). It answers the Home's internal `POST /lease` exactly as
// an owner's own issuer would (ADR-0221): JSON `{urls, username, credential, expires_at}`, 429 when the media budget is
// spent. It sends Cloudflare nothing about the caller: no request id, no custom identifier, only the lifetime.
//
// Cloudflare cannot cap the bytes of one credential, which ADR-0221 asks of a backend. Instead each new lease reserves,
// before Cloudflare is asked, what it could carry at most in its lifetime at the ceilings of the forwarding meter
// (`TURN_LEASE_BYTES`, a deliberate overestimate), against the one monthly media budget forwarding uses. The credential
// expires with the lease, so the data plane is bounded by time; what a client could relay above the ceiling bitrates in
// those minutes is the accepted gap (ADR-0304, note of 2026-12-12).

import { SFU_BYTES_PER_MINUTE, mediaBudgetBytes } from "./sfu";
import type { Env } from "./env";
import type { UsageMeter } from "./usage";

/** The lease lifetime asked of Cloudflare, and the most om.media.turn.v1 allows (MEDIA_MAX_LEASE_SECONDS). */
export const TURN_LEASE_SECONDS = 600;
/** Up to three other devices in a direct call (ADR-0300: 4 or fewer), each sending audio and the 720p layer, for the whole lease. */
export const TURN_LEASE_BYTES = 3 * (SFU_BYTES_PER_MINUTE.audio + SFU_BYTES_PER_MINUTE.high) * (TURN_LEASE_SECONDS / 60);

const REPLY_MAX = 16384;
/** The lease's stated expiry stays a little inside the credential's own, so a client never holds a credential Cloudflare already let lapse. */
const EXPIRY_MARGIN_SECONDS = 15;

interface IceServer { readonly urls?: unknown; readonly username?: unknown; readonly credential?: unknown }

type Fetcher = (request: Request) => Promise<Response>;
interface Ledger {
  charge(id: string, bytes: number, budget: number): Promise<{ readonly ok: boolean; readonly lease?: string }>;
  keep(id: string, lease: string): Promise<void>;
}

const json = (status: number, body?: unknown): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The TURN entry of `generate-ice-servers`: the server with a username, and only its turn: and turns: URLs. */
function turnEntry(reply: unknown): { urls: string[]; username: string; credential: string } | undefined {
  const servers: unknown = (reply as { iceServers?: unknown } | null)?.iceServers;
  const list: readonly IceServer[] = Array.isArray(servers) ? (servers as IceServer[]) : servers !== null && typeof servers === "object" ? [servers] : [];
  for (const s of list) {
    if (typeof s.username !== "string" || typeof s.credential !== "string") continue;
    const raw: unknown = s.urls;
    const all = (Array.isArray(raw) ? (raw as unknown[]) : [raw]).filter((u): u is string => typeof u === "string");
    const urls = all.filter((u) => /^turns?:/.test(u)).slice(0, 8);
    if (urls.length > 0) return { urls, username: s.username, credential: s.credential };
  }
  return undefined;
}

export class CloudflareTurn {
  private readonly url: string;

  constructor(base: string, keyId: string, private readonly token: string, private readonly budget: number, private readonly ledger: Ledger, private readonly fetcher: Fetcher) {
    const b = new URL(base);
    if (b.protocol !== "https:" || b.username !== "" || b.password !== "" || b.search !== "" || b.hash !== "") throw new Error("bad TURN API base");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(keyId)) throw new Error("bad TURN key id");
    this.url = `${b.href.replace(/\/+$/, "")}/turn/keys/${keyId}/credentials/generate-ice-servers`;
  }

  /** The Home's internal `POST /lease` (ADR-0221). */
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/lease") return json(404);
    let id: unknown;
    try { id = (await request.json<{ request_id?: unknown }>()).request_id; } catch { return json(400); }
    if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) return json(400);
    // Reserved once per request id: an exact retry is not charged again and gets the same lease.
    const reserved = await this.ledger.charge(id, TURN_LEASE_BYTES, this.budget);
    if (!reserved.ok) return json(429);
    if (reserved.lease !== undefined) return new Response(reserved.lease, { status: 200, headers: { "content-type": "application/json" } });
    let reply: Response;
    try {
      reply = await this.fetcher(new Request(this.url, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000),
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
        body: JSON.stringify({ ttl: TURN_LEASE_SECONDS }),
      }));
    } catch { return json(502); }
    if (reply.status !== 201 && reply.status !== 200) return json(502);
    const text = await reply.text();
    if (text.length > REPLY_MAX) return json(502);
    let entry: ReturnType<typeof turnEntry>;
    try { entry = turnEntry(JSON.parse(text)); } catch { return json(502); }
    if (entry === undefined) return json(502);
    const lease = JSON.stringify({ ...entry, expires_at: Math.floor(Date.now() / 1000) + TURN_LEASE_SECONDS - EXPIRY_MARGIN_SECONDS });
    await this.ledger.keep(id, lease);
    return new Response(lease, { status: 200, headers: { "content-type": "application/json" } });
  }
}

/** The TURN backend this deployment configured: the owner's own issuer (`MEDIA_TURN`) first, else Cloudflare TURN, else none. */
export function turnBackendOf(env: Env): { fetch(request: Request): Promise<Response> } | undefined {
  if (env.MEDIA_TURN !== undefined) return env.MEDIA_TURN;
  const base = env.OM_REALTIME_API_BASE?.trim(), id = env.OM_REALTIME_TURN_KEY_ID?.trim(), token = env.OM_REALTIME_TURN_KEY_TOKEN?.trim();
  const usage = env.USAGE;
  if (!base || !id || !token || usage === undefined) return undefined;
  const api = env.REALTIME_API;
  const meter = (): DurableObjectStub<UsageMeter> => usage.get(usage.idFromName("meter"));
  const ledger: Ledger = {
    async charge(rid, bytes, budget) {
      try { return await meter().turnCharge(rid, bytes, budget); } catch { return { ok: false }; }
    },
    async keep(rid, lease) {
      try { await meter().turnKeep(rid, lease); } catch { /* a retry then gets a fresh credential, already paid for */ }
    },
  };
  try {
    return new CloudflareTurn(base, id, token, mediaBudgetBytes(env), ledger, api === undefined ? (r) => fetch(r) : (r) => api.fetch(r));
  } catch {
    return undefined;
  }
}
