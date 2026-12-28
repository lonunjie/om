import { useState } from "react";
import type { ReactNode } from "react";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import { MAX_AHEAD_MS, MAX_SCHEDULED, MAX_SCHEDULED_CHARS, MAX_SCHEDULED_FILE_BYTES, MIN_AHEAD_MS, canSchedule, heldBytes, heldWords } from "./scheduledSend";
import type { ScheduleExtra, ScheduleNotice, ScheduledItem } from "./scheduledSend";
import type { StagedItem } from "./staging";

export interface ScheduleCopy {
  readonly action: string;
  readonly title: string;
  readonly when: string;
  readonly confirm: string;
  readonly cancel: string;
  /** What the device must be doing for the message to go out: truthful, no exact-time promise. */
  readonly deviceNote: string;
  readonly pastTime: string;
  readonly tooMany: string;
  readonly tooLong: string;
  readonly listLabel: string;
  readonly item: (when: string) => string;
  readonly cancelItem: (excerpt: string) => string;
  readonly editItem: (excerpt: string) => string;
  readonly late: (excerpt: string) => string;
  readonly dropped: (excerpt: string) => string;
  readonly dismiss: string;
  /** Said beside a held message that answers another. */
  readonly reply: string;
  /** The waiting files would take more room than the queue may. */
  readonly filesTooBig: string;
  /** A held message with files cannot come back while other files wait in the box. */
  readonly filesWaiting: string;
  /** The files could not be kept on this device. */
  readonly notHeld: string;
}

export interface ScheduleControl {
  readonly copy: ScheduleCopy;
  readonly items: readonly ScheduledItem[];
  readonly notices: readonly ScheduleNotice[];
  readonly now: () => number;
  /** Holds `text`, and `files` if there are any, for the chat until `dueAt`; with files it answers whether they were kept. */
  readonly add: (conversationId: string, text: string, dueAt: number, extra?: ScheduleExtra, files?: readonly StagedItem[]) => undefined | Promise<boolean>;
  /** A held message's files, back as they waited in the box; `null` when they are not all here. */
  readonly take?: (item: ScheduledItem) => Promise<readonly StagedItem[] | null>;
  readonly cancel: (id: string) => void;
  readonly dismiss: (id: string) => void;
}

const excerpt = (t: string): string => { const a = Array.from(t.replace(/\s+/g, " ").trim()); return a.length > 40 ? `${a.slice(0, 40).join("")}…` : a.join(""); };
/** A queued message taken back to edit joins what is already typed, so neither is lost. */
export const withTaken = (draft: string, taken: string): string => (draft.trim() === "" ? taken : `${draft}\n${taken}`);
const pad = (n: number): string => String(n).padStart(2, "0");
/** `datetime-local` value (this device's time) for a timestamp. */
export const toLocalInput = (ms: number): string => { const d = new Date(ms); return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const when = (ms: number): string => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));

/**
 * Takes a held message out of the queue to edit: its files go back into the box first. `false` leaves it held, with the
 * reason said: other files are waiting in the box, or its files are not all here.
 */
export async function takeHeld(control: ScheduleControl, item: ScheduledItem, boxHasFiles: boolean, setItems: (next: readonly StagedItem[]) => void, say: (notice: string) => void): Promise<boolean> {
  if (item.files !== undefined && item.files.length > 0) {
    if (boxHasFiles) { say(control.copy.filesWaiting); return false; }
    const back = await control.take?.(item).catch(() => null);
    if (back === null || back === undefined) { say(control.copy.notHeld); return false; }
    setItems(back);
  }
  control.cancel(item.id);
  return true;
}

/** Scheduled messages and notices of one chat, shown above the composer. No permanent tab: it appears only when there is something to say. */
export function ScheduledList({ control, conversationId, onEdit, placeOf }: { readonly control: ScheduleControl; readonly conversationId: string; readonly onEdit: (item: ScheduledItem) => void; /** Where in the chat an item goes, to say so (a group topic's title). */ readonly placeOf?: (item: ScheduledItem) => string | undefined }): ReactNode {
  const c = control.copy;
  const mine = control.items.filter((i) => i.conversationId === conversationId);
  const notes = control.notices.filter((n) => n.conversationId === conversationId);
  if (mine.length === 0 && notes.length === 0) return null;
  return (
    <section className="om-scheduled" aria-label={c.listLabel}>
      {notes.map((n) => (
        <p key={n.id} className="om-scheduled__notice" role="status">
          {n.kind === "late" ? c.late(excerpt(n.text)) : c.dropped(excerpt(n.text))}{" "}
          <Button variant="quiet" onClick={() => { control.dismiss(n.id); }}>{c.dismiss}</Button>
        </p>
      ))}
      {mine.length === 0 ? null : (
        <ul className="om-scheduled__list">
          {mine.map((i) => {
            const place = placeOf?.(i);
            return (
            <li key={i.id} className="om-scheduled__item">
              <Text as="span" size="sm"><bdi>{excerpt(heldWords(i))}</bdi> {"·"} {i.files === undefined || i.text.trim() === "" ? null : <><bdi>{excerpt(i.files.map((f) => f.name).join(", "))}</bdi> {"·"} </>}{i.replyTo === undefined ? null : <>{c.reply} {"·"} </>}{place === undefined ? null : <><bdi>{place}</bdi> {"·"} </>}{c.item(when(i.dueAt))}</Text>
              <Button variant="quiet" onClick={() => { onEdit(i); }}>{c.editItem(excerpt(heldWords(i)))}</Button>
              <Button variant="quiet" onClick={() => { control.cancel(i.id); }}>{c.cancelItem(excerpt(heldWords(i)))}</Button>
            </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The small form that asks when. It states plainly what has to be true on this device for the message to go out. */
export function ScheduleForm({ control, conversationId, text, extra, files, held, onDone, onCancel }: { readonly control: ScheduleControl; readonly conversationId: string; readonly text: string; readonly extra?: ScheduleExtra; /** The files waiting in the box, which go with the message. */ readonly files?: readonly StagedItem[]; readonly held: number; readonly onDone: () => void; readonly onCancel: () => void }): ReactNode {
  const c = control.copy;
  const start = control.now();
  const [value, setValue] = useState(() => toLocalInput(start + 3_600_000));
  const dueAt = new Date(value).getTime();
  const [state, setState] = useState<"ready" | "keeping" | "failed">("ready");
  const count = files?.length ?? 0;
  const tooBig = count > 0 && heldBytes(control.items) + heldBytes([{ files: files ?? [] }]) > MAX_SCHEDULED_FILE_BYTES;
  const ok = state !== "keeping" && !tooBig && canSchedule(text, dueAt, control.now(), held, count);
  const submit = (): void => {
    const kept = control.add(conversationId, text, dueAt, extra, count > 0 ? files : undefined);
    if (kept === undefined) { onDone(); return; }
    setState("keeping");
    void kept.then((done) => { if (done) onDone(); else setState("failed"); }, () => { setState("failed"); });
  };
  return (
    <form className="om-schedule-form" aria-label={c.title} onSubmit={(e) => { e.preventDefault(); if (ok) submit(); }}>
      <label className="om-schedule-form__field">{c.when}
        <input data-sheet-initial type="datetime-local" value={value} min={toLocalInput(start + MIN_AHEAD_MS)} max={toLocalInput(start + MAX_AHEAD_MS)} onChange={(e) => { setValue(e.target.value); }} />
      </label>
      <p className="om-schedule-form__note">{c.deviceNote}</p>
      {held >= MAX_SCHEDULED ? <p role="alert">{c.tooMany}</p> : tooBig ? <p role="alert">{c.filesTooBig}</p> : state === "failed" ? <p role="alert">{c.notHeld}</p> : text.length > MAX_SCHEDULED_CHARS ? <p role="alert">{c.tooLong}</p> : !Number.isFinite(dueAt) || dueAt < start + MIN_AHEAD_MS ? <p role="status">{c.pastTime}</p> : null}
      <div className="om-schedule-form__actions">
        <Button variant="primary" type="submit" disabled={!ok}>{c.confirm}</Button>
        <Button variant="quiet" onClick={onCancel}>{c.cancel}</Button>
      </div>
    </form>
  );
}
