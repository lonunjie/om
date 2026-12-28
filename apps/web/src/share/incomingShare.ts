// What another app shared to OM (ADR-0364), held in memory until the person picks a chat or cancels. It only ever fills the
// composer: nothing is sent or uploaded by sharing.
import { useSyncExternalStore } from "react";
import type { PickedFile } from "@om/platform-api";
import { hostBridge, takeHostShare, type HostBridge } from "@om/web-platform";
import { SHARE_KEEP_MS, idbShareSlot, type ShareSlot } from "../sw/shareInbox";

export interface IncomingShare {
  readonly text: string;
  readonly files: readonly PickedFile[];
  readonly skipped: number;
}

/** Title, text and link as one message draft, without repeating what one of them already says. */
export function shareText(parts: { readonly title?: string; readonly text?: string; readonly url?: string }): string {
  const out: string[] = [];
  for (const part of [parts.title, parts.text, parts.url]) {
    const p = (part ?? "").trim();
    if (p !== "" && !out.some((o) => o.includes(p))) out.push(p);
  }
  return out.join("\n");
}

export interface ShareInbox {
  /** The share waiting now, taken from wherever it arrived; `null` when there is none. */
  take(): Promise<IncomingShare | null>;
  /** Called when the host says a share arrived while the page was open. */
  subscribe(listener: () => void): () => void;
}

export function webShareInbox(slot: ShareSlot = idbShareSlot, now: () => number = Date.now): ShareInbox {
  return {
    take: async () => {
      const r = await slot.take();
      if (r === undefined || now() - r.at > SHARE_KEEP_MS) return null;
      const files = r.files.map((f): PickedFile => ({ name: f.name, size: f.size, mimeType: f.type, bytes: async () => new Uint8Array(await f.arrayBuffer()), slice: async (start, end) => new Uint8Array(await f.slice(start, end).arrayBuffer()) }));
      return { text: shareText(r), files, skipped: r.skipped };
    },
    subscribe: () => () => undefined,
  };
}

export function hostShareInbox(bridge: HostBridge): ShareInbox {
  return {
    take: async () => {
      const r = await takeHostShare(bridge);
      return r === null ? null : { text: shareText(r), files: r.files, skipped: r.skipped };
    },
    subscribe: (listener) => bridge.on("share", listener),
  };
}

export interface ShareStore {
  readonly current: () => IncomingShare | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly clear: () => void;
}

export function createShareStore(inbox: ShareInbox | undefined): ShareStore {
  let held: IncomingShare | null = null;
  const listeners = new Set<() => void>();
  const set = (next: IncomingShare | null): void => { held = next; for (const l of listeners) l(); };
  const look = (): void => {
    void inbox?.take().then((s) => { if (s !== null && (s.text !== "" || s.files.length > 0 || s.skipped > 0)) set(s); }, () => undefined);
  };
  let watching = false;
  return {
    current: () => held,
    subscribe: (listener) => {
      listeners.add(listener);
      if (!watching) { watching = true; inbox?.subscribe(look); look(); }
      return () => { listeners.delete(listener); };
    },
    clear: () => { set(null); },
  };
}

let page: ShareStore | undefined;
function pageShareStore(): ShareStore {
  if (page === undefined) {
    const bridge = hostBridge();
    page = createShareStore(bridge !== undefined ? hostShareInbox(bridge) : typeof indexedDB === "undefined" ? undefined : webShareInbox());
  }
  return page;
}

export function useIncomingShare(store: ShareStore = pageShareStore()): { readonly share: IncomingShare | null; readonly clear: () => void } {
  return { share: useSyncExternalStore(store.subscribe, store.current, () => null), clear: store.clear };
}
