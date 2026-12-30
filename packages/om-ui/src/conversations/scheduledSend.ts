// SPDX-License-Identifier: MPL-2.0
/**
 * Scheduled send, device-local (ADR-0224; baseline "Scheduled send", ADR-0156/0157). The queue holds compose intent only: the words, the
 * time, the group topic and the people named where there are any (ADR-0418), and the files waiting with them (ADR-0423), whose bytes are
 * kept sealed beside the queue and sealed for sending only when the time comes. Nothing is encrypted, signed or addressed until the moment of sending, when the item becomes an ordinary send (its time, epoch and
 * recipients are those of that moment, never the moment of scheduling). A device that was not running at the time sends it at the next
 * opportunity and tells its owner it went out late; an item that can no longer be sent is dropped with a notice and never moves to another device.
 */
import { useEffect, useRef, useState } from "react";
import { asOperationId, type ConversationId, type OperationId, type OutcomeClass } from "@om/platform-api";
import type { MentionRange } from "./mentions";
import { resolveIntent, settledOutcome } from "./services";
import type { ConversationServices } from "./services";
import type { StagedItem } from "./staging";

/** A file waiting with a held message: what it is, without its bytes. */
export interface ScheduledFile { readonly kind: "file" | "voice" | "video_note"; readonly name: string; readonly mediaType: string; readonly size: number; readonly durationMs?: number }

/** What the queue keeps about a file picked in the writing box. */
export const heldFile = (i: StagedItem): ScheduledFile => ({ kind: i.kind, name: i.name, mediaType: i.mediaType, size: i.size, ...(i.durationMs === undefined ? {} : { durationMs: i.durationMs }) });

/** What a held message is called in the list and in notices: its words, or else its files' names. */
export const heldWords = (item: Pick<ScheduledItem, "text" | "files">): string => (item.text.trim() !== "" ? item.text : (item.files ?? []).map((f) => f.name).join(", "));

/** The bytes of every file the queue holds, together. */
export const heldBytes = (items: readonly Pick<ScheduledItem, "files">[]): number => items.reduce((n, i) => n + (i.files ?? []).reduce((m, f) => m + f.size, 0), 0);

/** What a message carries besides its words (ADR-0418). */
export interface ScheduleExtra {
  /** The message it answers, by id only: its words are read again when needed (ADR-0418). */
  readonly replyTo?: string;
  /** The group topic it was written in. */
  readonly topicId?: string;
  /** The first message of the group thread it was written in (ADR-0456). */
  readonly threadRootId?: string;
  /** The people it names, as ranges of the text. */
  readonly mentions?: readonly MentionRange[];
  /** Files that go with it, in order (ADR-0423). */
  readonly files?: readonly ScheduledFile[];
}

export interface ScheduledItem extends ScheduleExtra {
  readonly id: string;
  readonly conversationId: ConversationId;
  readonly text: string;
  /** When to send (ms since the epoch, this device's clock). */
  readonly dueAt: number;
  readonly createdAt: number;
  /**
   * Which send attempt the item is on (absent = 0). It is the durable journal of the release: the attempt's Core operation id is derived
   * from it (`scheduledOperationId`), so a restart after the send was handed to Core but before the item left the queue repeats the exact
   * same operation, which Core answers from its record instead of sending again. The attempt advances (and is saved) only when Core
   * answered that the send needs the person, which makes the next try a new operation.
   */
  readonly attempt?: number;
}

/** The longest queued-item id the operation id below can carry (Core bounds an operation id at 128 bytes). */
export const MAX_SCHEDULED_ID_CHARS = 64;

/** The stable Core operation id for one send attempt of a queued item: the same item and attempt always give the same id. */
export const scheduledOperationId = (item: Pick<ScheduledItem, "id" | "attempt">): OperationId => asOperationId(`sched:${item.id}:${String(item.attempt ?? 0)}`);

/** Whether this device sent the message from its queue: the person wrote it earlier, so it says nothing about what they have read since. */
export const isScheduledOperation = (operationId: OperationId): boolean => operationId.startsWith("sched:");

export type ScheduleNoticeKind = "late" | "dropped";
export interface ScheduleNotice { readonly id: string; readonly kind: ScheduleNoticeKind; readonly conversationId: ConversationId; readonly text: string }

/** An item that goes out this much after its time is "sent late". */
export const LATE_AFTER_MS = 120_000;
export const MAX_SCHEDULED = 20;
/** Furthest ahead a message can be scheduled. */
export const MAX_AHEAD_MS = 366 * 24 * 3_600_000;
export const MIN_AHEAD_MS = 30_000;
export const MAX_SCHEDULED_CHARS = 8000;
/** The most the queue keeps on the device for waiting files, all messages together (ADR-0423). */
export const MAX_SCHEDULED_FILE_BYTES = 100 * 1024 * 1024;

export const isDue = (item: ScheduledItem, now: number): boolean => item.dueAt <= now;

/** Whether `text` may be scheduled for `dueAt` now. */
export function canSchedule(text: string, dueAt: number, now: number, held: number, files = 0): boolean {
  return (text.trim() !== "" || files > 0) && text.length <= MAX_SCHEDULED_CHARS && Number.isFinite(dueAt) && dueAt >= now + MIN_AHEAD_MS && dueAt <= now + MAX_AHEAD_MS && held < MAX_SCHEDULED;
}

/** Refused for now, not for good: a group's slow mode, or a chat or group that is paused. The item stays. */
const isLater = (o: OutcomeClass): boolean => o.kind === "Rejected" && (o.reason === "rate_limited" || o.reason === "unavailable");
const isGone = (o: OutcomeClass): boolean => o.kind === "Rejected" && !isLater(o);
/** The longest wait between two tries of an item that was refused for now; each refusal leaves a record in Core. */
export const RETRY_LATER_MAX_MS = 15 * 60_000;
const isSent = (o: OutcomeClass): boolean => o.kind === "Committed" || o.kind === "PendingAuthorization" || o.kind === "PendingNetwork" || o.kind === "PendingReconciliation";

/** Seals a held message's files as a send now would. "gone": they can never be sent; "later": not just now. */
async function sealHeld(services: ConversationServices, item: ScheduledItem, load: ((item: ScheduledItem) => Promise<readonly Uint8Array[] | null>) | undefined): Promise<readonly Readonly<Record<string, unknown>>[] | "gone" | "later"> {
  const api = services.client.attachments;
  const files = item.files ?? [];
  if (api === undefined || load === undefined) return "later";
  try {
    const bytes = await load(item);
    if (bytes === null || bytes.length !== files.length) return "gone";
    const out: Record<string, unknown>[] = [];
    for (const [i, f] of files.entries()) {
      const r = await api.prepare(services.ctx, bytes[i] as Uint8Array, { mediaType: f.mediaType, ...(f.kind === "file" ? { filename: f.name } : {}), ...(f.durationMs === undefined ? {} : { durationMs: f.durationMs }) });
      if (!r.ok) return r.refusal.error === "too_large" ? "gone" : "later";
      out.push({ blobId: r.blobId, ...(f.kind === "voice" ? { voiceNote: {} } : f.kind === "video_note" ? { videoNote: true } : {}) });
    }
    return out;
  } catch { return "later"; }
}

export interface ScheduledSender {
  readonly notices: readonly ScheduleNotice[];
  readonly dismiss: (id: string) => void;
}

/**
 * Releases due items into the ordinary send path, at the next opportunity: on a timer, when the page is shown again and when the network returns.
 * An item stays queued while the send needs the person (`NeedsUserAction`) and is dropped, with a notice, when the send is refused for good.
 */
export function useScheduledSender(o: { readonly services: ConversationServices; readonly items: readonly ScheduledItem[]; readonly onItems: (next: readonly ScheduledItem[]) => void; readonly now?: () => number; readonly intervalMs?: number; /** The bytes of an item's files, in order; `null` when they are no longer all here. */ readonly loadFiles?: (item: ScheduledItem) => Promise<readonly Uint8Array[] | null> }): ScheduledSender {
  const { services, items, onItems } = o;
  const now = o.now ?? Date.now;
  const [notices, setNotices] = useState<readonly ScheduleNotice[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const loadRef = useRef(o.loadFiles);
  loadRef.current = o.loadFiles;
  const running = useRef(false);
  const live = useRef(true);
  const isLive = (): boolean => live.current;
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  /** When an item refused for now may be tried again, by item id. Forgotten on a restart, which simply tries once. */
  const notBefore = useRef(new Map<string, number>());
  useEffect(() => {
    const release = async (): Promise<void> => {
      if (running.current) return;
      running.current = true;
      try {
        for (const item of [...itemsRef.current].sort((a, b) => a.dueAt - b.dueAt)) {
          if (!isLive() || !isDue(item, now()) || now() < (notBefore.current.get(item.id) ?? 0)) continue;
          if (!itemsRef.current.some((x) => x.id === item.id)) continue; // cancelled or taken back to edit while an earlier one was going out
          const late = now() - item.dueAt > LATE_AFTER_MS;
          const shared = { conversationId: item.conversationId, text: item.text, ...(item.replyTo === undefined ? {} : { replyTo: item.replyTo }), ...(item.topicId === undefined ? {} : { topicId: item.topicId }), ...(item.threadRootId === undefined ? {} : { threadRootId: item.threadRootId }) };
          let outcome: OutcomeClass = { kind: "Rejected", reason: "invalid" };
          let r: ReturnType<typeof resolveIntent> | null = null;
          if (item.files === undefined || item.files.length === 0) r = resolveIntent(services, "send-message", { ...shared, ...(item.mentions === undefined || item.mentions.length === 0 ? {} : { mentions: item.mentions }) });
          else {
            // The files are sealed for sending now, never when they were scheduled (ADR-0157).
            const sealed = await sealHeld(services, item, loadRef.current);
            if (!isLive()) return;
            if (sealed === "later") { notBefore.current.set(item.id, now() + 60_000); continue; }
            if (sealed !== "gone") r = resolveIntent(services, "send-attachments", { ...shared, attachments: sealed });
          }
          if (r?.status === "intent") {
            // The exact retry of a send already handed to Core (a restart before the item left the queue) lands on Core's record of it: one message.
            try { const handle = await services.client.dispatch({ ...r.intent, operationId: scheduledOperationId(item) }); outcome = await settledOutcome(services, handle.operationId); } catch { continue; }
          }
          if (!isLive()) return;
          if (isGone(outcome) && item.replyTo !== undefined) {
            // The message it answers may be gone by now: the words still go, on their own, as a new operation.
            itemsRef.current = itemsRef.current.map((x) => { if (x.id !== item.id) return x; return { id: x.id, conversationId: x.conversationId, text: x.text, dueAt: x.dueAt, createdAt: x.createdAt, attempt: (x.attempt ?? 0) + 1, ...(x.topicId === undefined ? {} : { topicId: x.topicId }), ...(x.threadRootId === undefined ? {} : { threadRootId: x.threadRootId }), ...(x.mentions === undefined ? {} : { mentions: x.mentions }), ...(x.files === undefined ? {} : { files: x.files }) }; });
            onItems(itemsRef.current);
            continue;
          }
          if (!isSent(outcome) && !isGone(outcome)) {
            // Needs the person, or is refused for now: keep it and try again, as a new operation (Core still holds the answer to this one).
            if (isLater(outcome)) notBefore.current.set(item.id, now() + Math.min(60_000 * 2 ** (item.attempt ?? 0), RETRY_LATER_MAX_MS));
            itemsRef.current = itemsRef.current.map((x) => (x.id === item.id ? { ...x, attempt: (x.attempt ?? 0) + 1 } : x));
            onItems(itemsRef.current);
            continue;
          }
          itemsRef.current = itemsRef.current.filter((x) => x.id !== item.id);
          onItems(itemsRef.current);
          if (isGone(outcome)) setNotices((n) => [...n, { id: `n-${item.id}`, kind: "dropped", conversationId: item.conversationId, text: heldWords(item) }]);
          else if (late) setNotices((n) => [...n, { id: `n-${item.id}`, kind: "late", conversationId: item.conversationId, text: heldWords(item) }]);
        }
      } finally { running.current = false; }
    };
    void release();
    const timer = setInterval(() => { void release(); }, o.intervalMs ?? 15_000);
    const wake = (): void => { if (typeof document === "undefined" || document.visibilityState !== "hidden") void release(); };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", wake); window.removeEventListener("online", wake); };
  }, [services, o.intervalMs]);
  return { notices, dismiss: (id) => { setNotices((n) => n.filter((x) => x.id !== id)); } };
}
