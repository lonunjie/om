// SPDX-License-Identifier: MPL-2.0
// Carries the sealed AsyncKeyBundle reply over a live LAN channel (ADR-0312 rule 2): one object transfer with
// `object_kind` 1 (`sealed_delivery_envelope`) and `transfer_id` equal to the request id, using the ordinary `LanFrameV1`
// framing and the Core transfer windows. The reply is a fetch answer, not an offer, so it carries no `object_receipt`:
// acknowledgements only move the window, and the requester's Core accepts at most one reply per request it recorded.
// Authority, sealing and verification stay in Core; this file only moves bytes and checks the declared SHA-256.
import type { ProfileExecutionContext } from "@om/platform-api";
import type { LanAsyncKeyBundle, ScopeEngines } from "./scope-engines";
import type { LanChannel } from "./lan-driver";
import type { WasmCore } from "./wasm";
import { fromHex, toHex } from "./types";

type Core = Pick<WasmCore, "call">;

/** The decoded fields a LAN frame may carry (the `lan_frame_decode` answer). */
export interface LanFrameView {
  readonly kind?: string;
  readonly transferId?: string;
  readonly objectKind?: number;
  readonly totalBytes?: number;
  readonly sha256?: string;
  readonly offset?: number;
  readonly bytes?: string;
  readonly id?: string;
  readonly refused?: string;
}

/** Lets a channel driver hand over the frames of an async-key transfer before its own handling. */
export interface LanFrameRouter {
  /** True when the frame belonged to an async-key transfer and was consumed. */
  route(frame: LanFrameView): boolean;
}

/** `sealed_delivery_envelope` in the frozen `lan_object_kind` registry. */
export const SEALED_DELIVERY_ENVELOPE = 1;
/** The requester's Core refuses a wrapper above this size, so the transport refuses it first. */
export const MAX_SEALED_BUNDLE = 140_000;
/** Matches the requester table (ADR-0312 rule 3); the responder serves at most this many replies at once. */
export const MAX_OPEN_REPLIES = 16;

const encode = (core: Core, f: Record<string, unknown>): Uint8Array => {
  const r = core.call({ cmd: "lan_frame_encode", frame: f }) as { frame?: string; refused?: string };
  if (r.frame === undefined) throw new Error(`lan frame refused: ${r.refused ?? "unknown"}`);
  return fromHex(r.frame);
};

export const decodeLanFrame = (core: Core, bytes: Uint8Array): LanFrameView =>
  core.call({ cmd: "lan_frame_decode", bytes: toHex(bytes) }) as LanFrameView;

export interface LanAsyncKeyReplySenderOptions {
  readonly core: Core;
  readonly engines: ScopeEngines;
  /** Lowercase hex SHA-256 of the exact bytes. */
  readonly sha256: (bytes: Uint8Array) => string;
}

export interface LanAsyncKeyReplySender extends LanFrameRouter {
  /** The `LanAsyncKeyResponder.sendBundle` adapter. A reply that cannot start is dropped; the requester times out. */
  sendBundle(channel: LanChannel, bundle: LanAsyncKeyBundle): void;
}

/** The responder's side: sends each sealed reply as its own transfer and routes that transfer's acknowledgements. */
export function createLanAsyncKeyReplySender(o: LanAsyncKeyReplySenderOptions): LanAsyncKeyReplySender {
  const lt = o.engines.lanTransfer;
  const open = new Map<string, { channel: LanChannel; handle: string; bytes: Uint8Array; sent: number; ended: boolean }>();
  const pump = (transferId: string): void => {
    const t = open.get(transferId);
    if (!t) return;
    for (;;) {
      const r = lt.nextChunk(t.handle);
      if ("refused" in r || r.chunk === null) break;
      const { offset, len } = r.chunk;
      t.channel.send(encode(o.core, { kind: "chunk", transferId, offset, bytes: toHex(t.bytes.subarray(offset, offset + len)) }));
      t.sent = Math.max(t.sent, offset + len);
    }
    if (!t.ended && t.sent >= t.bytes.length) {
      t.ended = true;
      t.channel.send(encode(o.core, { kind: "end", transferId }));
    }
  };
  return {
    sendBundle(channel, bundle) {
      const transferId = bundle.requestId;
      if (open.has(transferId) || open.size >= MAX_OPEN_REPLIES) return;
      const bytes = fromHex(bundle.sealedBundle);
      if (bytes.length === 0 || bytes.length > MAX_SEALED_BUNDLE) return;
      const digest = o.sha256(bytes);
      const handle = `lan-async-key-reply:${transferId}`;
      // No BlobID names a sealed envelope; the digest stands in, and no receipt ever checks it.
      if ("refused" in lt.openSender(handle, { blobId: digest, digest, total: bytes.length })) return;
      open.set(transferId, { channel, handle, bytes, sent: 0, ended: false });
      channel.send(encode(o.core, {
        kind: "begin", transferId, objectKind: SEALED_DELIVERY_ENVELOPE, totalBytes: bytes.length, sha256: digest,
      }));
      pump(transferId);
    },
    route(f) {
      if (f.transferId === undefined) return false;
      const t = open.get(f.transferId);
      if (!t) return false;
      if (f.kind === "ack" && f.offset !== undefined) {
        lt.transportAck(t.handle, f.offset);
        if (f.offset >= t.bytes.length) open.delete(f.transferId);
        else pump(f.transferId);
      }
      return true;
    },
  };
}

export interface LanAsyncKeyFetcherOptions {
  readonly core: Core;
  readonly engines: ScopeEngines;
  readonly ctx: ProfileExecutionContext;
  /** The relationship this channel belongs to, named by the host. */
  readonly conversationId: string;
  readonly channel: LanChannel;
  readonly sha256: (bytes: Uint8Array) => string;
}

export interface LanAsyncKeyFetcher extends LanFrameRouter {
  /**
   * Sends one `fetch_async_key` for a capability the peer issued. `done` gets the verified bundle hex, or `null` for a
   * refusal, a denial or any transfer fault. The host drops a fetch that has no answer after the 60-second request life.
   */
  fetch(capability: string, done: (bundle: string | null) => void): void;
}

/** The requester's side: one fetch per request id, received as one transfer and opened only by Core. */
export function createLanAsyncKeyFetcher(o: LanAsyncKeyFetcherOptions): LanAsyncKeyFetcher {
  const lt = o.engines.lanTransfer;
  const pending = new Map<string, { done: (bundle: string | null) => void; digest?: string; bytes?: Uint8Array; acked: number }>();
  const finish = (requestId: string, bundle: string | null): void => {
    const p = pending.get(requestId);
    pending.delete(requestId);
    p?.done(bundle);
  };
  const ack = (transferId: string, offset: number): void => {
    o.channel.send(encode(o.core, { kind: "ack", transferId, offset }));
  };
  return {
    fetch(capability, done) {
      const asked = o.engines.lanAsyncKey.request(o.ctx, o.conversationId, capability);
      if ("refused" in asked) {
        done(null);
        return;
      }
      pending.set(asked.requestId, { done, acked: 0 });
      o.channel.send(fromHex(asked.frame));
    },
    route(f) {
      const id = f.kind === "error" ? f.id : f.transferId;
      if (id === undefined) return false;
      const p = pending.get(id);
      if (!p) return false;
      const handle = `lan-async-key-fetch:${id}`;
      if (f.kind === "error") {
        finish(id, null);
      } else if (f.kind === "begin") {
        const total = f.totalBytes ?? 0;
        if (p.bytes || f.objectKind !== SEALED_DELIVERY_ENVELOPE || total <= 0 || total > MAX_SEALED_BUNDLE || f.sha256 === undefined
          || "refused" in lt.openReceiver(handle, total)) {
          finish(id, null);
        } else {
          p.bytes = new Uint8Array(total);
          p.digest = f.sha256;
          ack(id, 0);
        }
      } else if (f.kind === "chunk" && p.bytes && f.offset !== undefined && f.bytes !== undefined) {
        const data = fromHex(f.bytes);
        const r = lt.accept(handle, f.offset, data.length);
        if ("refused" in r) return true; // out of order or over length: nothing stored, nothing acknowledged
        p.bytes.set(data, f.offset);
        p.acked = r.acknowledged;
        ack(id, p.acked);
      } else if (f.kind === "end" && p.bytes) {
        const view = lt.receiverView(handle);
        const complete = "complete" in view && view.complete && o.sha256(p.bytes) === p.digest;
        const opened = complete ? o.engines.lanAsyncKey.open(o.ctx, o.conversationId, id, toHex(p.bytes)) : null;
        finish(id, opened && !("refused" in opened) ? opened.bundle : null);
      }
      return true;
    },
  };
}
