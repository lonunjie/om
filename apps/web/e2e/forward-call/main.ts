// SPDX-License-Identifier: MPL-2.0
// Test page for the forwarded-call browser run (ADR-0305): the web client's own group-call transport (createGroupCallMesh, the
// mesh, the SFrame media worker and the seat client) driven with the key changes Core would hand over. Engineering test only;
// never part of a product build.
import type { GroupCallKeyChange, GroupId } from "@om/platform-api";
import { createGroupCallMesh } from "../../src/core/groupCallTransport";
import type { GroupCallMesh } from "@om/web-platform/mesh";

const connections: RTCPeerConnection[] = [];
const facts = { errors: [] as string[], peer: {} as Record<string, string>, history: [] as string[], failed: [] as string[], streams: [] as string[] };
const Base = RTCPeerConnection;
window.RTCPeerConnection = class extends Base {
  constructor(config?: RTCConfiguration) {
    super(config);
    connections.push(this);
  }
  override async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    try { await super.setRemoteDescription(description); } catch (error) { facts.errors.push(`setRemoteDescription(${description.type}): ${String(error)}`); throw error; }
  }
};

const bytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));
let mesh: GroupCallMesh | undefined;
const conversationId = "00".repeat(16) as unknown as GroupId;
const callId = "11".repeat(16);

type Wire =
  | { kind: "send"; kid: number; base: string }
  | { kind: "receive"; sender: string; kid: number; base: string }
  | { kind: "forget"; sender: string }
  | { kind: "forward"; sender: string; home: string; roomId: string; capability: string; index: number; roster: { index: number; device: string; join: number }[] };

const toChange = (w: Wire): GroupCallKeyChange => {
  switch (w.kind) {
    case "send": return { kind: "send", conversationId, callId, kid: BigInt(w.kid), base: bytes(w.base) };
    case "receive": return { kind: "receive", conversationId, callId, sender: w.sender, kid: BigInt(w.kid), base: bytes(w.base) };
    case "forget": return { kind: "forget", conversationId, callId, sender: w.sender };
    case "forward": return { kind: "forward", conversationId, callId, sender: w.sender, home: w.home, roomId: w.roomId, capability: bytes(w.capability), index: w.index, roster: w.roster };
  }
};

Object.assign(window, {
  forwardCall: {
    async start(me: string): Promise<void> {
      mesh = createGroupCallMesh(me, {
        describe: () => Promise.resolve(),
        stream: (device) => { facts.streams.push(device); },
        peer: (device, fact) => { facts.peer[device] = fact; facts.history.push(`${device.slice(0, 4)}:${fact}`); },
        failed: (reason) => { facts.failed.push(reason); },
      }, () => Promise.resolve(undefined));
      await mesh.start("video");
    },
    async take(w: Wire): Promise<void> { await mesh?.take(toChange(w)); },
    async sync(others: string[]): Promise<void> { await mesh?.sync(others); },
    close(): void { mesh?.close(); },
    facts: () => ({ ...facts, forwarded: mesh?.forwarded() ?? false, connections: connections.map((c) => c.connectionState) }),
    connections: () => connections,
  },
});
