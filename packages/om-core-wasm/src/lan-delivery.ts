// SPDX-License-Identifier: MPL-2.0
// 1:1 messages over an open `om-lan-v1` channel (ADR-0336, under ADR-0158 sections 5, 6 and 8). Each message the Home deposit
// would carry crosses the channel as one object transfer with `object_kind` 1 (`sealed_delivery_envelope`): the exact sealed
// envelope bytes, never a clear inner envelope. The receiver hands them to Core, which opens them on the ordinary receive
// path (delivery key, route binding, replay record, session), so a copy that later comes from the Home is taken once. The Home
// deposit is still sent: a transport acknowledgement here is never delivery, durability or a read receipt. Core decides what
// may go (the contact's same-Wi-Fi choice, an active relationship); this file only moves bytes and checks the declared SHA-256.
import type { ProfileExecutionContext } from "@om/platform-api";
import { decodeLanFrame, SEALED_DELIVERY_ENVELOPE, type LanFrameView } from "./lan-async-key-transfer";
import type { ScopeEngines } from "./scope-engines";
import type { WasmCore } from "./wasm";
import { fromHex, toHex } from "./types";

type Core = Pick<WasmCore, "call">;

/** Core opens no wrapper above this size, so the transport refuses it first. */
export const MAX_ENVELOPE = 140_000;
/** Transfers open at once in each direction on one channel; more wait for the next `push` or are dropped on arrival. */
export const MAX_OPEN = 16;

/** What this needs of the byte channel; `LanDataChannel` of `@om/web-platform/lan` satisfies it. */
export interface LanDeliveryBytes {
  send(bytes: Uint8Array): void;
  onMessage(cb: (bytes: Uint8Array) => void): void;
}

export interface LanDeliveryOptions {
  readonly core: Core;
  readonly engines: Pick<ScopeEngines, "lanTransfer" | "lanDelivery">;
  readonly ctx: ProfileExecutionContext;
  /** The relationship this channel was opened for, named by the host (the channel names no peer, ADR-0158 section 4). */
  readonly conversationId: string;
  readonly channel: LanDeliveryBytes;
  /** Lowercase hex SHA-256, synchronous. */
  readonly sha256: (bytes: Uint8Array) => string;
  /** The runtime's `runEngineStep` for this profile: a received message is made durable through it. */
  readonly runStep: <T>(call: () => T) => Promise<T>;
  /** Frames that are not part of a message transfer, for the host's other drivers on the same channel. */
  readonly onOtherFrame?: (bytes: Uint8Array) => void;
  /** 16 random bytes as hex; replaceable in tests. */
  readonly newTransferId?: () => string;
}

export interface LanDelivery {
  /** Sends every waiting message of this relationship that has not gone over this channel yet. Call when the channel opens
   *  and whenever Core's state changed. Never throws. */
  push(): void;
  /** Messages handed to Core from this channel (taken or not), for tests and diagnostics. */
  readonly received: number;
}

const randomId = (): string => toHex(crypto.getRandomValues(new Uint8Array(16)));

export function attachLanDelivery(o: LanDeliveryOptions): LanDelivery {
  const lt = o.engines.lanTransfer;
  const newId = o.newTransferId ?? randomId;
  const send = (f: Record<string, unknown>): void => {
    const r = o.core.call({ cmd: "lan_frame_encode", frame: f }) as { frame?: string; refused?: string };
    if (r.frame !== undefined) o.channel.send(fromHex(r.frame));
  };
  const went = new Set<number>(); // outbox ids already offered on this channel
  const out = new Map<string, { handle: string; bytes: Uint8Array; sent: number; ended: boolean }>();
  const inc = new Map<string, { handle: string; bytes: Uint8Array; digest: string }>();
  let received = 0;

  const pump = (id: string): void => {
    const t = out.get(id);
    if (!t) return;
    for (;;) {
      const r = lt.nextChunk(t.handle);
      if ("refused" in r || r.chunk === null) break;
      const { offset, len } = r.chunk;
      send({ kind: "chunk", transferId: id, offset, bytes: toHex(t.bytes.subarray(offset, offset + len)) });
      t.sent = Math.max(t.sent, offset + len);
    }
    if (!t.ended && t.sent >= t.bytes.length) {
      t.ended = true;
      send({ kind: "end", transferId: id });
    }
  };

  function offer(outboxId: number, bytes: Uint8Array): void {
    if (out.size >= MAX_OPEN || bytes.length === 0 || bytes.length > MAX_ENVELOPE) return;
    const id = newId();
    const handle = `lan-delivery-out:${id}`;
    const digest = o.sha256(bytes);
    // No BlobID names a sealed envelope; the digest stands in, and no receipt checks it (an envelope is not a file offer).
    if ("refused" in lt.openSender(handle, { blobId: digest, digest, total: bytes.length })) return;
    went.add(outboxId);
    out.set(id, { handle, bytes, sent: 0, ended: false });
    send({ kind: "begin", transferId: id, objectKind: SEALED_DELIVERY_ENVELOPE, totalBytes: bytes.length, sha256: digest });
    pump(id);
  }

  function take(bytes: Uint8Array): void {
    received++;
    void o.runStep(() => o.engines.lanDelivery.inbound(o.ctx, o.conversationId, bytes)).catch(() => undefined);
  }

  function route(f: LanFrameView): boolean {
    const id = f.transferId;
    if (id === undefined) return false;
    const mine = out.get(id);
    if (mine) {
      if (f.kind === "ack" && f.offset !== undefined) {
        lt.transportAck(mine.handle, f.offset);
        if (f.offset >= mine.bytes.length) out.delete(id);
        else pump(id);
      }
      return true;
    }
    const t = inc.get(id);
    if (f.kind === "begin") {
      if (f.objectKind !== SEALED_DELIVERY_ENVELOPE) return false;
      const total = f.totalBytes ?? 0;
      const handle = `lan-delivery-in:${id}`;
      // A repeated id, too many at once, an empty or oversized object: dropped here, never handed on.
      if (t || inc.size >= MAX_OPEN || total <= 0 || total > MAX_ENVELOPE || f.sha256 === undefined
        || "refused" in lt.openReceiver(handle, total)) return true;
      inc.set(id, { handle, bytes: new Uint8Array(total), digest: f.sha256 });
      send({ kind: "ack", transferId: id, offset: 0 });
      return true;
    }
    if (!t) return false;
    if (f.kind === "chunk" && f.offset !== undefined && f.bytes !== undefined) {
      const data = fromHex(f.bytes);
      const r = lt.accept(t.handle, f.offset, data.length);
      if ("refused" in r) return true; // out of order or over length: nothing stored, nothing acknowledged
      t.bytes.set(data, f.offset);
      send({ kind: "ack", transferId: id, offset: r.acknowledged });
    } else if (f.kind === "end") {
      inc.delete(id);
      const view = lt.receiverView(t.handle);
      if ("complete" in view && view.complete && o.sha256(t.bytes) === t.digest) take(t.bytes);
    }
    return true;
  }

  o.channel.onMessage((bytes) => {
    let f: LanFrameView;
    try { f = decodeLanFrame(o.core, bytes); } catch { return; }
    if (f.refused === undefined && route(f)) return;
    o.onOtherFrame?.(bytes);
  });

  return {
    push() {
      try {
        const r = o.engines.lanDelivery.outbound(o.ctx, o.conversationId);
        if ("refused" in r) return;
        for (const e of r.envelopes) if (!went.has(e.id)) offer(e.id, fromHex(e.bytes));
      } catch { /* Core busy or the profile closed: the next push tries again */ }
    },
    get received() { return received; },
  };
}
