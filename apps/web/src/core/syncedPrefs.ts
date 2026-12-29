// What follows the person to their other devices (ADR-0429): unsent drafts, mute, archive, pins, stars, folders and the
// look. This device keeps working from its own sealed store. A change made here is also written to Core, which carries it
// to the account's other devices; what arrives from them is written into the same store and the screen reads it again.
import {
  asMessageId,
  asOperationId,
  type ConversationId,
  type CoreClient,
  type ProfileExecutionContext,
  type SyncedChange,
  type SyncedEntry,
  type SyncedKey,
} from "@om/platform-api";
import { MAX_FOLDERS, MUTE_ALWAYS, addFolder, readStarKey, removeFolder, renameFolder, setInFolder, starKey, type ChatFolder } from "@om/ui";
import type { DraftSync } from "./Shell";
import { APPEARANCES, WALLPAPERS, type DisplayPrefs } from "./displayPrefs";

/** How long a draft waits after the last keystroke before it is written down for the other devices. */
export const DRAFT_AFTER_MS = 2000;
/** Changes Core takes at once. */
const BATCH = 256;

export interface VersionStore {
  load(): Promise<ReadonlyMap<string, string>>;
  save(versions: ReadonlyMap<string, string>): void;
}

export interface SyncedDeps {
  readonly base: DraftSync;
  readonly versions: VersionStore;
  readonly client: Pick<CoreClient, "dispatch" | "query" | "subscribe">;
  readonly ctx: ProfileExecutionContext;
  readonly display: { get(): DisplayPrefs; set(next: DisplayPrefs): void };
  /** Drafts that never leave this device (notes to self). */
  readonly localDrafts?: ReadonlySet<string>;
}

export interface SyncedPrefs {
  /** The store the screen uses: it saves here and tells the other devices. */
  readonly sync: DraftSync;
  /** Starts listening; returns the stop. */
  start(): () => void;
  /** Takes what the other devices changed. */
  pull(): Promise<void>;
  /** Writes down the drafts still waiting. */
  flushDrafts(): void;
  /** The person changed the look here. */
  lookChanged(before: DisplayPrefs, next: DisplayPrefs): void;
  /** Whether the words now in this chat's box came from another device (showing them is not typing). */
  fromElsewhere(conversationId: string): boolean;
}

const nameOf = (key: SyncedKey): string => {
  switch (key.kind) {
    case "folder": return `folder\n${key.folderId}`;
    case "folderChat": return `folderChat\n${key.folderId}\n${key.conversationId}`;
    case "look": return `look\n${key.name}`;
    case "star": return `star\n${key.conversationId}\n${key.messageId}`;
    case "topic": return `topic\n${key.conversationId}\n${key.topicId}`;
    case "forwarding": return `forwarding\n${key.name}`;
    default: return `${key.kind}\n${key.conversationId}`;
  }
};

/** A folder is there before chats are put in it. */
const ORDER: Record<SyncedKey["kind"], number> = { folder: 0, folderChat: 1, mute: 2, archive: 2, pin: 2, star: 2, topic: 2, draft: 2, look: 2, forwarding: 2 };

export function createSyncedPrefs({ base, versions, client, ctx, display, localDrafts }: SyncedDeps): SyncedPrefs {
  const listeners = new Set<(drafts: ReadonlyMap<ConversationId, string>) => void>();
  /** Chats whose draft was typed here and is not yet written down. */
  const waiting = new Map<ConversationId, string>();
  const elsewhere = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let taken = new Map<string, string>();
  let folders: readonly ChatFolder[] = [];
  const ready: Promise<void> = (async () => {
    taken = new Map(await versions.load());
    folders = (await base.loadFolders?.()) ?? [];
  })().catch(() => undefined);

  const newOperation = () => asOperationId(`sync-${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")}`);
  // In order: a clear must not pass the write before it.
  let sending: Promise<unknown> = Promise.resolve();
  const record = (changes: readonly SyncedChange[]): void => {
    for (let at = 0; at < changes.length; at += BATCH) {
      const part = changes.slice(at, at + BATCH);
      sending = sending.then(() => client.dispatch({ kind: "SetSynced", ctx, operationId: newOperation(), changes: part })).catch(() => undefined);
    }
  };

  const flushDrafts = (): void => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    if (waiting.size === 0) return;
    const changes = [...waiting].map(([conversationId, text]): SyncedChange => {
      const key: SyncedKey = { kind: "draft", conversationId };
      const from = taken.get(nameOf(key));
      return { key, value: text === "" ? null : text, ...(from === undefined ? {} : { base: from }) };
    });
    waiting.clear();
    record(changes);
  };

  const flag = (kind: "pin" | "mute", conversationId: ConversationId, value: string | null): void => { record([{ key: { kind, conversationId }, value }]); };

  const foldersChanged = (next: readonly ChatFolder[]): void => {
    const changes: SyncedChange[] = [];
    const before = new Map(folders.map((f) => [f.id, f]));
    for (const f of next) {
      const was = before.get(f.id);
      before.delete(f.id);
      if (was?.name !== f.name) changes.push({ key: { kind: "folder", folderId: f.id }, value: f.name });
      const had = new Set(was?.chats ?? []);
      for (const conversationId of f.chats) if (!had.delete(conversationId)) changes.push({ key: { kind: "folderChat", folderId: f.id, conversationId }, value: "1" });
      for (const conversationId of had) changes.push({ key: { kind: "folderChat", folderId: f.id, conversationId }, value: null });
    }
    for (const gone of before.values()) {
      changes.push({ key: { kind: "folder", folderId: gone.id }, value: null });
      for (const conversationId of gone.chats) changes.push({ key: { kind: "folderChat", folderId: gone.id, conversationId }, value: null });
    }
    folders = next;
    record(changes);
  };

  /** Writes one entry into this device's store. `false`: not yet possible, ask again next time. */
  const apply = async (entry: SyncedEntry, drafts: Map<ConversationId, string>): Promise<boolean> => {
    const { key, value } = entry;
    switch (key.kind) {
      case "mute": {
        const until = value === null ? null : Number(value);
        base.saveMuted?.(key.conversationId, until !== null && Number.isSafeInteger(until) && until > Date.now() && until <= MUTE_ALWAYS ? until : null);
        return true;
      }
      case "archive": {
        // -1: archived with no message yet. A mark already here says the same.
        if (value === "-1" && (await base.loadArchived?.())?.has(key.conversationId) === true) return true;
        base.saveArchived?.(key.conversationId, value === null ? null : Number(value));
        return true;
      }
      case "pin": base.savePinned?.(key.conversationId, value !== null); return true;
      case "star": {
        base.saveStarred?.(starKey(key.conversationId, asMessageId(key.messageId)), value !== null);
        return true;
      }
      case "topic": {
        base.saveTopicAttention?.(key.conversationId, key.topicId, value === "follow" || value === "mute" ? value : null);
        return true;
      }
      case "folder": {
        const has = folders.some((f) => f.id === key.folderId);
        const next = value === null ? removeFolder(folders, key.folderId)
          : has ? renameFolder(folders, key.folderId, value)
          : folders.length < MAX_FOLDERS ? addFolder(folders, key.folderId, value) : folders;
        if (next !== folders) { folders = next; base.saveFolders?.(next); }
        return true;
      }
      case "folderChat": {
        if (!folders.some((f) => f.id === key.folderId)) return value === null;
        folders = setInFolder(folders, key.folderId, key.conversationId, value !== null);
        base.saveFolders?.(folders);
        return true;
      }
      case "draft": {
        // Words being typed here are written down first; Core then keeps both.
        if (waiting.has(key.conversationId)) return false;
        base.save(key.conversationId, value ?? "");
        elsewhere.add(key.conversationId);
        drafts.set(key.conversationId, value ?? "");
        return true;
      }
      // Core holds it; the forward list and Settings read it there (ADR-0441).
      case "forwarding": return true;
      case "look": {
        const now = display.get();
        if (value === null) return true;
        if (key.name === "appearance" && (APPEARANCES as readonly string[]).includes(value)) display.set({ ...now, appearance: value as DisplayPrefs["appearance"] });
        if (key.name === "wallpaper" && (WALLPAPERS as readonly string[]).includes(value)) display.set({ ...now, wallpaper: value as DisplayPrefs["wallpaper"] });
        return true;
      }
    }
  };

  const take = async (): Promise<void> => {
    await ready;
    const view = await client.query({ kind: "GetSynced", ctx });
    const fresh = view.entries.filter((e) => taken.get(nameOf(e.key)) !== e.version).sort((a, b) => ORDER[a.key.kind] - ORDER[b.key.kind]);
    if (fresh.length === 0) return;
    const drafts = new Map<ConversationId, string>();
    for (const e of fresh) {
      if (await apply(e, drafts)) taken.set(nameOf(e.key), e.version);
    }
    versions.save(new Map(taken));
    for (const listener of listeners) listener(drafts);
  };
  let pulling: Promise<void> = Promise.resolve();
  const pull = (): Promise<void> => {
    pulling = pulling.then(take).catch(() => undefined);
    return pulling;
  };

  const sync: DraftSync = {
    ...base,
    save(conversationId, text) {
      base.save(conversationId, text);
      if (localDrafts?.has(conversationId) === true) return;
      elsewhere.delete(conversationId);
      waiting.set(conversationId, text);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(flushDrafts, DRAFT_AFTER_MS);
      if (text === "") flushDrafts(); // sent or cleared: say so now
    },
    ...(base.saveMuted === undefined ? {} : { saveMuted: (c: ConversationId, until: number | null) => { base.saveMuted?.(c, until); flag("mute", c, until === null ? null : String(until)); } }),
    ...(base.savePinned === undefined ? {} : { savePinned: (c: ConversationId, on: boolean) => { base.savePinned?.(c, on); flag("pin", c, on ? "1" : null); } }),
    ...(base.saveArchived === undefined ? {} : {
      saveArchived: (conversationId: ConversationId, mark: number | null, byItself?: boolean) => {
        base.saveArchived?.(conversationId, mark, byItself);
        // What the list does on its own (a new message) happens on each device by itself.
        if (byItself !== true) record([{ key: { kind: "archive", conversationId }, value: mark === null ? null : "1" }]);
      },
    }),
    ...(base.saveStarred === undefined ? {} : {
      saveStarred: (stored: string, on: boolean) => {
        base.saveStarred?.(stored, on);
        const star = readStarKey(stored);
        if (star !== null) record([{ key: { kind: "star", conversationId: star.chat, messageId: star.message }, value: on ? "1" : null }]);
      },
    }),
    ...(base.saveTopicAttention === undefined ? {} : {
      saveTopicAttention: (conversationId: ConversationId, topicId: string, value: "follow" | "mute" | null) => {
        base.saveTopicAttention?.(conversationId, topicId, value);
        record([{ key: { kind: "topic", conversationId, topicId }, value }]);
      },
    }),
    ...(base.saveFolders === undefined ? {} : { saveFolders: (next: readonly ChatFolder[]) => { base.saveFolders?.(next); foldersChanged(next); } }),
    onRemote(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };

  return {
    sync,
    pull,
    flushDrafts,
    lookChanged(before, next) {
      const changes: SyncedChange[] = [];
      for (const name of ["appearance", "wallpaper"] as const) if (before[name] !== next[name]) changes.push({ key: { kind: "look", name }, value: next[name] });
      record(changes);
    },
    fromElsewhere: (conversationId) => elsewhere.has(conversationId),
    start() {
      const leave = (): void => { if (document.visibilityState === "hidden") flushDrafts(); };
      document.addEventListener("visibilitychange", leave);
      globalThis.addEventListener("pagehide", flushDrafts);
      let stop: (() => void) | undefined;
      try { stop = client.subscribe({ kind: "GetSynced", ctx }, () => { void pull(); }); } catch { stop = undefined; }
      void pull();
      return () => {
        stop?.();
        document.removeEventListener("visibilitychange", leave);
        globalThis.removeEventListener("pagehide", flushDrafts);
        flushDrafts();
      };
    },
  };
}
