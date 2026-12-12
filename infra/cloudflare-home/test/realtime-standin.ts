// SPDX-License-Identifier: AGPL-3.0-or-later
// A local stand-in for the Cloudflare Realtime HTTPS API (sessions/new, tracks/new, renegotiate, tracks/update, tracks/close,
// as in Cloudflare's published OpenAPI description). No Cloudflare account, app or key is involved.
export const APP = "test-app";
export const TOKEN = "test-token-not-a-secret";

export interface Session { local: Map<string, string>; pulled: Map<string, { session: string; name: string; rid?: string }> }

/** The Realtime API as documented (sessions, tracks/new, renegotiate, tracks/update, tracks/close), in memory. */
export class StandIn {
  /** `base` is the API base the Home under test is configured with (a test-only name). */
  constructor(private readonly base: string) {}

  readonly sessions = new Map<string, Session>();
  readonly log: { method: string; path: string; body: unknown }[] = [];
  private n = 0;

  readonly fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.origin + "/v1" !== this.base || request.headers.get("authorization") !== `Bearer ${TOKEN}`) return new Response(null, { status: 401 });
    const parts = url.pathname.replace(`/v1/apps/${APP}/`, "").split("/");
    const body = await request.json() as Record<string, unknown>;
    this.log.push({ method: request.method, path: parts.join("/"), body });
    if (parts[0] === "sessions" && parts[1] === "new") {
      const id = `s${String(this.n++)}`;
      this.sessions.set(id, { local: new Map(), pulled: new Map() });
      const sd = body["sessionDescription"] as { type: string } | undefined;
      return Response.json({ sessionId: id, ...(sd ? { sessionDescription: { type: "answer", sdp: "answer-" + id } } : {}) });
    }
    const s = this.sessions.get(parts[1] ?? "");
    if (!s) return Response.json({ errorCode: "session_not_found" });
    const tracks = (body["tracks"] ?? []) as { location?: string; mid?: string; trackName?: string; sessionId?: string; simulcast?: { preferredRid: string } }[];
    switch (parts.slice(2).join("/")) {
      case "tracks/new": {
        if (tracks.every((t) => t.location === "local")) {
          for (const t of tracks) s.local.set(t.mid ?? "", t.trackName ?? "");
          return Response.json({ sessionDescription: { type: "answer", sdp: "answer-tracks" }, tracks: tracks.map((t) => ({ mid: t.mid, trackName: t.trackName })) });
        }
        const out = tracks.map((t) => {
          const remote = this.sessions.get(t.sessionId ?? "");
          if (![...(remote?.local.values() ?? [])].includes(t.trackName ?? "")) return { errorCode: "not_found" };
          const mid = `r${String(this.n++)}`;
          s.pulled.set(mid, { session: t.sessionId ?? "", name: t.trackName ?? "", ...(t.simulcast ? { rid: t.simulcast.preferredRid } : {}) });
          return { mid, trackName: t.trackName, sessionId: t.sessionId };
        });
        return Response.json({ requiresImmediateRenegotiation: true, sessionDescription: { type: "offer", sdp: "offer-pull" }, tracks: out });
      }
      case "renegotiate": return Response.json({});
      case "tracks/update": {
        for (const t of tracks) { const p = s.pulled.get(t.mid ?? ""); if (p && t.simulcast) p.rid = t.simulcast.preferredRid; }
        return Response.json({ requiresImmediateRenegotiation: false, tracks: tracks.map((t) => ({ mid: t.mid })) });
      }
      case "tracks/close": {
        for (const t of tracks) { s.local.delete(t.mid ?? ""); s.pulled.delete(t.mid ?? ""); }
        return Response.json({ tracks: tracks.map((t) => ({ mid: t.mid })) });
      }
      default: return new Response(null, { status: 404 });
    }
  };
}

