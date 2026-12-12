import { assert, describe, expect, it, vi } from "vitest";
import { GroupCallMesh, MESH_MAX_PEERS, type GroupMeshEnvironment, type MeshIcePolicy } from "./mesh";
import type { GroupId } from "@om/platform-api";
import type { GroupSFrameTransformOptions } from "./group-sframe-worker";

const LOW = "11".repeat(16);
const MID = "55".repeat(16);
const HIGH = "99".repeat(16);
const conversationId = "c" as GroupId;
const callId = "call";

class Track {
  enabled = true;
  stop = vi.fn();
  constructor(readonly kind: "audio" | "video") {}
}

function stream(tracks: Track[] = []): MediaStream {
  return { getTracks: () => tracks, addTrack: (track: Track) => { tracks.push(track); } } as unknown as MediaStream;
}

function transceiver(track: Track | null, kind = track?.kind ?? "audio") {
  const t = {
    sender: { track, transform: null as unknown, replaceTrack: vi.fn((next: Track) => { t.sender.track = next; return Promise.resolve(); }) },
    receiver: { track: new Track(kind), transform: null as unknown },
    direction: "recvonly",
  };
  return t;
}

class FakeConnection extends EventTarget {
  iceGatheringState = "complete";
  connectionState = "new";
  localDescription: RTCSessionDescriptionInit | undefined;
  transceivers: ReturnType<typeof transceiver>[] = [];
  remote: RTCSessionDescriptionInit[] = [];
  close = vi.fn();
  constructor(readonly config: RTCConfiguration, readonly sdp: string) { super(); }
  createOffer = vi.fn(() => Promise.resolve({ type: "offer", sdp: this.sdp } satisfies RTCSessionDescriptionInit));
  createAnswer = vi.fn(() => Promise.resolve({ type: "answer", sdp: this.sdp } satisfies RTCSessionDescriptionInit));
  setLocalDescription = vi.fn((desc: RTCSessionDescriptionInit) => { this.localDescription = desc; return Promise.resolve(); });
  setRemoteDescription = vi.fn((desc: RTCSessionDescriptionInit) => {
    this.remote.push(desc);
    if (desc.type === "offer" && this.transceivers.length === 0) this.transceivers.push(transceiver(null));
    return Promise.resolve();
  });
  addTransceiver = vi.fn((track: Track) => { const t = transceiver(track); this.transceivers.push(t); return t; });
  getTransceivers = () => this.transceivers;
  connected(value: string): void {
    this.connectionState = value;
    this.dispatchEvent(new Event("connectionstatechange"));
  }
}

class FakeWorker extends EventTarget {
  postMessage = vi.fn();
  terminate = vi.fn();
  send(data: unknown): void { this.dispatchEvent(new MessageEvent("message", { data })); }
}

function fixture(me: string, sdp = "v=0 candidate", ice: MeshIcePolicy = () => Promise.resolve({})) {
  const connections: FakeConnection[] = [];
  const worker = new FakeWorker();
  const mic = new Track("audio");
  const env: GroupMeshEnvironment = {
    peer: (config) => { const c = new FakeConnection(config, sdp); connections.push(c); return c as unknown as RTCPeerConnection; },
    worker: () => worker as unknown as Worker,
    transform: (_w, options: GroupSFrameTransformOptions) => options,
    media: { getUserMedia: vi.fn(() => Promise.resolve(stream([mic]))) },
    stream: () => stream(),
  };
  const facts = { describe: vi.fn(() => Promise.resolve()), stream: vi.fn(), peer: vi.fn(), failed: vi.fn() };
  const mesh = new GroupCallMesh(env, me, facts, ice);
  return { connections, worker, mic, facts, mesh };
}

describe("GroupCallMesh", () => {
  it("offers only to higher devices, sends keys to the worker once, and shows a peer only after its media opens", async () => {
    const f = fixture(MID);
    await f.mesh.start("audio");
    f.worker.send("ready");
    await f.mesh.sync([LOW, HIGH, MID]);
    expect(f.connections).toHaveLength(1);
    expect(f.facts.describe).toHaveBeenCalledWith(HIGH, "offer", "v=0 candidate");
    const [connection] = f.connections;
    assert(connection);
    expect(connection.config).toEqual({ iceServers: [], iceCandidatePoolSize: 0 });
    expect(connection.transceivers[0]?.sender.transform).toEqual({ direction: "send" });
    expect(connection.transceivers[0]?.receiver.transform).toEqual({ direction: "receive", sender: HIGH });
    expect(f.worker.postMessage).toHaveBeenCalledWith({ watch: HIGH }, []);

    const base = new Uint8Array(32).fill(7);
    await f.mesh.take({ kind: "send", conversationId, callId, kid: 3n, base });
    expect(base).toEqual(new Uint8Array(32));
    const sent = f.worker.postMessage.mock.calls.find(([command]) => "send" in (command as object));
    assert(sent);
    expect((sent[0] as { send: { kid: bigint; base: Uint8Array } }).send.kid).toBe(3n);
    expect(sent[1]).toHaveLength(1); // the key's buffer is transferred, not copied

    await f.mesh.take({ kind: "description", conversationId, callId, sender: HIGH, descriptionKind: "answer", description: "answer" });
    await f.mesh.take({ kind: "description", conversationId, callId, sender: HIGH, descriptionKind: "answer", description: "again" });
    expect(connection.remote).toEqual([{ type: "answer", sdp: "answer" }]);
    connection.connected("connected");
    expect(f.facts.peer).not.toHaveBeenCalledWith(HIGH, "active");
    f.worker.send("keyed");
    f.worker.send({ media: HIGH });
    expect(f.facts.peer).toHaveBeenCalledWith(HIGH, "active");

    // The lower device's offer is answered; an offer from a higher device and an answer from a lower one are dropped.
    await f.mesh.take({ kind: "description", conversationId, callId, sender: LOW, descriptionKind: "offer", description: "low offer" });
    expect(f.facts.describe).toHaveBeenCalledWith(LOW, "answer", "v=0 candidate");
    await f.mesh.take({ kind: "description", conversationId, callId, sender: HIGH, descriptionKind: "offer", description: "x" });
    await f.mesh.take({ kind: "description", conversationId, callId, sender: LOW, descriptionKind: "answer", description: "x" });
    expect(f.connections).toHaveLength(2);
    expect([...f.mesh.peers()].sort()).toEqual([LOW, HIGH]);

    // A device that leaves is forgotten in the worker and its connection closes.
    await f.mesh.take({ kind: "forget", conversationId, callId, sender: HIGH });
    expect(f.worker.postMessage).toHaveBeenCalledWith({ forget: HIGH }, []);
    expect(connection.close).toHaveBeenCalled();
    f.mesh.close();
    expect(f.mic.stop).toHaveBeenCalled();
    expect(f.worker.terminate).toHaveBeenCalled();
  });

  it("keeps strangers' devices relay-only, shows them unreachable without a lease, and refuses host candidates", async () => {
    const ice: MeshIcePolicy = (device) => Promise.resolve(device === HIGH ? undefined : { iceServers: [{ urls: "turn:t" }], iceTransportPolicy: "relay" });
    const f = fixture(LOW, "a=candidate:1 1 udp 1 10.0.0.1 9 typ host", ice);
    await f.mesh.start("audio");
    f.worker.send("ready");
    await f.mesh.sync([MID, HIGH]);
    expect(f.facts.peer).toHaveBeenCalledWith(HIGH, "unreachable");
    expect(f.connections[0]?.config.iceTransportPolicy).toBe("relay");
    expect(f.facts.describe).not.toHaveBeenCalled(); // a host candidate never leaves toward a relay-only peer
  });

  it("retries a broken pair a bounded number of times from the offering side, then reports it failed", async () => {
    const f = fixture(LOW);
    await f.mesh.start("audio");
    f.worker.send("ready");
    await f.mesh.sync([HIGH]);
    for (let i = 0; i < 3; i++) {
      const latest = f.connections.at(-1);
      assert(latest);
      latest.connected("failed");
      await vi.waitFor(() => { expect(f.connections.length).toBe(Math.min(i + 2, 3)); });
    }
    expect(f.facts.peer).toHaveBeenLastCalledWith(HIGH, "failed");
    expect(f.connections).toHaveLength(3);
  });

  it("connects to at most the direct limit and clears keys that arrive after it closed", async () => {
    const f = fixture("00".repeat(16));
    await f.mesh.start("audio");
    f.worker.send("ready");
    await f.mesh.sync(["01", "02", "03", "04"].map((d) => d.repeat(16)));
    expect(f.connections).toHaveLength(MESH_MAX_PEERS);
    f.mesh.close();
    const base = new Uint8Array(32).fill(1);
    await f.mesh.take({ kind: "receive", conversationId, callId, sender: HIGH, kid: 1n, base });
    expect(base).toEqual(new Uint8Array(32));
  });

  it("refuses to start where the browser cannot transform media", async () => {
    const mesh = new GroupCallMesh({ stream: () => stream() }, LOW, { describe: vi.fn(), stream: vi.fn(), peer: vi.fn(), failed: vi.fn() }, () => Promise.resolve({}));
    await expect(mesh.start("audio")).rejects.toMatchObject({ reason: "unsupported" });
  });
});
