// Unsent drafts, kept on this device so locking OM, reloading or closing the tab does not lose what someone was writing
// (DRAFTS_SCHEDULED_AND_CONTINUITY 1-2). A draft is private writing, so it is never stored as plain text: each one is sealed
// by the identity's vault, in the same encrypted store as the chats, under a key Core ignores (it reads only "core/").
// Locked vault = nothing can be read or written, so drafts stay in memory until the next unlock; nothing reaches the network.
import type { ConversationId, EncryptedKv, ProfileId } from "@om/platform-api";
import { attentionPrefix } from "./topicAttention";
import { ARCHIVED_EMPTY, EMPTY_CALL_LOG, readCallLog, type CallLog, MAX_SCHEDULED, MAX_STAGED, MAX_SCHEDULED_CHARS, MAX_SCHEDULED_ID_CHARS, MUTE_ALWAYS, type ArchivedMarks, type ChatFolder, readEmojiHistory, type EmojiHistory, folderName, readNotes, type Note, MAX_FOLDER_CHATS, MAX_FOLDERS, type MutedUntil, type ScheduledFile, type ScheduledItem } from "@om/ui";
import { EMPTY_AGENT_RECORD, readAgentRecord, type AgentRecord } from "./agent/record";

const PREFIX = "ui/draft/";
/** When this device last showed each chat, so the list can count what arrived since. It is presentation only: never sent anywhere, never a read receipt. */
const SEEN_PREFIX = "ui/seen/";
/** The device-local scheduled-send queue (ADR-0224): compose intent only (words, chat, time), sealed with the rest of this identity's private state. */
const SCHEDULED_KEY = "ui/scheduled";
/** The bytes of the files waiting with a queued message (ADR-0423), one sealed value per file: `<prefix><item id>/<n>`. */
const SCHEDULED_FILE_PREFIX = "ui/scheduled-file/";
const scheduledFileKey = (itemId: string, n: number): string => `${SCHEDULED_FILE_PREFIX}${itemId}/${String(n)}`;
const FILE_KINDS: ReadonlySet<unknown> = new Set(["file", "voice", "video_note"]);
/** Chats muted on this device (ADR-0311): one sealed JSON object of chat id to end time (ms; `MUTE_ALWAYS` for until turned back on). */
const MUTED_KEY = "ui/muted";
const MAX_MUTED = 2048;
/** Chats archived on this device (ADR-0316): one sealed JSON object of chat id to the time of its latest message when archived. */
const ARCHIVED_KEY = "ui/archived";
const MAX_ARCHIVED = 4096;
/** Chats pinned, and chats marked unread, on this device (ADR-0384): each one sealed JSON array of chat ids. */
const PINNED_KEY = "ui/pinned";
const UNREAD_KEY = "ui/unread";
const MAX_FLAGGED = 4096;
/** Starred messages on this device (ADR-0385): one sealed JSON array of "chat id\nmessage id"; never the text. */
const STARRED_KEY = "ui/starred";
/** Group topics followed or muted (ADR-0434): one sealed JSON array of "chat id\ntopic id\nfollow|mute". */
const TOPICS_KEY = "ui/topics";
/** Notes to self on this device (ADR-0397): one sealed JSON array of { id, at, text }. */
const NOTES_KEY = "ui/notes";
/** This device's call history (ADR-0432): one sealed JSON object. */
const CALLS_KEY = "ui/calls";
/** Folders of chats on this device (ADR-0386): one sealed JSON array of { id, name, chats }. */
const FOLDERS_KEY = "ui/folders";
/** What was last taken from the other devices (ADR-0429): one sealed JSON object of item name to version. */
const SYNCED_KEY = "ui/synced";
const MAX_SYNCED = 8192;
/** This device's agent connection (ADR-0421): the connect code and the activity log, one sealed value. */
const AGENT_KEY = "ui/agent";
/** Which emoji this person reacts with (ADR-UIUX-0025): one sealed JSON array of { k, s, at }. */
const EMOJI_KEY = "ui/emoji";
const SAVE_AFTER_MS = 600;
/** A draft this long is a pasted document, not a message; keeping it would only slow every save. */
const MAX_DRAFT_CHARS = 20_000;

export type Drafts = ReadonlyMap<ConversationId, string>;
export type SeenTimes = ReadonlyMap<ConversationId, number>;

export interface DraftStore {
  /** What was written and not sent for this identity; waits for the vault, so call it after unlock. */
  load(profileId: ProfileId): Promise<Drafts>;
  /** Records the text of one conversation's draft (empty = no draft) and saves it shortly after typing stops. */
  set(profileId: ProfileId, conversationId: ConversationId, text: string): void;
  /** Writes everything pending now. Call before locking: a locked vault cannot seal. */
  flush(): Promise<void>;
  /** Whether a draft or the scheduled queue changed and is not yet sealed on disk (a reload now would lose it). */
  hasPending(): boolean;
  /** Drops the identity's drafts from memory (after locking). They stay sealed on disk. */
  forget(profileId: ProfileId): void;
  /** When each chat was last shown on this device (message time, ms); waits for the vault. */
  loadSeen(profileId: ProfileId): Promise<SeenTimes>;
  /** Records that a chat was shown up to this message time. Only moves forward. */
  setSeen(profileId: ProfileId, conversationId: ConversationId, at: number): void;
  /** The messages waiting to be sent at a time this identity chose; waits for the vault. Device-local: never synced to another device. */
  loadScheduled(profileId: ProfileId): Promise<readonly ScheduledItem[]>;
  setScheduled(profileId: ProfileId, items: readonly ScheduledItem[]): void;
  /** Keeps the files of an item about to be queued; `false` if they could not all be sealed and written. */
  saveScheduledFiles(profileId: ProfileId, itemId: string, files: readonly Uint8Array[]): Promise<boolean>;
  /** A queued item's files, in order; `null` when they are not all there. They go when the item leaves the queue. */
  loadScheduledFiles(profileId: ProfileId, itemId: string, count: number): Promise<readonly Uint8Array[] | null>;
  /** Chats muted on this device and until when; ended mutes are left out. Waits for the vault. Never backed up; follows the person through Core (ADR-0429, `syncedPrefs.ts`). */
  loadMuted(profileId: ProfileId): Promise<MutedUntil>;
  /** Mutes a chat until `until` (ms, or `MUTE_ALWAYS`), or unmutes it (`null`). Written at once. */
  setMuted(profileId: ProfileId, conversationId: ConversationId, until: number | null): void;
  /** Chats archived on this device and their marks. Waits for the vault. Never backed up; follows the person (ADR-0429). */
  loadArchived(profileId: ProfileId): Promise<ArchivedMarks>;
  /** Archives a chat with `mark` (see `archiveMark`), or brings it back (`null`). Written at once. */
  setArchived(profileId: ProfileId, conversationId: ConversationId, mark: number | null): void;
  /** Chats pinned on this device. Waits for the vault. Never backed up; follows the person (ADR-0429). */
  loadPinned(profileId: ProfileId): Promise<ReadonlySet<ConversationId>>;
  setPinned(profileId: ProfileId, conversationId: ConversationId, pinned: boolean): void;
  /** Chats the person marked unread on this device. Presentation only: never sent, never a read receipt. */
  loadUnread(profileId: ProfileId): Promise<ReadonlySet<ConversationId>>;
  setUnread(profileId: ProfileId, conversationId: ConversationId, unread: boolean): void;
  /** Starred messages as `starKey` strings (ADR-0385). No message text, never backed up; follows the person (ADR-0429). */
  loadStarred(profileId: ProfileId): Promise<ReadonlySet<string>>;
  setStarred(profileId: ProfileId, key: string, starred: boolean): void;
  /** Group topics followed or muted (ADR-0434); follows the person (ADR-0429). */
  loadTopics(profileId: ProfileId): Promise<ReadonlySet<string>>;
  setTopic(profileId: ProfileId, conversationId: ConversationId, topicId: string, value: "follow" | "mute" | null): void;
  /** Notes to self, oldest first; waits for the vault. Device-local: never synced or backed up. */
  loadNotes(profileId: ProfileId): Promise<readonly Note[]>;
  /** This device's agent connection record; waits for the vault. Device-local: never synced or backed up. */
  loadAgent(profileId: ProfileId): Promise<AgentRecord>;
  setAgent(profileId: ProfileId, record: AgentRecord): void;
  setNotes(profileId: ProfileId, notes: readonly Note[]): void;
  /** This device's call history, newest first (ADR-0432); waits for the vault. Device-local: never synced or backed up. */
  loadCallLog(profileId: ProfileId): Promise<CallLog>;
  setCallLog(profileId: ProfileId, log: CallLog): void;
  /** Folders of chats (ADR-0386). Never backed up; follows the person (ADR-0429). */
  loadFolders(profileId: ProfileId): Promise<readonly ChatFolder[]>;
  setFolders(profileId: ProfileId, folders: readonly ChatFolder[]): void;
  /** The emoji this person reacts with (ADR-UIUX-0025); waits for the vault. Device-local: never synced or backed up. */
  loadEmoji(profileId: ProfileId): Promise<EmojiHistory>;
  setEmoji(profileId: ProfileId, history: EmojiHistory): void;
  /** The versions of what follows the person that this store already took (ADR-0429); waits for the vault. */
  loadSynced(profileId: ProfileId): Promise<ReadonlyMap<string, string>>;
  setSynced(profileId: ProfileId, versions: ReadonlyMap<string, string>): void;
}

/** Stored versions, checked on the way in: anything malformed is dropped. */
export function readVersions(raw: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [name, version] of Object.entries(raw as Record<string, unknown>)) {
    if (out.size >= MAX_SYNCED) break;
    if (name !== "" && name.length <= 640 && typeof version === "string" && version.length <= 2048) out.set(name, version);
  }
  return out;
}

/** A stored list of chat ids, checked on the way in: anything malformed is dropped. */
export function readFlagged(raw: unknown): Set<ConversationId> {
  const out = new Set<ConversationId>();
  if (!Array.isArray(raw)) return out;
  for (const id of raw as readonly unknown[]) {
    if (out.size >= MAX_FLAGGED) break;
    if (typeof id === "string" && id !== "" && id.length <= 256) out.add(id as ConversationId);
  }
  return out;
}

/** Stored folders, checked on the way in: anything malformed is dropped. */
export function readFolders(raw: unknown): readonly ChatFolder[] {
  const out: ChatFolder[] = [];
  if (!Array.isArray(raw)) return out;
  const ids = new Set<string>();
  for (const x of raw as readonly unknown[]) {
    if (out.length >= MAX_FOLDERS) break;
    if (typeof x !== "object" || x === null) continue;
    const { id, name, chats } = x as Record<string, unknown>;
    if (typeof id !== "string" || id === "" || id.length > 64 || ids.has(id) || typeof name !== "string" || folderName(name) === "") continue;
    ids.add(id);
    out.push({ id, name: folderName(name), chats: [...readFlagged(chats)].slice(0, MAX_FOLDER_CHATS) });
  }
  return out;
}

/** A stored archive list, checked on the way in: anything malformed is dropped. */
export function readArchived(raw: unknown): Map<ConversationId, number> {
  const out = new Map<ConversationId, number>();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [id, mark] of Object.entries(raw as Record<string, unknown>)) {
    if (out.size >= MAX_ARCHIVED) break;
    if (id === "" || id.length > 256 || typeof mark !== "number" || !Number.isSafeInteger(mark) || mark < ARCHIVED_EMPTY) continue;
    out.set(id as ConversationId, mark);
  }
  return out;
}

/** A stored mute list, checked on the way in: anything malformed or ended is dropped. */
export function readMuted(raw: unknown, now: number): Map<ConversationId, number> {
  const out = new Map<ConversationId, number>();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [id, until] of Object.entries(raw as Record<string, unknown>)) {
    if (out.size >= MAX_MUTED) break;
    if (id === "" || id.length > 256 || typeof until !== "number" || !Number.isSafeInteger(until) || until > MUTE_ALWAYS || until <= now) continue;
    out.set(id as ConversationId, until);
  }
  return out;
}

/** The people a queued message names. One bad range drops them all: the words still go, naming nobody. */
function readMentionRanges(raw: unknown, text: string): readonly { readonly start: number; readonly end: number; readonly account: string }[] {
  if (!Array.isArray(raw) || raw.length > 64) return [];
  const length = Array.from(text).length;
  const out: { start: number; end: number; account: string }[] = [];
  let at = 0;
  for (const m of raw as readonly unknown[]) {
    if (typeof m !== "object" || m === null) return [];
    const { start, end, account } = m as Record<string, unknown>;
    if (typeof start !== "number" || typeof end !== "number" || !Number.isInteger(start) || !Number.isInteger(end) || start < at || end <= start || end > length || typeof account !== "string" || !/^[0-9A-Za-z_-]{1,128}$/.test(account)) return [];
    at = end;
    out.push({ start, end, account });
  }
  return out;
}

/** The files a queued message holds. One bad entry drops the lot: the item is then only its words. */
function readHeldFiles(raw: unknown): readonly ScheduledFile[] {
  if (!Array.isArray(raw) || raw.length > MAX_STAGED) return [];
  const out: ScheduledFile[] = [];
  for (const f of raw as readonly unknown[]) {
    if (typeof f !== "object" || f === null) return [];
    const { kind, name, mediaType, size, durationMs } = f as Record<string, unknown>;
    if (!FILE_KINDS.has(kind) || typeof name !== "string" || name.length > 1024 || typeof mediaType !== "string" || mediaType.length > 128 || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return [];
    out.push({ kind: kind as ScheduledFile["kind"], name, mediaType, size, ...(typeof durationMs === "number" && Number.isSafeInteger(durationMs) && durationMs >= 0 ? { durationMs } : {}) });
  }
  return out;
}

/** A stored queue, checked on the way in: anything malformed is dropped, never trusted. */
export function readScheduled(raw: unknown): readonly ScheduledItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ScheduledItem[] = [];
  for (const x of raw as unknown[]) {
    if (typeof x !== "object" || x === null) continue;
    const r = x as Record<string, unknown>;
    if (typeof r["id"] !== "string" || typeof r["conversationId"] !== "string" || typeof r["text"] !== "string" || typeof r["dueAt"] !== "number" || typeof r["createdAt"] !== "number") continue;
    if (r["id"] === "" || r["id"].length > MAX_SCHEDULED_ID_CHARS || r["text"].length > MAX_SCHEDULED_CHARS || !Number.isFinite(r["dueAt"]) || out.length >= MAX_SCHEDULED) continue;
    const attempt = r["attempt"];
    const topicId = r["topicId"];
    const replyTo = r["replyTo"];
    const threadRootId = r["threadRootId"];
    const mentions = readMentionRanges(r["mentions"], r["text"]);
    const files = readHeldFiles(r["files"]);
    out.push({ id: r["id"], conversationId: r["conversationId"] as ConversationId, text: r["text"], dueAt: r["dueAt"], createdAt: r["createdAt"], ...(typeof attempt === "number" && Number.isSafeInteger(attempt) && attempt > 0 ? { attempt } : {}), ...(typeof replyTo === "string" && /^[0-9A-Za-z_-]{1,128}$/.test(replyTo) ? { replyTo } : {}), ...(typeof topicId === "string" && /^[0-9A-Za-z_-]{1,128}$/.test(topicId) ? { topicId } : {}), ...(typeof threadRootId === "string" && /^[0-9A-Za-z_-]{1,128}$/.test(threadRootId) ? { threadRootId } : {}), ...(mentions.length > 0 ? { mentions } : {}), ...(files.length > 0 ? { files } : {}) });
  }
  return out;
}

interface Flagged { ids: Set<ConversationId>; dirty: boolean }
const flaggedSets = (e: Entry): readonly (readonly [string, Flagged])[] => [[PINNED_KEY, e.pinned], [UNREAD_KEY, e.unread], [STARRED_KEY, e.starred], [TOPICS_KEY, e.topics]];
interface Entry { drafts: Map<ConversationId, string>; dirty: Set<ConversationId>; seen: Map<ConversationId, number>; seenDirty: Set<ConversationId>; scheduled: readonly ScheduledItem[]; scheduledDirty: boolean; /** File values of items that left the queue, to delete once the queue is written. */ deadFiles: Set<string>; muted: Map<ConversationId, number>; mutedDirty: boolean; archived: Map<ConversationId, number>; archivedDirty: boolean; pinned: Flagged; unread: Flagged; starred: Flagged; topics: Flagged; folders: readonly ChatFolder[]; foldersDirty: boolean; notes: readonly Note[]; notesDirty: boolean; calls: CallLog; callsDirty: boolean; synced: ReadonlyMap<string, string>; syncedDirty: boolean; agent: AgentRecord; agentDirty: boolean; emoji: EmojiHistory; emojiDirty: boolean; loaded: Promise<void> | null }

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** Writes drafts when the tab is hidden or the page goes away. `pagehide` can come while the page still counts as visible (a reload), so it
 *  always writes. Best effort: a browser may end the page before the write is done. Returns a stop function. */
export function flushOnLeave(drafts: Pick<DraftStore, "flush">): () => void {
  const hidden = (): void => { if (document.visibilityState === "hidden") void drafts.flush(); };
  const leaving = (): void => { void drafts.flush(); };
  document.addEventListener("visibilitychange", hidden);
  globalThis.addEventListener("pagehide", leaving);
  return () => { document.removeEventListener("visibilitychange", hidden); globalThis.removeEventListener("pagehide", leaving); };
}

/** A reload the app itself asks for: what was typed is sealed first. */
export function reloadKeepingDrafts(drafts: Pick<DraftStore, "flush">, reload: () => void = () => { globalThis.location.reload(); }): Promise<void> {
  return drafts.flush().then(reload, reload);
}

/** `after`: the last writes of the store this one takes over from (the app restarting against another Home without a page load). Nothing is read
 *  or written before they are done, or the new store would miss the last words, and the old one could write over newer ones. */
export function createDraftStore(kvFor: (profileId: ProfileId) => EncryptedKv, after: Promise<void> = Promise.resolve()): DraftStore {
  const entries = new Map<ProfileId, Entry>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = after;

  const entry = (profileId: ProfileId): Entry => {
    let e = entries.get(profileId);
    if (e === undefined) { e = { drafts: new Map(), dirty: new Set(), seen: new Map(), seenDirty: new Set(), scheduled: [], scheduledDirty: false, deadFiles: new Set(), muted: new Map(), mutedDirty: false, archived: new Map(), archivedDirty: false, pinned: { ids: new Set(), dirty: false }, unread: { ids: new Set(), dirty: false }, starred: { ids: new Set(), dirty: false }, topics: { ids: new Set(), dirty: false }, folders: [], foldersDirty: false, notes: [], notesDirty: false, calls: EMPTY_CALL_LOG, callsDirty: false, synced: new Map(), syncedDirty: false, agent: EMPTY_AGENT_RECORD, agentDirty: false, emoji: [], emojiDirty: false, loaded: null }; entries.set(profileId, e); }
    return e;
  };

  const readAll = async (profileId: ProfileId, e: Entry): Promise<void> => {
    try {
      await after;
      const kv = kvFor(profileId);
      const listed = await kv.list();
      if (!listed.ok) return;
      if (!e.scheduledDirty && listed.keys.includes(SCHEDULED_KEY)) {
        const got = await kv.get(SCHEDULED_KEY);
        if (got.ok && got.value !== undefined) { try { e.scheduled = readScheduled(JSON.parse(decoder.decode(got.value))); } catch { /* not a queue: start empty */ } }
      }
      // Files whose item is gone (a page closed between the two writes) are deleted.
      const held = new Set(e.scheduled.flatMap((i) => (i.files ?? []).map((_, n) => scheduledFileKey(i.id, n))));
      for (const key of listed.keys) if (key.startsWith(SCHEDULED_FILE_PREFIX) && !held.has(key)) await kv.delete(key);
      if (!e.mutedDirty && listed.keys.includes(MUTED_KEY)) {
        const got = await kv.get(MUTED_KEY);
        if (got.ok && got.value !== undefined) { try { e.muted = readMuted(JSON.parse(decoder.decode(got.value)), Date.now()); } catch { /* not a list: none muted */ } }
      }
      if (!e.archivedDirty && listed.keys.includes(ARCHIVED_KEY)) {
        const got = await kv.get(ARCHIVED_KEY);
        if (got.ok && got.value !== undefined) { try { e.archived = readArchived(JSON.parse(decoder.decode(got.value))); } catch { /* not a list: none archived */ } }
      }
      if (!e.notesDirty && listed.keys.includes(NOTES_KEY)) {
        const got = await kv.get(NOTES_KEY);
        if (got.ok && got.value !== undefined) { try { e.notes = readNotes(JSON.parse(decoder.decode(got.value))); } catch { /* not a list: no notes */ } }
      }
      if (!e.callsDirty && listed.keys.includes(CALLS_KEY)) {
        const got = await kv.get(CALLS_KEY);
        if (got.ok && got.value !== undefined) { try { e.calls = readCallLog(JSON.parse(decoder.decode(got.value))); } catch { /* not a history: none */ } }
      }
      if (!e.agentDirty && listed.keys.includes(AGENT_KEY)) {
        const got = await kv.get(AGENT_KEY);
        if (got.ok && got.value !== undefined) { try { e.agent = readAgentRecord(JSON.parse(decoder.decode(got.value))); } catch { /* not a record: none */ } }
      }
      if (!e.emojiDirty && listed.keys.includes(EMOJI_KEY)) {
        const got = await kv.get(EMOJI_KEY);
        if (got.ok && got.value !== undefined) { try { e.emoji = readEmojiHistory(JSON.parse(decoder.decode(got.value))); } catch { /* not a history: none */ } }
      }
      if (!e.foldersDirty && listed.keys.includes(FOLDERS_KEY)) {
        const got = await kv.get(FOLDERS_KEY);
        if (got.ok && got.value !== undefined) { try { e.folders = readFolders(JSON.parse(decoder.decode(got.value))); } catch { /* not a list: no folders */ } }
      }
      if (!e.syncedDirty && listed.keys.includes(SYNCED_KEY)) {
        const got = await kv.get(SYNCED_KEY);
        if (got.ok && got.value !== undefined) { try { e.synced = readVersions(JSON.parse(decoder.decode(got.value))); } catch { /* not versions: take everything again */ } }
      }
      for (const [key, flagged] of flaggedSets(e)) {
        if (flagged.dirty || !listed.keys.includes(key)) continue;
        const got = await kv.get(key);
        if (got.ok && got.value !== undefined) { try { flagged.ids = readFlagged(JSON.parse(decoder.decode(got.value))); } catch { /* not a list: none */ } }
      }
      for (const key of listed.keys.filter((k) => k.startsWith(SEEN_PREFIX))) {
        const id = key.slice(SEEN_PREFIX.length) as ConversationId;
        if (e.seen.has(id)) continue;
        const got = await kv.get(key);
        const at = got.ok && got.value !== undefined ? Number(decoder.decode(got.value)) : NaN;
        if (Number.isFinite(at)) e.seen.set(id, at);
      }
      for (const key of listed.keys.filter((k) => k.startsWith(PREFIX))) {
        const id = key.slice(PREFIX.length) as ConversationId;
        if (e.dirty.has(id) || e.drafts.has(id)) continue; // what was typed since opening wins over what was saved
        const got = await kv.get(key);
        if (!got.ok || got.value === undefined || e.dirty.has(id) || e.drafts.has(id)) continue; // typed or sent while this was being read
        try { e.drafts.set(id, decoder.decode(got.value)); } catch { /* not text: skip it */ }
      }
    } catch { /* storage unavailable: drafts live in memory for this visit */ }
  };

  const writePending = async (): Promise<void> => {
    for (const [profileId, e] of entries) {
      if (e.dirty.size === 0 && e.seenDirty.size === 0 && !e.scheduledDirty && e.deadFiles.size === 0 && !e.mutedDirty && !e.archivedDirty && !e.pinned.dirty && !e.unread.dirty && !e.starred.dirty && !e.topics.dirty && !e.foldersDirty && !e.notesDirty && !e.callsDirty && !e.syncedDirty && !e.agentDirty && !e.emojiDirty) continue;
      const kv = kvFor(profileId);
      for (const [key, flagged] of flaggedSets(e)) {
        if (!flagged.dirty) continue;
        try {
          const now = (): string => JSON.stringify([...flagged.ids]);
          const text = now();
          const r = flagged.ids.size === 0 ? await kv.delete(key) : await kv.put(key, encoder.encode(text));
          if ((r.ok || r.reason === "not_found") && now() === text) flagged.dirty = false;
        } catch { /* try again on the next change */ }
      }
      if (e.notesDirty) {
        try {
          const now = (): string => JSON.stringify(e.notes);
          const text = now();
          const r = e.notes.length === 0 ? await kv.delete(NOTES_KEY) : await kv.put(NOTES_KEY, encoder.encode(text));
          if ((r.ok || r.reason === "not_found") && now() === text) e.notesDirty = false;
        } catch { /* try again on the next change */ }
      }
      if (e.callsDirty) {
        try {
          const now = e.calls;
          const r = await kv.put(CALLS_KEY, encoder.encode(JSON.stringify(now)));
          if (r.ok && e.calls === now) e.callsDirty = false;
        } catch { /* try again on the next change */ }
      }
      if (e.agentDirty) {
        try {
          const now = (): string => JSON.stringify(e.agent);
          const text = now();
          const r = e.agent.code === null && e.agent.log.length === 0 ? await kv.delete(AGENT_KEY) : await kv.put(AGENT_KEY, encoder.encode(text));
          if ((r.ok || r.reason === "not_found") && now() === text) e.agentDirty = false;
        } catch { /* try again on the next change */ }
      }
      if (e.emojiDirty) {
        try {
          const now = e.emoji;
          const r = now.length === 0 ? await kv.delete(EMOJI_KEY) : await kv.put(EMOJI_KEY, encoder.encode(JSON.stringify(now)));
          if ((r.ok || r.reason === "not_found") && e.emoji === now) e.emojiDirty = false;
        } catch { /* try again on the next change */ }
      }
      if (e.foldersDirty) {
        try {
          const now = (): string => JSON.stringify(e.folders);
          const text = now();
          const r = e.folders.length === 0 ? await kv.delete(FOLDERS_KEY) : await kv.put(FOLDERS_KEY, encoder.encode(text));
          if ((r.ok || r.reason === "not_found") && now() === text) e.foldersDirty = false;
        } catch { /* try again on the next change */ }
      }
      if (e.syncedDirty) {
        try {
          const now = e.synced;
          const r = await kv.put(SYNCED_KEY, encoder.encode(JSON.stringify(Object.fromEntries(now))));
          if (r.ok && e.synced === now) e.syncedDirty = false;
        } catch { /* try again on the next change */ }
      }
      if (e.archivedDirty) {
        try {
          const now = (): string => JSON.stringify(Object.fromEntries(e.archived));
          const text = now();
          const r = e.archived.size === 0 ? await kv.delete(ARCHIVED_KEY) : await kv.put(ARCHIVED_KEY, encoder.encode(text));
          if ((r.ok || r.reason === "not_found") && now() === text) e.archivedDirty = false;
        } catch { /* try again on the next change */ }
      }
      if (e.mutedDirty) {
        try {
          const now = (): string => JSON.stringify(Object.fromEntries(e.muted));
          const text = now();
          const r = e.muted.size === 0 ? await kv.delete(MUTED_KEY) : await kv.put(MUTED_KEY, encoder.encode(text));
          if ((r.ok || r.reason === "not_found") && now() === text) e.mutedDirty = false;
        } catch { /* try again on the next change */ }
      }
      if (e.scheduledDirty) {
        try {
          const now = (): string => JSON.stringify(e.scheduled);
          const text = now();
          const r = e.scheduled.length === 0 ? await kv.delete(SCHEDULED_KEY) : await kv.put(SCHEDULED_KEY, encoder.encode(text));
          if ((r.ok || r.reason === "not_found") && now() === text) e.scheduledDirty = false;
        } catch { /* try again on the next change */ }
      }
      if (!e.scheduledDirty) for (const key of [...e.deadFiles]) {
        try {
          const r = await kv.delete(key);
          if (r.ok || r.reason === "not_found") e.deadFiles.delete(key);
        } catch { /* try again on the next change */ }
      }
      for (const id of [...e.seenDirty]) {
        try {
          const at = e.seen.get(id) ?? 0;
          const r = await kv.put(SEEN_PREFIX + id, encoder.encode(String(at)));
          if (r.ok && (e.seen.get(id) ?? 0) === at) e.seenDirty.delete(id);
        } catch { /* try again on the next change */ }
      }
      for (const id of [...e.dirty]) {
        const text = e.drafts.get(id) ?? "";
        try {
          const r = text === "" ? await kv.delete(PREFIX + id) : await kv.put(PREFIX + id, encoder.encode(text));
          // Typed further while this was being written: it stays dirty, or the newer words would never be saved.
          // A locked vault stays dirty too and is written after unlock.
          if ((r.ok || r.reason === "not_found") && (e.drafts.get(id) ?? "") === text) e.dirty.delete(id);
        } catch { /* try again on the next change */ }
      }
    }
  };

  const flush = (): Promise<void> => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    writing = writing.then(writePending, writePending);
    return writing;
  };

  const setFlag = (flagged: Flagged, id: ConversationId, on: boolean): void => {
    if (on === flagged.ids.has(id) || (on && flagged.ids.size >= MAX_FLAGGED)) return;
    if (on) flagged.ids.add(id); else flagged.ids.delete(id);
    flagged.dirty = true;
    void flush(); // a deliberate choice: write it at once
  };

  const store: DraftStore = {
    load(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => new Map(e.drafts));
    },
    set(profileId, conversationId, text) {
      const e = entry(profileId);
      const next = text.length > MAX_DRAFT_CHARS ? text.slice(0, MAX_DRAFT_CHARS) : text;
      if (next === "") e.drafts.delete(conversationId); else e.drafts.set(conversationId, next);
      e.dirty.add(conversationId);
      timer ??= setTimeout(() => { timer = undefined; void flush(); }, SAVE_AFTER_MS);
    },
    flush,
    hasPending() {
      for (const e of entries.values()) if (e.dirty.size > 0 || e.scheduledDirty || e.mutedDirty || e.archivedDirty || e.pinned.dirty || e.unread.dirty || e.starred.dirty || e.topics.dirty || e.foldersDirty || e.notesDirty || e.callsDirty || e.syncedDirty || e.agentDirty || e.emojiDirty) return true;
      return false;
    },
    forget(profileId) { entries.delete(profileId); },
    loadSeen(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => new Map(e.seen));
    },
    loadEmoji(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => e.emoji);
    },
    setEmoji(profileId, history) {
      const e = entry(profileId);
      e.emoji = history;
      e.emojiDirty = true;
      void flush();
    },
    loadScheduled(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => e.scheduled);
    },
    async saveScheduledFiles(profileId, itemId, files) {
      try {
        // After the first load, which deletes files no item holds yet.
        const e = entry(profileId);
        e.loaded ??= readAll(profileId, e);
        await e.loaded;
        const kv = kvFor(profileId);
        for (const [n, bytes] of files.entries()) {
          if (!(await kv.put(scheduledFileKey(itemId, n), bytes)).ok) return false;
        }
        return true;
      } catch { return false; }
    },
    async loadScheduledFiles(profileId, itemId, count) {
      try {
        const kv = kvFor(profileId);
        const out: Uint8Array[] = [];
        for (let n = 0; n < count; n += 1) {
          const got = await kv.get(scheduledFileKey(itemId, n));
          if (!got.ok || got.value === undefined) return null;
          out.push(got.value);
        }
        return out;
      } catch { return null; }
    },
    setScheduled(profileId, items) {
      const e = entry(profileId);
      const staying = new Set(items.map((i) => i.id));
      for (const gone of e.scheduled.filter((i) => !staying.has(i.id))) (gone.files ?? []).forEach((_, n) => { e.deadFiles.add(scheduledFileKey(gone.id, n)); });
      e.scheduled = items;
      e.scheduledDirty = true;
      void flush(); // a queued message is written at once: it must survive closing the page
    },
    loadMuted(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => readMuted(Object.fromEntries(e.muted), Date.now()));
    },
    setMuted(profileId, conversationId, until) {
      const e = entry(profileId);
      for (const [id, t] of e.muted) if (t <= Date.now()) e.muted.delete(id); // ended mutes leave the list
      if (until === null) e.muted.delete(conversationId);
      else if (Number.isSafeInteger(until) && until > Date.now() && until <= MUTE_ALWAYS && (e.muted.has(conversationId) || e.muted.size < MAX_MUTED)) e.muted.set(conversationId, until);
      e.mutedDirty = true;
      void flush(); // a mute is a deliberate choice: write it at once
    },
    loadArchived(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => new Map(e.archived));
    },
    setArchived(profileId, conversationId, mark) {
      const e = entry(profileId);
      if (mark === null) { if (!e.archived.delete(conversationId)) return; }
      else if (!Number.isSafeInteger(mark) || mark < ARCHIVED_EMPTY || (!e.archived.has(conversationId) && e.archived.size >= MAX_ARCHIVED) || e.archived.get(conversationId) === mark) return;
      else e.archived.set(conversationId, mark);
      e.archivedDirty = true;
      void flush(); // archiving is a deliberate choice: write it at once
    },
    loadPinned(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => new Set(e.pinned.ids));
    },
    setPinned(profileId, conversationId, pinned) { setFlag(entry(profileId).pinned, conversationId, pinned); },
    loadUnread(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => new Set(e.unread.ids));
    },
    setUnread(profileId, conversationId, unread) { setFlag(entry(profileId).unread, conversationId, unread); },
    loadStarred(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => new Set<string>(e.starred.ids));
    },
    setStarred(profileId, key, starred) { setFlag(entry(profileId).starred, key as ConversationId, starred); },
    loadTopics(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => new Set<string>(e.topics.ids));
    },
    setTopic(profileId, conversationId, topicId, value) {
      const topics = entry(profileId).topics;
      const prefix = attentionPrefix(conversationId, topicId);
      for (const stored of [...topics.ids]) if (stored.startsWith(prefix) && stored !== `${prefix}${value ?? ""}`) setFlag(topics, stored, false);
      if (value !== null) setFlag(topics, `${prefix}${value}` as ConversationId, true);
    },
    loadNotes(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => e.notes);
    },
    setNotes(profileId, notes) {
      const e = entry(profileId);
      e.notes = notes;
      e.notesDirty = true;
      void flush(); // a note is something to keep: write it at once
    },
    loadCallLog(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => e.calls);
    },
    setCallLog(profileId, log) {
      const e = entry(profileId);
      e.calls = log;
      e.callsDirty = true;
      void flush(); // a call is over in a moment and the app may close: write it at once
    },
    loadAgent(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => e.agent);
    },
    setAgent(profileId, record) {
      const e = entry(profileId);
      e.agent = record;
      e.agentDirty = true;
      void flush(); // a deliberate choice: write it at once
    },
    loadFolders(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => e.folders);
    },
    setFolders(profileId, folders) {
      const e = entry(profileId);
      e.folders = folders;
      e.foldersDirty = true;
      void flush(); // a deliberate choice: write it at once
    },
    loadSynced(profileId) {
      const e = entry(profileId);
      e.loaded ??= readAll(profileId, e);
      return e.loaded.then(() => e.synced);
    },
    setSynced(profileId, versions) {
      const e = entry(profileId);
      e.synced = versions;
      e.syncedDirty = true;
      void flush(); // written with what it names, or the same change is taken twice
    },
    setSeen(profileId, conversationId, at) {
      const e = entry(profileId);
      if ((e.seen.get(conversationId) ?? -1) >= at) return;
      e.seen.set(conversationId, at);
      e.seenDirty.add(conversationId);
      timer ??= setTimeout(() => { timer = undefined; void flush(); }, SAVE_AFTER_MS);
    },
  };
  return store;
}
