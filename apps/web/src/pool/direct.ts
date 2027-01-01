// SPDX-License-Identifier: MPL-2.0
// Pool pieces straight between the person's own devices (ADR-0466): the same `om-lan-v1` channel and sealed codes as
// "Connect now" with a contact (ADR-0158 sections 3 to 6), opened between two linked devices. A device asks for a piece with
// `fetch_blob` and the other answers with the sealed bytes it keeps itself; nothing else crosses. Core seals and opens the
// codes, says which devices are ours, and checks every piece that arrives against the file list before it is used.
import type { PoolPieceView } from "@om/core-wasm";
import type { ProfileExecutionContext } from "@om/platform-api";
import { lanDirectChannel } from "../../../../packages/om-core-wasm/src/lan-direct-channel";
import { lanInitiate, lanRespond, type SessionPeer } from "../../../../packages/om-core-wasm/src/lan-session";
import type { DirectChannel } from "../../../../packages/om-core-wasm/src/direct-driver";
import type { DirectFrame } from "../../../../packages/om-core-wasm/src/types";
import type { WasmCore } from "../../../../packages/om-core-wasm/src/wasm";
import type { NearbyLinkService } from "../../../../packages/om-ui/src/conversations/nearby";
import type { LocalLinkBytes } from "../host/lan/local-link";
import { createNearbyLinkService } from "../host/lan/nearby-link";

/** What the pool gives the channel: the sealed bytes this device keeps, and to be told when another device is there. */
export interface PoolDirectHost {
  readonly offer: (blobId: string) => Promise<{ readonly poolId: string; readonly bytes: Uint8Array } | null>;
  readonly connected: () => void;
}

export interface PoolDirect {
  /** "Connect now" between two of the person's own devices; the conversation id is not used. */
  readonly link: NearbyLinkService;
  attach(host: PoolDirectHost): void;
  /** A channel to one of our devices is open. */
  linked(): boolean;
  /** The sealed piece from a connected device of ours, or null. Unchecked: Core checks it before any use. */
  fetch(poolId: string, piece: PoolPieceView): Promise<Uint8Array | null>;
  close(): void;
}

export interface PoolDirectOptions {
  readonly core: Pick<WasmCore, "call">;
  readonly ctx: ProfileExecutionContext;
  /** A fresh `om-lan-v1` peer for each attempt. */
  readonly newPeer: () => SessionPeer<LocalLinkBytes>;
  /** Lowercase hex SHA-256 of the bytes. */
  readonly sha256: (bytes: Uint8Array) => string;
  readonly renderQr?: NearbyLinkService["renderQr"];
  /** How long a request waits for the next frame. */
  readonly idleMs?: number;
}

const CHUNK = 16_384;
const HIGH_WATER = 262_144;
/** Requests waiting to be answered on one channel; a device asks one at a time, so more is not an honest peer. */
const MAX_ASKED = 4;

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const bytesOf = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const randomId = (): string => hex(crypto.getRandomValues(new Uint8Array(16)));

/** Several envelopes in one code: each with its length in two bytes. */
const pack = (envelopes: readonly string[]): string => envelopes.map((e) => (e.length / 2).toString(16).padStart(4, "0") + e).join("");
function unpack(packed: string): string[] {
  const out: string[] = [];
  for (let at = 0; at < packed.length;) {
    const length = parseInt(packed.slice(at, at + 4), 16) * 2;
    const envelope = packed.slice(at + 4, at + 4 + length);
    if (!(length > 0) || envelope.length !== length) return [];
    out.push(envelope);
    at += 4 + length;
  }
  return out;
}

/** What Core answers to the three `own_device_lan` operations. */
interface Reply {
  readonly refused?: string;
  readonly devices?: readonly string[];
  readonly envelopes?: readonly { readonly envelope: string }[];
  readonly deviceId?: string;
  readonly kind?: "offer" | "answer";
  readonly sessionId?: string;
  readonly sdp?: string;
}

interface Link {
  readonly channel: DirectChannel;
  /** One request of ours at a time. */
  ask(poolId: string, piece: PoolPieceView): Promise<Uint8Array | null>;
}

export function createPoolDirect(o: PoolDirectOptions): PoolDirect {
  const { core, ctx } = o;
  const links = new Map<string, Link>();
  let host: PoolDirectHost | undefined;
  const call = (op: Record<string, unknown>): Reply => core.call({ cmd: "own_device_lan", ctx, op }) as Reply;
  /** Core's answer, read afresh: a removed device or a raised protection level stops the next piece. */
  const ours = (device: string): boolean => {
    try { return call({ kind: "devices" }).devices?.includes(device) === true; } catch { return false; }
  };

  function open(device: string, rest: LocalLinkBytes): void {
    const channel = lanDirectChannel(core, rest);
    let take: ((f: DirectFrame) => void) | undefined;
    let drained: (() => void) | undefined;
    let closed = false;
    let asked = 0;
    let serving: Promise<void> = Promise.resolve();
    let asking: Promise<unknown> = Promise.resolve();

    const serve = async (f: DirectFrame & { kind: "fetch_blob" }): Promise<void> => {
      const got = !closed && ours(device) ? await host?.offer(f.blobId) : null;
      // The request names the pool; only the channel, opened with our own device, gives it any standing.
      if (!got || got.poolId !== f.readCap) {
        await channel.send({ kind: "error", id: f.requestId, code: 1 });
        return;
      }
      const transferId = randomId();
      await channel.send({ kind: "begin", transferId, totalBytes: got.bytes.length, sha256: o.sha256(got.bytes) });
      for (let offset = 0; offset < got.bytes.length; offset += CHUNK) {
        while (!closed && channel.buffered > HIGH_WATER) await new Promise<void>((resolve) => { drained = resolve; });
        if (closed) return;
        await channel.send({ kind: "chunk", transferId, offset, bytes: hex(got.bytes.subarray(offset, offset + CHUNK)) });
      }
      await channel.send({ kind: "end", transferId });
    };

    const receive = (poolId: string, piece: PoolPieceView): Promise<Uint8Array | null> => new Promise((resolve) => {
      if (closed || !ours(device)) { resolve(null); return; }
      const requestId = randomId();
      /** The sealed piece is the file's bytes and a 16-byte tag; nothing longer is taken. */
      const size = piece.size + 16;
      let transfer: { readonly id: string; readonly sha256: string; readonly bytes: Uint8Array; got: number } | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (bytes: Uint8Array | null): void => { clearTimeout(timer); take = undefined; resolve(bytes); };
      /** A stream that went wrong cannot be told apart from the next one, so the channel goes with it. */
      const broken = (): void => { done(null); channel.close(); };
      const wait = (): void => { clearTimeout(timer); timer = setTimeout(broken, o.idleMs ?? 30_000); };
      take = (f) => {
        wait();
        if (f.kind === "error") { if (f.id === requestId) done(null); return; }
        if (f.kind === "begin" && transfer === undefined && f.totalBytes === size) {
          transfer = { id: f.transferId, sha256: f.sha256, bytes: new Uint8Array(size), got: 0 };
        } else if (f.kind === "chunk" && transfer?.id === f.transferId && f.offset === transfer.got && f.offset + f.bytes.length / 2 <= size) {
          const chunk = bytesOf(f.bytes);
          transfer.bytes.set(chunk, transfer.got);
          transfer.got += chunk.length;
        } else if (f.kind === "end" && transfer?.id === f.transferId && transfer.got === size && o.sha256(transfer.bytes) === transfer.sha256) {
          done(transfer.bytes);
        } else {
          broken();
        }
      };
      wait();
      channel.send({ kind: "fetch_blob", requestId, readCap: poolId, blobId: piece.blobId, digest: piece.digest }).catch(broken);
    });

    const link: Link = {
      channel,
      ask(poolId, piece) {
        const next = asking.then(() => receive(poolId, piece));
        asking = next.catch(() => undefined);
        return next;
      },
    };
    channel.onFrame((f) => {
      if (f.kind !== "fetch_blob") { take?.(f); return; }
      if (asked >= MAX_ASKED) { channel.close(); return; }
      asked++;
      serving = serving.then(() => serve(f)).catch(() => { channel.close(); }).finally(() => { asked--; });
    });
    channel.onDrain(() => { drained?.(); });
    channel.onClose(() => {
      closed = true;
      drained?.();
      take?.({ kind: "error", id: "", code: 1 });
      if (links.get(device) === link) links.delete(device);
    });
    links.get(device)?.channel.close();
    links.set(device, link);
  }

  /** The device whose code was last opened: the answer goes to it alone, and the channel is its. */
  const localLink = {
    async open(_: string, x: { readonly role: "initiate" | "respond"; readonly signaller: Parameters<typeof lanRespond>[0]["signaller"]; readonly peer: SessionPeer<LocalLinkBytes> }) {
      if ((call({ kind: "devices" }).devices?.length ?? 0) === 0) return null;
      let device: string | undefined;
      const lanSignal: Parameters<typeof lanRespond>[0]["lanSignal"] = {
        seal: (_c, _id, a) => {
          const r = call({ kind: "seal", signal: a.kind, sessionId: a.sessionId, sdp: a.sdp, ...(a.kind === "answer" ? { deviceId: device } : {}) });
          return r.envelopes === undefined ? { refused: r.refused ?? "no_seed" } : { envelope: pack(r.envelopes.map((e) => e.envelope)) };
        },
        open: (_c, _id, packed) => {
          const r = call({ kind: "open", envelopes: unpack(packed) });
          if (r.deviceId === undefined || r.kind === undefined || r.sessionId === undefined || r.sdp === undefined) return { refused: r.refused ?? "malformed" };
          device = r.deviceId;
          return { kind: r.kind, sessionId: r.sessionId, sdp: r.sdp };
        },
      };
      const base = { lanSignal, ctx, conversationId: "", peer: x.peer, signaller: x.signaller };
      const rest = x.role === "initiate" ? await lanInitiate({ ...base, sessionId: randomId() }) : await lanRespond(base);
      if (device === undefined) { rest.close(); return null; }
      open(device, rest);
      host?.connected();
      return { rest, startSession: () => Promise.resolve(null) };
    },
  };

  return {
    link: createNearbyLinkService({ localLink, newPeer: o.newPeer, ...(o.renderQr === undefined ? {} : { renderQr: o.renderQr }) }),
    attach: (next) => { host = next; },
    linked: () => links.size > 0,
    async fetch(poolId, piece) {
      for (const link of [...links.values()]) {
        const got = await link.ask(poolId, piece);
        if (got) return got;
      }
      return null;
    },
    close() {
      for (const link of [...links.values()]) link.channel.close();
      links.clear();
    },
  };
}
