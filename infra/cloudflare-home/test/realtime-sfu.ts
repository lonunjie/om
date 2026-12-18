// SPDX-License-Identifier: AGPL-3.0-or-later
// A local forwarder that really forwards media, behind the same Realtime HTTPS API subset as realtime-standin.ts (sessions/new,
// tracks/new local and remote, renegotiate, tracks/update, tracks/close, as in Cloudflare's published OpenAPI description). It is
// built on werift (a WebRTC stack in TypeScript), so browsers can publish and pull through the reference Home in a test
// (ADR-0305, the forwarded-call browser run). It sees what a forwarder sees: SDP, RTP headers and SFrame ciphertext, never a key.
// No Cloudflare account, app or key is involved. Test only.
import {
  MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, RTCRtpHeaderExtensionParameters, useSdesMid, useSdesRTPStreamId,
  useRepairedRtpStreamId, type RTCRtpTransceiver,
} from "werift";
import { APP, TOKEN } from "./realtime-standin";

interface Pull { readonly source: Local; rid: string | undefined; readonly transceiver: RTCRtpTransceiver; attached: MediaStreamTrack | undefined; since: number; ssrc: number | undefined }
interface Local { readonly session: string; readonly name: string; readonly transceiver: RTCRtpTransceiver; closed: boolean }
interface Session { readonly id: string; readonly pc: RTCPeerConnection; readonly pulls: Map<string, Pull> }

/**
 * Fresh codec and header-extension settings for each connection. werift renumbers header extensions from 1 when a connection is
 * made; the ids are set back afterwards to the ones Chrome offers (mid 4, rid 10, repaired rid 11, dependency descriptor 12), so the m-sections the
 * forwarder adds for pulls name each extension as the published ones do (Chrome refuses a bundle that does not).
 */
function connection(): RTCPeerConnection {
  const mid = new RTCRtpHeaderExtensionParameters({ uri: useSdesMid().uri });
  const rid = new RTCRtpHeaderExtensionParameters({ uri: useSdesRTPStreamId().uri });
  const rrid = new RTCRtpHeaderExtensionParameters({ uri: useRepairedRtpStreamId().uri });
  // The dependency descriptor carries the frame structure outside the payload: an SFrame-encrypted VP8 frame hides the
  // codec's own key-frame bit, so without it Chrome cannot tell key frames from delta frames and
  // most pulled videos never decode (seen in this run). A forwarder in front of OM's group calls has to pass it through.
  // eslint-disable-next-line no-restricted-syntax -- an RTP header-extension name (a URI by convention), never fetched
  const dd = new RTCRtpHeaderExtensionParameters({ uri: "https://aomediacodec.github.io/av1-rtp-spec/#dependency-descriptor-rtp-header-extension" });
  const pc = new RTCPeerConnection({
    iceServers: [],
    codecs: {
      audio: [new RTCRtpCodecParameters({ mimeType: "audio/opus", clockRate: 48000, channels: 2, payloadType: 111 })],
      video: [new RTCRtpCodecParameters({
        mimeType: "video/VP8", clockRate: 90000, payloadType: 96,
        rtcpFeedback: [{ type: "nack" }, { type: "nack", parameter: "pli" }, { type: "ccm", parameter: "fir" }],
      })],
    },
    headerExtensions: { audio: [mid], video: [mid, rid, rrid, dd] },
  });
  mid.id = 4;
  rid.id = 10;
  rrid.id = 11;
  dd.id = 12;
  return pc;
}

async function gathered(pc: RTCPeerConnection): Promise<void> {
  const deadline = Date.now() + 5000;
  while (pc.iceGatheringState !== "complete" && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
}


/** Counts what passed through, for the test's own checks. */
export interface ForwarderCounts { packets: number; pliSent: number; ridsSeen: Set<string> }

export class RealtimeSfu {
  constructor(private readonly base: string) {}

  readonly sessions = new Map<string, Session>();
  readonly locals = new Map<string, Local>(); // `${session}/${trackName}`
  readonly counts: ForwarderCounts = { packets: 0, pliSent: 0, ridsSeen: new Set() };
  private n = 0;
  private readonly timer = setInterval(() => { void this.keyframes(); }, 1000);

  close(): void {
    clearInterval(this.timer);
    for (const s of this.sessions.values()) void s.pc.close();
  }

  /** Asks every pulled video source for a key frame, so a receiver that joined late can start decoding. */
  private async keyframes(): Promise<void> {
    for (const s of this.sessions.values()) for (const p of s.pulls.values()) {
      if (!p.attached || p.source.closed || p.attached.kind !== "video" || p.ssrc === undefined) continue;
      try { await p.source.transceiver.receiver.sendRtcpPLI(p.ssrc); this.counts.pliSent++; } catch { /* not connected yet */ }
    }
  }

  /** Forwards one source track (its simulcast layer `rid` for video) to one pulled transceiver; retries until the layer arrives. */
  private attach(pull: Pull): void {
    const receiver = pull.source.transceiver.receiver;
    const byRid = receiver.trackByRID as Record<string, MediaStreamTrack>;
    for (const rid of Object.keys(byRid)) this.counts.ridsSeen.add(rid);
    const wanted = pull.rid !== undefined ? byRid[pull.rid] : undefined;
    const fallback = receiver.tracks.find((t) => t.rid === undefined) ?? receiver.tracks.slice().sort((a, b) => (a.rid ?? "").localeCompare(b.rid ?? ""))[0];
    // Wait up to 3 s for the asked layer before taking another one ("asciibetical", as ridNotAvailable asks).
    const track = wanted ?? (Date.now() - pull.since > 3000 ? fallback : undefined);
    if (track === undefined) {
      if (!pull.source.closed) setTimeout(() => { this.attach(pull); }, 100);
      return;
    }
    if (pull.attached === track) return;
    pull.attached = track;
    // Each pull gets a track of its own that the source's packets are copied into: one werift source track handed to several
    // senders reached only the first of them in this run.
    const relay = new MediaStreamTrack({ kind: track.kind });
    void pull.transceiver.sender.replaceTrack(relay);
    // The layer's SSRC is learnt from its packets (a simulcast layer is announced by rid only), for key-frame requests.
    pull.ssrc = undefined;
    const { unSubscribe } = track.onReceiveRtp.subscribe((rtp) => {
      if (pull.attached !== track) { unSubscribe(); return; }
      this.counts.packets++;
      pull.ssrc ??= rtp.header.ssrc;
      relay.writeRtp(rtp.clone());
    });
  }

  readonly fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.origin + "/v1" !== this.base || request.headers.get("authorization") !== `Bearer ${TOKEN}`) return new Response(null, { status: 401 });
    const parts = url.pathname.replace(`/v1/apps/${APP}/`, "").split("/");
    const body = await request.json() as Record<string, unknown>;
    const sd = body["sessionDescription"] as { type: "offer" | "answer"; sdp: string } | undefined;
    if (parts[0] === "sessions" && parts[1] === "new") {
      const id = `s${String(this.n++)}`;
      const pc = connection();
      const session: Session = { id, pc, pulls: new Map() };
      this.sessions.set(id, session);
      if (!sd) return Response.json({ sessionId: id });
      await pc.setRemoteDescription(sd);
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      return Response.json({ sessionId: id, sessionDescription: { type: "answer", sdp: pc.localDescription?.sdp } });
    }
    const s = this.sessions.get(parts[1] ?? "");
    if (!s) return Response.json({ errorCode: "session_not_found" });
    const tracks = (body["tracks"] ?? []) as { location?: string; mid?: string; trackName?: string; sessionId?: string; simulcast?: { preferredRid: string } }[];
    switch (parts.slice(2).join("/")) {
      case "tracks/new": {
        if (tracks.every((t) => t.location === "local")) {
          if (!sd) return Response.json({ errorCode: "missing_offer" });
          await s.pc.setRemoteDescription(sd);
          await s.pc.setLocalDescription(await s.pc.createAnswer());
          await gathered(s.pc);
          const out = tracks.map((t) => {
            const transceiver = s.pc.getTransceivers().find((x) => x.mid === t.mid);
            if (!transceiver) return { mid: t.mid, errorCode: "mid_not_found" };
            this.locals.set(`${s.id}/${t.trackName ?? ""}`, { session: s.id, name: t.trackName ?? "", transceiver, closed: false });
            return { mid: t.mid, trackName: t.trackName };
          });
          return Response.json({ sessionDescription: { type: "answer", sdp: s.pc.localDescription?.sdp }, tracks: out });
        }
        const out: { mid?: string; errorCode?: string }[] = [];
        for (const t of tracks) {
          const source = this.locals.get(`${t.sessionId ?? ""}/${t.trackName ?? ""}`);
          if (!source || source.closed) { out.push({ errorCode: "track_not_found" }); continue; }
          const transceiver = s.pc.addTransceiver(source.transceiver.kind, { direction: "sendonly" });
          const pull: Pull = { source, rid: t.simulcast?.preferredRid, transceiver, attached: undefined, since: Date.now(), ssrc: undefined };
          out.push({ mid: "" });
          (out.at(-1) as { pull?: Pull }).pull = pull;
        }
        await s.pc.setLocalDescription(await s.pc.createOffer());
        await gathered(s.pc);
        const reply = out.map((o) => {
          const pull = (o as { pull?: Pull }).pull;
          if (!pull) return o;
          const mid = pull.transceiver.mid ?? "";
          s.pulls.set(mid, pull);
          this.attach(pull);
          return { mid };
        });
        return Response.json({ requiresImmediateRenegotiation: true, sessionDescription: { type: "offer", sdp: s.pc.localDescription?.sdp }, tracks: reply });
      }
      case "renegotiate":
        if (sd?.type !== "answer") return Response.json({ errorCode: "missing_answer" });
        await s.pc.setRemoteDescription(sd);
        return Response.json({});
      case "tracks/update":
        return Response.json({
          tracks: tracks.map((t) => {
            const pull = s.pulls.get(t.mid ?? "");
            if (!pull) return { mid: t.mid, errorCode: "mid_not_found" };
            pull.rid = t.simulcast?.preferredRid;
            pull.since = Date.now();
            this.attach(pull);
            return { mid: t.mid };
          }),
        });
      case "tracks/close":
        for (const t of tracks) {
          const pull = s.pulls.get(t.mid ?? "");
          if (pull) { pull.attached = undefined; s.pulls.delete(t.mid ?? ""); }
          for (const local of this.locals.values()) if (local.session === s.id && local.transceiver.mid === t.mid) local.closed = true;
        }
        return Response.json({ tracks: tracks.map((t) => ({ mid: t.mid })) });
      default:
        return new Response(null, { status: 404 });
    }
  };
}
