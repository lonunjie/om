// SPDX-License-Identifier: MPL-2.0
// Files over an open same-Wi-Fi channel (ADR-0158 section 8, ADR-0194, ADR-0339). The same-Wi-Fi host (ADR-0343) opens one
// `om-lan-v1` channel per contact (local-link, ADR-0334/0336); this turns what that channel hands on (`LocalLink.rest`) into the
// `DirectTransport` the existing direct-transfer driver speaks, plus the local ciphertext cache the receiver commits to before it
// sends its receipt. Core still decides everything: who may fetch (the read capability carried in the sealed message), both
// digests, the receipt MAC, resume offsets and every state the person sees. This file only routes frames.
//
// One channel carries both directions, because either person may have offered a file. Frames are routed by kind: `fetch_blob`,
// `ack` and `receipt` answer this device's offers (the serving side); `object_begin`, `object_chunk` and `object_end` answer this
// device's fetch; an `error` goes to the fetch only when it names that fetch's request or transfer id, otherwise to the serving
// side, where Core ignores ids it does not know. One fetch runs on a channel at a time; a second waits for the first to finish.
// Closing either side ends that side only: the channel itself, which also carries messages and the key fetch, stays open.
// Nothing moves while the contact's same-Wi-Fi choice is off.
import type { ProfileExecutionContext, ProfileId } from "@om/platform-api";
import type { DirectCiphertextCache, DirectChannel, DirectTransport } from "../../../../../packages/om-core-wasm/src/direct-driver";
import { lanDirectChannel } from "../../../../../packages/om-core-wasm/src/lan-direct-channel";
import type { DirectFrame } from "../../../../../packages/om-core-wasm/src/types";
import type { WasmCore } from "../../../../../packages/om-core-wasm/src/wasm";
import type { LocalLinkBytes } from "./local-link";

export interface LanDirectLinkOptions {
  /** The Core module, for the frozen `LanFrameV1` codec. */
  readonly core: Pick<WasmCore, "call">;
  /** The contact's same-Wi-Fi choice, read afresh on every connect and every frame toward this device's offers. */
  readonly enabled: () => boolean;
  /** Whether this conversation holds the message (so a fetch uses that contact's channel and no other). */
  readonly holds: (messageId: string) => Promise<boolean>;
  /** A typing frame (ADR-0288) arrived on the channel. */
  readonly onTyping?: (start: boolean) => void;
}

export interface LanDirectTransport extends DirectTransport {
  /** The channel to this contact is open (`LocalLink.rest`). Its frames now belong to the transport. */
  attach(ctx: ProfileExecutionContext, conversationId: string, rest: LocalLinkBytes, o: LanDirectLinkOptions): void;
  /** Open channels for this profile (for tests and diagnostics). */
  linked(profileId: ProfileId): readonly string[];
}

type Role = "serving" | "fetching";

class Side implements DirectChannel {
  private frameH: ((f: DirectFrame) => void) | undefined;
  private closeH: (() => void)[] = [];
  private drainH: (() => void) | undefined;
  /** Request and transfer ids of this fetch, so an `error` naming one of them reaches it. */
  readonly ids = new Set<string>();
  done = false;
  constructor(readonly role: Role, private readonly link: Link) {}
  send(f: DirectFrame): Promise<void> {
    if (this.done) return Promise.reject(new Error("closed"));
    if (f.kind === "fetch_blob") this.ids.add(f.requestId);
    return this.link.base.send(f);
  }
  get buffered(): number { return this.link.base.buffered; }
  onFrame(h: (f: DirectFrame) => void): void { this.frameH = h; }
  onClose(h: () => void): void { if (this.done) queueMicrotask(h); else this.closeH.push(h); }
  onDrain(h: () => void): void { this.drainH = h; }
  /** Ends this side only; the channel stays open for messages, the key fetch and the other side. */
  close(): void {
    if (this.done) return;
    this.done = true;
    this.link.ended(this);
    const hs = this.closeH.splice(0);
    queueMicrotask(() => { for (const h of hs) h(); });
  }
  deliver(f: DirectFrame): void {
    if (this.done) return;
    if (f.kind === "begin") this.ids.add(f.transferId);
    this.frameH?.(f);
  }
  drained(): void { if (!this.done) this.drainH?.(); }
}

class Link {
  serving: Side | null = null;
  fetching: Side | null = null;
  readonly waiting: ((s: Side | null) => void)[] = [];
  closed = false;
  readonly base: DirectChannel;
  constructor(rest: LocalLinkBytes, readonly o: LanDirectLinkOptions, private readonly listener: () => ((c: DirectChannel) => void) | undefined) {
    this.base = lanDirectChannel(o.core, rest, o.onTyping === undefined ? {} : { onTyping: o.onTyping });
    this.base.onFrame((f) => { this.route(f); });
    this.base.onDrain(() => { this.serving?.drained(); this.fetching?.drained(); });
    this.base.onClose(() => { this.shut(); });
  }
  private on(): boolean { try { return this.o.enabled(); } catch { return false; } }
  private route(f: DirectFrame): void {
    if (this.closed) return;
    const fetch = this.fetching;
    switch (f.kind) {
      case "begin": case "chunk": case "end":
        fetch?.deliver(f);
        return;
      case "error":
        if (fetch !== null && fetch.ids.has(f.id)) { fetch.deliver(f); return; }
        this.serve(f);
        return;
      default: // fetch_blob, ack, receipt: answers to this device's offers
        this.serve(f);
    }
  }
  private serve(f: DirectFrame): void {
    if (!this.on()) return;
    if (this.serving === null) {
      if (f.kind !== "fetch_blob") return; // nothing of ours is being served on this channel: an ack or receipt for nothing
      const onChannel = this.listener();
      if (onChannel === undefined) return; // the profile is not serving offers now
      this.serving = new Side("serving", this);
      onChannel(this.serving);
    }
    this.serving.deliver(f);
  }
  /** A fetch side, now or once the one in progress ends; `null` when the channel closes or the choice is off. */
  fetchSide(): Promise<Side | null> {
    if (this.closed || !this.on()) return Promise.resolve(null);
    if (this.fetching === null) return Promise.resolve(this.fetching = new Side("fetching", this));
    return new Promise((resolve) => { this.waiting.push(resolve); });
  }
  ended(s: Side): void {
    if (s === this.serving) this.serving = null;
    if (s !== this.fetching) return;
    this.fetching = null;
    const next = this.waiting.shift();
    if (next === undefined) return;
    if (this.closed || !this.on()) { next(null); return; }
    next(this.fetching = new Side("fetching", this));
  }
  private shut(): void {
    if (this.closed) return;
    this.closed = true;
    this.serving?.close();
    this.fetching?.close();
    for (const w of this.waiting.splice(0)) w(null);
  }
}

export function createLanDirectTransport(): LanDirectTransport {
  const links = new Map<ProfileId, Map<string, Link>>();
  const listeners = new Map<ProfileId, (c: DirectChannel) => void>();
  return {
    attach(ctx, conversationId, rest, o) {
      const p = ctx.profileId;
      const mine = links.get(p) ?? new Map<string, Link>();
      links.set(p, mine);
      const link = new Link(rest, o, () => listeners.get(p));
      mine.set(conversationId, link);
      rest.onClose(() => { if (mine.get(conversationId) === link) mine.delete(conversationId); });
    },
    linked: (p) => [...(links.get(p)?.entries() ?? [])].filter(([, l]) => !l.closed).map(([id]) => id),
    async connect(ctx, target) {
      for (const link of [...(links.get(ctx.profileId)?.values() ?? [])]) {
        if (link.closed) continue;
        const holds = await link.o.holds(target.messageId).catch(() => false);
        if (holds) return link.fetchSide();
      }
      return null;
    },
    listen(ctx, onChannel) {
      listeners.set(ctx.profileId, onChannel);
      return () => { if (listeners.get(ctx.profileId) === onChannel) listeners.delete(ctx.profileId); };
    },
  };
}

const STORE = "ciphertext";

/** The receiver's local cache of verified ciphertext (ADR-0194 section 2 (c)): `put` resolves only after a strict-durability
 *  IndexedDB transaction completes, so the receipt is never released for bytes that are not on disk. The bytes are the sealed
 *  blob exactly as the message committed to; nothing opened is written. */
export function createIndexedDbCiphertextCache(factory: IDBFactory, name = "om-direct-ciphertext"): DirectCiphertextCache {
  let db: Promise<IDBDatabase> | undefined;
  const open = (): Promise<IDBDatabase> => db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = factory.open(name, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => { resolve(r.result); };
    r.onerror = () => { db = undefined; reject(r.error ?? new Error("cache unavailable")); };
  });
  return {
    async put(profileId, messageId, index, ciphertext) {
      const d = await open();
      await new Promise<void>((resolve, reject) => {
        const tx = d.transaction(STORE, "readwrite", { durability: "strict" });
        tx.objectStore(STORE).put(ciphertext.slice(), `${profileId}/${messageId}/${String(index)}`);
        tx.oncomplete = () => { resolve(); };
        tx.onerror = () => { reject(tx.error ?? new Error("not written")); };
        tx.onabort = () => { reject(tx.error ?? new Error("not written")); };
      });
    },
    async get(profileId, messageId, index) {
      const d = await open();
      return new Promise<Uint8Array | null>((resolve) => {
        const r = d.transaction(STORE, "readonly").objectStore(STORE).get(`${profileId}/${messageId}/${String(index)}`);
        r.onsuccess = () => { resolve(r.result instanceof Uint8Array ? r.result : null); };
        r.onerror = () => { resolve(null); };
      });
    },
  };
}
