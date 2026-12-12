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

export type MeshPeerFact = CallMediaFact | "unreachable";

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
  /** The whole call cannot go on on this device (capture refused, the media worker failed). */
  readonly failed: (reason: CallTransportFailure) => void;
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

  constructor(env: GroupMeshEnvironment, me: string, facts: GroupMeshFacts, ice: MeshIcePolicy) {
    if (!DEVICE.test(me)) throw new Error("Invalid device");
    this.#env = env;
    this.#me = me;
    this.#facts = facts;
    this.#ice = ice;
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
        } else if (fact === "failed") {
          this.#fail("connection");
        } else if (typeof fact === "object") {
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
    const wanted = [...new Set(others)].filter((device) => DEVICE.test(device) && device !== this.#me).sort().slice(0, MESH_MAX_PEERS);
    this.#others = wanted;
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
      case "forget": await this.#post({ forget: change.sender }); this.#drop(change.sender); break;
      case "description": await this.#description(change.sender, change.descriptionKind, change.description); break;
      case "forward": change.capability.fill(0); break; // forwarding is the next transport, not the mesh
    }
  }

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

  #fail(reason: CallTransportFailure): void {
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
    for (const device of [...this.#peers.keys()]) this.#drop(device);
    this.#worker?.terminate();
    this.#capture.forEach((track) => { track.stop(); });
    this.#capture = [];
    this.#worker = undefined;
    this.#ready = undefined;
  }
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
