// SPDX-License-Identifier: AGPL-3.0-or-later
// The one narrow interface a Home calls its group-call forwarder through (ADR-0305 rule 7), and the Cloudflare Realtime
// backend (ADR-0304: the participant's own account, OM_REALTIME_APP_ID and OM_REALTIME_APP_TOKEN). The backend sees only
// SDP, transceiver mids and the Home's own track names (`<index>-<serial>`); never a DeviceID, account, call id or key.
// It keeps no SDP after answering and logs nothing.

/** Simulcast layer ids a published video carries: `l` the 360p layer, `h` the 720p layer (ADR-0305 freeze note). */
export type Rid = "l" | "h";

export interface PublishTrack { readonly mid: string; readonly name: string }
export interface PullTrack { readonly session: string; readonly name: string; readonly rid?: Rid }

export interface ForwardingBackend {
  /** Opens a session with the participant's SDP offer, publishing the named transceivers. Returns the SDP answer. */
  open(offer: string, publish: readonly PublishTrack[]): Promise<{ readonly session: string; readonly answer: string }>;
  /** Pulls tracks of other sessions in the same room; returns the receiving mids in order and the forwarder's offer, if any. */
  pull(session: string, tracks: readonly PullTrack[]): Promise<{ readonly mids: readonly string[]; readonly offer?: string }>;
  /** Changes the simulcast layer of a pulled transceiver. */
  layer(session: string, mid: string, rid: Rid): Promise<void>;
  /** Hands the participant's SDP answer to the forwarder after a pull asked for renegotiation. */
  renegotiate(session: string, answer: string): Promise<void>;
  /** Closes transceivers of a session, without SDP. */
  close(session: string, mids: readonly string[]): Promise<void>;
}

/** A forwarder refusal or fault. The Home answers `retryable` and changes nothing it has not already confirmed. */
export class ForwarderError extends Error {}

const REPLY_MAX = 65536;

interface Sd { readonly type?: unknown; readonly sdp?: unknown }
interface TrackReply { readonly mid?: unknown; readonly errorCode?: unknown }
interface Reply {
  readonly errorCode?: unknown;
  readonly sessionId?: unknown;
  readonly sessionDescription?: Sd;
  readonly requiresImmediateRenegotiation?: unknown;
  readonly tracks?: readonly TrackReply[];
}

const text = (v: unknown): string => {
  if (typeof v !== "string" || v.length === 0 || v.length > REPLY_MAX) throw new ForwarderError("bad forwarder reply");
  return v;
};

function sdpOf(sd: Sd | undefined, type: "answer" | "offer"): string {
  if (sd?.type !== type) throw new ForwarderError("bad forwarder reply");
  return text(sd.sdp);
}

function mids(r: Reply, n: number): string[] {
  const tracks: unknown = r.tracks;
  if (!Array.isArray(tracks) || tracks.length !== n) throw new ForwarderError("bad forwarder reply");
  return (tracks as readonly TrackReply[]).map((t) => {
    if (t.errorCode !== undefined) throw new ForwarderError("forwarder refused a track");
    return text(t.mid);
  });
}

/**
 * Cloudflare Realtime SFU over its HTTPS API at the base the owner configured (OM_REALTIME_API_BASE, Cloudflare's documented
 * `https://rtc.live.cloudflare.com/v1`). `fetcher` is the global fetch in production; tests bind a local stand-in.
 * The app token travels only in the Authorization header of these requests and never leaves the Home otherwise.
 */
export class CloudflareRealtime implements ForwardingBackend {
  constructor(
    private readonly base: string,
    private readonly appId: string,
    private readonly token: string,
    private readonly fetcher: (request: Request) => Promise<Response>,
  ) {
    if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~-]+)*$/.test(base) || !/^[A-Za-z0-9_-]{1,128}$/.test(appId) || token.length === 0) {
      throw new ForwarderError("forwarder not configured");
    }
  }

  private async call(method: "POST" | "PUT", path: string, body: unknown): Promise<Reply> {
    const response = await this.fetcher(new Request(`${this.base}/apps/${this.appId}/${path}`, {
      method, redirect: "manual", signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    if (!response.ok) throw new ForwarderError(`forwarder status ${String(response.status)}`);
    const raw = await response.text();
    if (raw.length > REPLY_MAX) throw new ForwarderError("forwarder reply too large");
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { throw new ForwarderError("bad forwarder reply"); }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ForwarderError("bad forwarder reply");
    const r = parsed as Reply;
    if (r.errorCode !== undefined) throw new ForwarderError("forwarder refused");
    return r;
  }

  async open(offer: string, publish: readonly PublishTrack[]): Promise<{ session: string; answer: string }> {
    const sd = { type: "offer", sdp: offer };
    if (publish.length === 0) {
      const r = await this.call("POST", "sessions/new", { sessionDescription: sd });
      return { session: text(r.sessionId), answer: sdpOf(r.sessionDescription, "answer") };
    }
    const session = text((await this.call("POST", "sessions/new", {})).sessionId);
    const r = await this.call("POST", `sessions/${encodeURIComponent(session)}/tracks/new`, {
      sessionDescription: sd,
      tracks: publish.map((t) => ({ location: "local", mid: t.mid, trackName: t.name })),
    });
    mids(r, publish.length);
    return { session, answer: sdpOf(r.sessionDescription, "answer") };
  }

  async pull(session: string, tracks: readonly PullTrack[]): Promise<{ mids: string[]; offer?: string }> {
    const r = await this.call("POST", `sessions/${encodeURIComponent(session)}/tracks/new`, {
      tracks: tracks.map((t) => ({
        location: "remote", sessionId: t.session, trackName: t.name,
        ...(t.rid === undefined ? {} : { simulcast: { preferredRid: t.rid, priorityOrdering: "none", ridNotAvailable: "asciibetical" } }),
      })),
    });
    const got = mids(r, tracks.length);
    return r.requiresImmediateRenegotiation === true ? { mids: got, offer: sdpOf(r.sessionDescription, "offer") } : { mids: got };
  }

  async layer(session: string, mid: string, rid: Rid): Promise<void> {
    const r = await this.call("PUT", `sessions/${encodeURIComponent(session)}/tracks/update`, {
      tracks: [{ mid, simulcast: { preferredRid: rid, priorityOrdering: "none", ridNotAvailable: "asciibetical" } }],
    });
    mids(r, 1);
  }

  async renegotiate(session: string, answer: string): Promise<void> {
    await this.call("PUT", `sessions/${encodeURIComponent(session)}/renegotiate`, { sessionDescription: { type: "answer", sdp: answer } });
  }

  async close(session: string, closing: readonly string[]): Promise<void> {
    if (closing.length === 0) return;
    await this.call("PUT", `sessions/${encodeURIComponent(session)}/tracks/close`, { tracks: closing.map((mid) => ({ mid })), force: true });
  }
}
