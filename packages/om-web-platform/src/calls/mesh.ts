// ADR-0300 rules 1-3: a small group call connects every pair of joined devices directly, with one sending key per device
// (ADR-0293). Descriptions travel only through Core (`describe_call`), sealed to one device; this class never sees a Room.
import type { GroupCallDescriptionKind, GroupCallKeyChange } from "@om/platform-api";
import type { GroupSFrameCommand, GroupSFrameFact, GroupSFrameTransformOptions } from "./group-sframe-worker";
import { CallTransportError, type CallIceConfig, type CallMediaFact, type CallMediaKind, type CallTransportFailure } from "./transport";

/** The most other devices a direct call connects to (ADR-0300 rule 1: direct for about 4 devices, forwarding beyond). */
export const MESH_MAX_PEERS = 3;
const GATHER_MS = 3000;
const CONNECT_MS = 20_000;
const MAX_DESCRIPTION_BYTES = 16_384;
const MAX_RECONNECTS = 2;
const DEVICE = /^[0-9a-f]{32}$/;
const encode = new TextEncoder();
/** How long a call of more than 4 devices waits for a forwarding grant from a host this device knows (ADR-0305 "Whose forwarder"). */
export const FORWARD_WAIT_MS = 20_000;
/** Participants list the room's tracks at least every 20 seconds (ADR-0305, liveness); this also finds newly published tracks. */
const FORWARD_POLL_MS = 10_000;

export type MeshPeerFact = CallMediaFact | "unreachable" | "connecting";
/** `noForwarder`: more devices than a direct call holds, and no host this device knows forwards it. `allowance`: the host's media allowance is spent. */
export type MeshFailure = CallTransportFailure | "noForwarder" | "allowance";

/** A track in a forwarded room: the seat that published it and the Home's own serial (ADR-0305 rule 2). Kind 1 audio, 2 video. */
export interface ForwardTrackId { readonly index: number; readonly serial: number }

/** One seat in the host's forwarding room, as `@om/provider-http`'s participant client offers it. Errors carry `reason`. */
export interface ForwardSeatClient {
  session(offer: string, publish: readonly { readonly mid: string; readonly kind: 1 | 2 }[]): Promise<{ readonly answer: string; readonly published: readonly { readonly mid: string; readonly track: ForwardTrackId }[] }>;
  tracks(): Promise<readonly { readonly track: ForwardTrackId; readonly kind: 1 | 2 }[]>;
  pull(items: readonly { readonly track: ForwardTrackId; readonly layer?: 1 | 2 }[]): Promise<{ readonly pulled: readonly { readonly track: ForwardTrackId; readonly mid: string }[]; readonly offer?: string }>;
  renegotiate(answer: string): Promise<void>;
  close(mids: readonly string[]): Promise<void>;
}

/** Open a seat for a grant Core accepted, or `undefined` when its Home may not be used (not https, or a private address). */
export type ForwardOpener = (grant: { readonly home: string; readonly roomId: Uint8Array; readonly capability: Uint8Array }) => ForwardSeatClient | undefined;

interface Forwarded {
  readonly host: string;
  readonly home: string;
  readonly roomId: string;
  readonly index: number;
  readonly client: ForwardSeatClient;
  readonly connection: RTCPeerConnection;
  /** Seat -> device, from the newest grant of this host. */
  seats: Map<number, string>;
  /** `index:serial` of each pulled track -> the device that published it. */
  readonly pulled: Set<string>;
  readonly senderOfMid: Map<string, string>;
  readonly remotes: Map<string, MediaStream>;
  readonly media: Set<string>;
  readonly facts: Map<string, MeshPeerFact>;
  readonly transformed: Set<RTCRtpTransceiver>;
  timer: ReturnType<typeof setInterval> | undefined;
  busy: boolean;
}

export interface GroupMeshEnvironment {
  readonly peer?: (config: RTCConfiguration) => RTCPeerConnection;
  readonly media?: Pick<MediaDevices, "getUserMedia">;
  readonly worker?: () => Worker;
  readonly transform?: (worker: Worker, options: GroupSFrameTransformOptions) => RTCRtpScriptTransform;
  readonly stream: () => MediaStream;
}

export interface GroupMeshFacts {
  /** Hand one description to Core for `to` (the `describe_call` intent). */
  readonly describe: (to: string, kind: GroupCallDescriptionKind, description: string) => Promise<void>;
  readonly stream: (device: string, remote: MediaStream) => void;
  readonly peer: (device: string, fact: MeshPeerFact) => void;
  /** The whole call cannot go on on this device (capture refused, the media worker failed, no forwarder it may use). */
  readonly failed: (reason: MeshFailure) => void;
}

/**
 * The candidate policy toward one device, or `undefined` when it cannot be reached. Toward a device of someone who is not an
 * accepted contact the host returns relay-only with a TURN lease, or `undefined` without one (ADR-0300 rule 2).
 */
export type MeshIcePolicy = (device: string) => Promise<CallIceConfig | undefined>;

interface Peer {
  readonly device: string;
  readonly connection: RTCPeerConnection;
  readonly remote: MediaStream;
  readonly relayOnly: boolean;
  readonly transformed: Set<RTCRtpTransceiver>;
  timer: ReturnType<typeof setTimeout> | undefined;
  media: boolean;
  fact: MeshPeerFact | undefined;
  answered: boolean;
}

/** One mesh per joined group call on this device. */
export class GroupCallMesh {
  readonly #env: GroupMeshEnvironment;
  readonly #me: string;
  readonly #facts: GroupMeshFacts;
  readonly #ice: MeshIcePolicy;
  readonly #peers = new Map<string, Peer>();
  readonly #reconnects = new Map<string, number>();
  readonly #stop = new AbortController();
  #worker: Worker | undefined;
  #ready: Promise<void> | undefined;
  #keyed = false;
  #capture: MediaStreamTrack[] = [];
  #others: readonly string[] = [];
  readonly #open_forward: ForwardOpener | undefined;
  #forwarded: Forwarded | undefined;
  #waiting: ReturnType<typeof setTimeout> | undefined;

  constructor(env: GroupMeshEnvironment, me: string, facts: GroupMeshFacts, ice: MeshIcePolicy, forward?: ForwardOpener) {
    if (!DEVICE.test(me)) throw new Error("Invalid device");
    this.#env = env;
    this.#me = me;
    this.#facts = facts;
    this.#ice = ice;
    this.#open_forward = forward;
  }

  supported(): boolean {
    const { peer, media, worker, transform } = this.#env;
    return peer !== undefined && media !== undefined && worker !== undefined && transform !== undefined;
  }

  /** Ask for the microphone (and camera) once for the whole call, and start the media worker. */
  async start(kind: CallMediaKind): Promise<void> {
    const { media, worker } = this.#env;
    if (!this.supported() || !media || !worker) throw new CallTransportError("unsupported");
    if (this.#worker || this.#stop.signal.aborted) throw new CallTransportError("connection");
    const script = worker();
    this.#worker = script;
    this.#ready = new Promise((resolve, reject) => {
      const abort = () => { reject(new CallTransportError("connection")); };
      this.#stop.signal.addEventListener("abort", abort, { once: true });
      script.addEventListener("message", (event: MessageEvent<GroupSFrameFact>) => {
        const fact = event.data;
        if (fact === "ready") {
          this.#stop.signal.removeEventListener("abort", abort);
          resolve();
        } else if (fact === "keyed") {
          this.#keyed = true;
          for (const peer of this.#peers.values()) this.#update(peer);
          if (this.#forwarded) this.#forwardFacts(this.#forwarded);
        } else if (fact === "failed") {
          this.#fail("connection");
        } else if (typeof fact === "object") {
          const forwarded = this.#forwarded;
          if (forwarded && [...forwarded.seats.values()].includes(fact.media)) {
            forwarded.media.add(fact.media);
            this.#forwardFacts(forwarded);
          }
          const peer = this.#peers.get(fact.media);
          if (peer) {
            peer.media = true;
            this.#update(peer);
          }
        }
      });
      script.addEventListener("error", () => { this.#fail("connection"); });
      script.addEventListener("messageerror", () => { this.#fail("connection"); });
    });
    void this.#ready.catch(() => undefined);
    let captured: MediaStream;
    try {
      captured = await media.getUserMedia({ audio: true, video: kind === "video" });
    } catch (error) {
      const denied = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
      throw new CallTransportError(denied ? "permission" : "device");
    }
    this.#capture = captured.getTracks();
    if (this.#aborted()) {
      this.#capture.forEach((track) => { track.stop(); });
      this.#capture = [];
      throw new CallTransportError("connection");
    }
  }

  /** The joined devices besides this one, from Core's call view. Peers that left are closed; new ones are offered to. */
  async sync(others: readonly string[]): Promise<void> {
    const all = [...new Set(others)].filter((device) => DEVICE.test(device) && device !== this.#me).sort();
    if (this.#forwarded) {
      this.#others = all;
      this.#forwardFacts(this.#forwarded);
      return;
    }
    // More devices than a direct call holds: wait for a grant from a host this device knows, else end the call here
    // (ADR-0305 "Whose forwarder"). Never direct candidates or a stranger's forwarder for the devices past the cap.
    if (all.length > MESH_MAX_PEERS) {
      this.#waiting ??= setTimeout(() => {
        this.#waiting = undefined;
        if (!this.#forwarded && this.#others.length > MESH_MAX_PEERS) this.#fail("noForwarder");
      }, FORWARD_WAIT_MS);
      for (const device of all.slice(MESH_MAX_PEERS)) this.#facts.peer(device, "unreachable");
    } else {
      clearTimeout(this.#waiting);
      this.#waiting = undefined;
    }
    const wanted = all.slice(0, MESH_MAX_PEERS);
    this.#others = all.length > MESH_MAX_PEERS ? all : wanted;
    for (const device of [...this.#peers.keys()]) if (!wanted.includes(device)) this.#drop(device);
    await Promise.all(wanted.filter((device) => !this.#peers.has(device) && this.#me < device).map((device) => this.#offer(device)));
  }

  /** One change Core handed over: keys go to the worker, descriptions to the matching peer. */
  async take(change: GroupCallKeyChange): Promise<void> {
    if (this.#stop.signal.aborted) {
      if ("base" in change) change.base.fill(0);
      return;
    }
    switch (change.kind) {
      case "send": await this.#post({ send: { kid: change.kid, base: own(change.base) } }); break;
      case "receive": await this.#post({ receive: { sender: change.sender, kid: change.kid, base: own(change.base) } }); break;
      case "forget":
        await this.#post({ forget: change.sender });
        this.#drop(change.sender);
        if (this.#forwarded?.host === change.sender) this.#unforward(); // the host left: its room is gone
        break;
      case "description": if (!this.#forwarded) await this.#description(change.sender, change.descriptionKind, change.description); break;
      case "forward": await this.#forward(change); break;
    }
  }

  /**
   * Follow a forwarding grant Core accepted (ADR-0305 rules 4 and 5): Core hands one over only from a host who is this device's
   * own or an accepted contact's. A new grant from the same host and room only updates who holds which seat.
   */
  async #forward(change: Extract<GroupCallKeyChange, { kind: "forward" }>): Promise<void> {
    const capability = change.capability;
    try {
      const seats = new Map<number, string>();
      for (const seat of change.roster) if (DEVICE.test(seat.device)) seats.set(seat.index, seat.device);
      if (seats.get(change.index) !== this.#me || !DEVICE.test(change.sender) || !/^[0-9a-f]{32}$/.test(change.roomId)) return;
      const current = this.#forwarded;
      if (current && current.host === change.sender && current.roomId === change.roomId && current.home === change.home && current.index === change.index) {
        current.seats = seats;
        this.#forwardFacts(current);
        return;
      }
      const { peer: create, transform } = this.#env;
      const worker = this.#worker;
      if (!this.#open_forward || !create || !transform || !worker) return;
      const client = this.#open_forward({ home: change.home, roomId: hex(change.roomId), capability });
      if (!client) return; // a Home this device may not use: the call stays direct, or ends past the cap
      this.#unforward();
      for (const device of [...this.#peers.keys()]) this.#drop(device);
      clearTimeout(this.#waiting);
      this.#waiting = undefined;
      const connection = create({ iceServers: [], iceCandidatePoolSize: 0 });
      const forwarded: Forwarded = {
        host: change.sender, home: change.home, roomId: change.roomId, index: change.index, client, connection, seats,
        pulled: new Set(), senderOfMid: new Map(), remotes: new Map(), media: new Set(), facts: new Map(), transformed: new Set(),
        timer: undefined, busy: false,
      };
      this.#forwarded = forwarded;
      connection.addEventListener("connectionstatechange", () => {
        if (this.#forwarded !== forwarded) return;
        if (connection.connectionState === "failed") this.#fail("connection");
        else this.#forwardFacts(forwarded);
      });
      connection.addEventListener("track", ({ track, transceiver }) => {
        if (this.#forwarded !== forwarded) return;
        const device = transceiver.mid === null ? undefined : forwarded.senderOfMid.get(transceiver.mid);
        if (device === undefined) return; // a track this device did not pull: never shown, never opened
        if (!forwarded.transformed.has(transceiver)) {
          transceiver.receiver.transform = transform(worker, { direction: "receive", sender: device });
          forwarded.transformed.add(transceiver);
        }
        const remote = forwarded.remotes.get(device) ?? this.#env.stream();
        forwarded.remotes.set(device, remote);
        remote.addTrack(track);
        this.#facts.stream(device, remote);
      });
      for (const device of seats.values()) if (device !== this.#me) void this.#post({ watch: device }).catch(() => undefined);
      const publish: { mid: string; kind: 1 | 2 }[] = [];
      for (const track of this.#capture) {
        const transceiver = connection.addTransceiver(track, { direction: "sendonly", ...(track.kind === "video" ? { sendEncodings: SIMULCAST } : {}) });
        transceiver.sender.transform = transform(worker, { direction: "send" });
        forwarded.transformed.add(transceiver);
      }
      const offer = await gather(connection, await connection.createOffer(), this.#stop.signal, false);
      for (const transceiver of connection.getTransceivers()) {
        const kind = transceiver.sender.track?.kind;
        if (typeof transceiver.mid === "string" && kind !== undefined) publish.push({ mid: transceiver.mid, kind: kind === "video" ? 2 : 1 });
      }
      const reply = await client.session(offer, publish);
      if (this.#forwarded !== forwarded) return;
      await connection.setRemoteDescription({ type: "answer", sdp: reply.answer });
      forwarded.timer = setInterval(() => { void this.#pullNew(forwarded); }, FORWARD_POLL_MS);
      await this.#pullNew(forwarded);
    } catch (error) {
      this.#forwardFailed(error);
    } finally {
      capability.fill(0);
    }
  }

  /** List the room's tracks and pull those of the other seats this device has not pulled yet (the 360p layer for video). */
  async #pullNew(forwarded: Forwarded): Promise<void> {
    if (this.#forwarded !== forwarded || forwarded.busy) return;
    forwarded.busy = true;
    try {
      const tracks = await forwarded.client.tracks();
      if (this.#forwarded !== forwarded) return;
      const wanted = tracks.filter(({ track }) => track.index !== forwarded.index && forwarded.seats.has(track.index) && !forwarded.pulled.has(key(track)));
      if (wanted.length === 0) return;
      const reply = await forwarded.client.pull(wanted.map(({ track, kind }) => (kind === 2 ? { track, layer: 1 as const } : { track })));
      if (this.#forwarded !== forwarded) return;
      for (const { track, mid } of reply.pulled) {
        const device = forwarded.seats.get(track.index);
        if (device === undefined) continue;
        forwarded.pulled.add(key(track));
        forwarded.senderOfMid.set(mid, device);
      }
      if (reply.offer !== undefined) {
        const { connection } = forwarded;
        await connection.setRemoteDescription({ type: "offer", sdp: reply.offer });
        const answer = await connection.createAnswer();
        await connection.setLocalDescription(answer);
        const sdp = connection.localDescription?.sdp;
        if (sdp === undefined) throw new CallTransportError("connection");
        await forwarded.client.renegotiate(sdp);
      }
    } catch (error) {
      this.#forwardFailed(error);
    } finally {
      forwarded.busy = false;
    }
  }

  #forwardFailed(error: unknown): void {
    if (this.#stop.signal.aborted) return;
    const reason = (error as { readonly reason?: unknown } | null)?.reason;
    this.#fail(reason === "quota" ? "allowance" : error instanceof CallTransportError ? error.reason : "connection");
  }

  /** Each other device in the call: active once the room's connection is up, this device is keyed and a frame of theirs opened. */
  #forwardFacts(forwarded: Forwarded): void {
    if (this.#forwarded !== forwarded) return;
    const state = forwarded.connection.connectionState;
    const seated = new Set(forwarded.seats.values());
    for (const device of this.#others) {
      const fact: MeshPeerFact = !seated.has(device) ? "connecting"
        : state === "connected" && this.#keyed && forwarded.media.has(device) ? "active"
        : state === "disconnected" ? "interrupted" : "connecting";
      if (forwarded.facts.get(device) === fact) continue;
      forwarded.facts.set(device, fact);
      this.#facts.peer(device, fact);
    }
  }

  /** Leave the forwarding room (its host left, or this mesh closes). Seats are the host's to revoke; nothing is sent. */
  #unforward(): void {
    const forwarded = this.#forwarded;
    if (!forwarded) return;
    this.#forwarded = undefined;
    clearInterval(forwarded.timer);
    forwarded.connection.close();
    for (const remote of forwarded.remotes.values()) remote.getTracks().forEach((track) => { track.stop(); });
  }

  /** Whether this device is in a forwarded room now. */
  forwarded(): boolean { return this.#forwarded !== undefined; }

  async #post(command: GroupSFrameCommand): Promise<void> {
    const base = "send" in command ? command.send.base : "receive" in command ? command.receive.base : undefined;
    try {
      const ready = this.#ready;
      if (!ready || !this.#worker) throw new CallTransportError("connection");
      await ready;
      this.#worker.postMessage(command, base ? [base.buffer] : []);
    } finally {
      if (base && base.byteLength > 0) base.fill(0);
    }
  }

  async #description(sender: string, kind: GroupCallDescriptionKind, description: string): Promise<void> {
    if (!DEVICE.test(sender) || sender === this.#me || encode.encode(description).length > MAX_DESCRIPTION_BYTES) return;
    if (kind === "offer") {
      // ADR-0305: only the lower DeviceID offers. A new offer from the same device replaces the connection (its restart).
      if (!(sender < this.#me)) return;
      if (!this.#others.includes(sender) && this.#others.length >= MESH_MAX_PEERS) return;
      this.#drop(sender, false);
      await this.#answer(sender, description);
    } else if (kind === "answer") {
      const peer = this.#peers.get(sender);
      if (!(this.#me < sender) || !peer || peer.answered) return;
      peer.answered = true;
      try {
        await peer.connection.setRemoteDescription({ type: "answer", sdp: description });
        this.#watch(peer);
      } catch {
        this.#lost(peer);
      }
    }
    // ICE updates are not used: every description carries its gathered candidates.
  }

  async #open(device: string): Promise<Peer | undefined> {
    const { peer: create, transform } = this.#env;
    if (!create || !transform || !this.#worker) throw new CallTransportError("unsupported");
    const config = await this.#ice(device);
    if (this.#stop.signal.aborted) return;
    if (!config) {
      this.#facts.peer(device, "unreachable");
      return;
    }
    const connection = create({ iceServers: [], ...config, iceCandidatePoolSize: 0 });
    const peer: Peer = {
      device, connection, remote: this.#env.stream(), relayOnly: config.iceTransportPolicy === "relay",
      transformed: new Set(), timer: undefined, media: false, fact: undefined, answered: false,
    };
    this.#peers.set(device, peer);
    connection.addEventListener("connectionstatechange", () => { this.#update(peer); });
    connection.addEventListener("track", ({ track, transceiver }) => {
      if (this.#peers.get(device) !== peer) return;
      try {
        this.#attach(peer, transceiver);
      } catch {
        this.#lost(peer);
        return;
      }
      peer.remote.addTrack(track);
      this.#facts.stream(device, peer.remote);
    });
    void this.#post({ watch: device }).catch(() => undefined);
    return peer;
  }

  #attach(peer: Peer, transceiver: RTCRtpTransceiver): void {
    if (peer.transformed.has(transceiver)) return;
    const { transform } = this.#env;
    const worker = this.#worker;
    if (!transform || !worker) throw new CallTransportError("connection");
    transceiver.sender.transform = transform(worker, { direction: "send" });
    transceiver.receiver.transform = transform(worker, { direction: "receive", sender: peer.device });
    peer.transformed.add(transceiver);
  }

  async #offer(device: string): Promise<void> {
    try {
      const peer = await this.#open(device);
      if (!peer) return;
      for (const track of this.#capture) this.#attach(peer, peer.connection.addTransceiver(track, { direction: "sendrecv" }));
      const description = await gather(peer.connection, await peer.connection.createOffer(), this.#stop.signal, peer.relayOnly);
      if (this.#peers.get(device) !== peer) return;
      this.#watch(peer);
      await this.#facts.describe(device, "offer", description);
    } catch (error) {
      this.#refused(device, error);
    }
  }

  async #answer(device: string, offer: string): Promise<void> {
    try {
      const peer = await this.#open(device);
      if (!peer) return;
      await peer.connection.setRemoteDescription({ type: "offer", sdp: offer });
      for (const transceiver of peer.connection.getTransceivers()) {
        this.#attach(peer, transceiver);
        const track = this.#capture.find((value) => value.kind === transceiver.receiver.track.kind);
        if (track) {
          transceiver.direction = "sendrecv";
          await transceiver.sender.replaceTrack(track);
        }
      }
      const description = await gather(peer.connection, await peer.connection.createAnswer(), this.#stop.signal, peer.relayOnly);
      if (this.#peers.get(device) !== peer) return;
      this.#watch(peer);
      await this.#facts.describe(device, "answer", description);
    } catch (error) {
      this.#refused(device, error);
    }
  }

  #refused(device: string, error: unknown): void {
    if (this.#stop.signal.aborted) return;
    if (error instanceof CallTransportError && error.reason === "unsupported") {
      this.#fail("unsupported");
      return;
    }
    const peer = this.#peers.get(device);
    if (peer) this.#lost(peer);
    else this.#facts.peer(device, "failed");
  }

  #watch(peer: Peer): void {
    clearTimeout(peer.timer);
    peer.timer = setTimeout(() => { this.#lost(peer); }, CONNECT_MS);
  }

  #update(peer: Peer): void {
    if (this.#peers.get(peer.device) !== peer) return;
    const state = peer.connection.connectionState;
    if (state === "connected" && this.#keyed && peer.media) {
      clearTimeout(peer.timer);
      this.#reconnects.delete(peer.device);
      this.#report(peer, "active");
    } else if (state === "failed") {
      this.#lost(peer);
    } else if (state === "disconnected") {
      if (peer.fact === "active") this.#watch(peer);
      this.#report(peer, "interrupted");
    }
  }

  /** A pair that did not connect or broke: the offering side tries again a bounded number of times; the other side waits. */
  #lost(peer: Peer): void {
    if (this.#peers.get(peer.device) !== peer || this.#stop.signal.aborted) return;
    const device = peer.device;
    const tries = this.#reconnects.get(device) ?? 0;
    this.#drop(device, false);
    if (this.#me < device && tries < MAX_RECONNECTS && this.#others.includes(device)) {
      this.#reconnects.set(device, tries + 1);
      this.#facts.peer(device, "interrupted");
      void this.#offer(device);
    } else {
      this.#facts.peer(device, "failed");
    }
  }

  #report(peer: Peer, fact: MeshPeerFact): void {
    if (peer.fact === fact) return;
    peer.fact = fact;
    this.#facts.peer(peer.device, fact);
  }

  #drop(device: string, forget = true): void {
    const peer = this.#peers.get(device);
    if (forget) this.#reconnects.delete(device);
    if (!peer) return;
    this.#peers.delete(device);
    clearTimeout(peer.timer);
    peer.connection.close();
    peer.remote.getTracks().forEach((track) => { track.stop(); });
  }

  #fail(reason: MeshFailure): void {
    if (this.#stop.signal.aborted) return;
    this.close();
    this.#facts.failed(reason);
  }

  #aborted(): boolean { return this.#stop.signal.aborted; }

  /** The devices this mesh holds a connection to now. */
  peers(): readonly string[] { return [...this.#peers.keys()]; }

  setEnabled(kind: CallMediaKind, enabled: boolean): void {
    for (const track of this.#capture) if (track.kind === kind) track.enabled = enabled;
  }

  close(): void {
    if (this.#stop.signal.aborted) return;
    this.#stop.abort();
    clearTimeout(this.#waiting);
    this.#unforward();
    for (const device of [...this.#peers.keys()]) this.#drop(device);
    this.#worker?.terminate();
    this.#capture.forEach((track) => { track.stop(); });
    this.#capture = [];
    this.#worker = undefined;
    this.#ready = undefined;
  }
}

/** Video is published with both simulcast layers the Home names: `l` (360p) and `h` (720p) (ADR-0305, Home paths). */
const SIMULCAST: RTCRtpEncodingParameters[] = [{ rid: "l", scaleResolutionDownBy: 2, maxBitrate: 600_000 }, { rid: "h", maxBitrate: 1_700_000 }];

const key = (track: ForwardTrackId): string => `${String(track.index)}:${String(track.serial)}`;

function hex(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(text.slice(2 * i, 2 * i + 2), 16);
  return bytes;
}

function own(base: Uint8Array): Uint8Array<ArrayBuffer> {
  // Core hands over a one-shot writable copy; move it into a buffer of its own so it can be transferred, then clear the original.
  const copy = new Uint8Array(base.length);
  copy.set(base);
  base.fill(0);
  return copy;
}

/** Set the local description, wait for candidates (bounded), and return the SDP. Relay-only peers carry relay candidates only. */
async function gather(connection: RTCPeerConnection, local: RTCSessionDescriptionInit, signal: AbortSignal, relayOnly: boolean): Promise<string> {
  await connection.setLocalDescription(local);
  if (connection.iceGatheringState !== "complete" && !signal.aborted) {
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        connection.removeEventListener("icegatheringstatechange", changed);
        resolve();
      };
      const changed = () => { if (connection.iceGatheringState === "complete") finish(); };
      const timer = setTimeout(finish, GATHER_MS);
      connection.addEventListener("icegatheringstatechange", changed);
      signal.addEventListener("abort", finish, { once: true });
    });
  }
  let sdp = connection.localDescription?.sdp;
  if (signal.aborted || !sdp) throw new CallTransportError("connection");
  if (relayOnly) {
    const candidates = sdp.match(/^a=candidate:.*$/gm) ?? [];
    if (candidates.length === 0 || candidates.some((line) => !/\styp relay(?:\s|$)/.test(line))) throw new CallTransportError("connection");
    sdp = sdp.replace(/ raddr \S+(?: rport \d+)?/g, "");
  }
  if (encode.encode(sdp).length > MAX_DESCRIPTION_BYTES) throw new CallTransportError("connection");
  return sdp;
}

export function browserMeshEnvironment(worker: () => Worker): GroupMeshEnvironment {
  const media = (navigator as { readonly mediaDevices?: MediaDevices }).mediaDevices;
  const webCrypto = (globalThis as { readonly crypto?: Partial<Crypto> }).crypto;
  const supported = globalThis.isSecureContext && typeof RTCPeerConnection === "function" &&
    typeof RTCRtpScriptTransform === "function" && "transform" in RTCRtpSender.prototype &&
    "transform" in RTCRtpReceiver.prototype && typeof media?.getUserMedia === "function" &&
    typeof webCrypto?.subtle?.encrypt === "function";
  return {
    stream: () => new MediaStream(),
    ...(supported ? {
      peer: (config: RTCConfiguration) => new RTCPeerConnection(config),
      media,
      worker,
      transform: (script: Worker, options: GroupSFrameTransformOptions) => new RTCRtpScriptTransform(script, options),
    } : {}),
  };
}
