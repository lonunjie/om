// Notes to self (ADR-0397): words a person keeps for themselves, on this device only. Nothing here is a chat or a message: no
// ConversationID, no event, nothing sent, synced or backed up. The host seals the list in the identity's own encrypted store.
import { linked } from "./linkify";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";

export interface Note { readonly id: string; readonly at: number; readonly text: string }
export const MAX_NOTES = 1000;
export const MAX_NOTE_CHARS = 8000;
/** Where unsent note words are kept: a draft under a name no chat has. */
export const NOTES_DRAFT_ID = "notes-to-self";

/** A stored list, checked on the way in: anything malformed is dropped, never trusted. */
export function readNotes(raw: unknown): readonly Note[] {
  if (!Array.isArray(raw)) return [];
  const out: Note[] = [];
  const seen = new Set<string>();
  for (const x of raw as unknown[]) {
    if (out.length >= MAX_NOTES) break;
    if (typeof x !== "object" || x === null) continue;
    const { id, at, text } = x as Record<string, unknown>;
    if (typeof id !== "string" || id === "" || id.length > 64 || seen.has(id)) continue;
    if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) continue;
    if (typeof text !== "string" || text === "" || text.length > MAX_NOTE_CHARS) continue;
    seen.add(id);
    out.push({ id, at, text });
  }
  return out;
}

export function NotesScreen({ notes, copy, draft, onDraftChange, onAdd, onRemove, onCopyText, onBack }: {
  readonly notes: readonly Note[];
  readonly copy: ConversationCopy;
  readonly draft: string;
  readonly onDraftChange: (next: string) => void;
  readonly onAdd: (text: string) => void;
  readonly onRemove: (id: string) => void;
  readonly onCopyText?: (text: string) => Promise<boolean>;
  readonly onBack: () => void;
}) {
  const c = copy.notes;
  const [asking, setAsking] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const full = notes.length >= MAX_NOTES;
  useEffect(() => {
    const el = end.current;
    if (el !== null && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "end" });
  }, [notes.length]);
  const add = (): void => {
    const text = draft.trim();
    if (text === "" || full) return;
    onAdd(text);
    onDraftChange("");
    input.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    add();
  };
  const brief = (text: string): string => Array.from(text).slice(0, 40).join("");
  return (
    <section className="om-conv-archived om-notes" aria-labelledby="om-notes-h">
      <div className="om-page om-conv-archived__head">
        <Button variant="quiet" onClick={onBack}>{c.back}</Button>
        <Text as="h2" size="md" weight="bold" id="om-notes-h">{c.title}</Text>
      </div>
      <div className="om-page"><Text as="p" size="sm" tone="secondary">{c.onlyHere}</Text></div>
      <ul className="om-notes__list">
        {notes.map((n) => (
          <li key={n.id} className="om-notes__item">
            <div className="om-notes__body">
              <span className="om-notes__text"><bdi>{linked(n.text, copy.richText.opensExternally)}</bdi></span>
              <time className="om-notes__time" dateTime={new Date(n.at).toISOString()}>{copy.view.formatTime(n.at)}</time>
            </div>
            {asking === n.id ? (
              <span className="om-notes__ask">
                <Button variant="quiet" onClick={() => { setAsking(null); onRemove(n.id); input.current?.focus(); }}>{c.deleteConfirm}</Button>
                <Button variant="quiet" onClick={() => { setAsking(null); }}>{c.keep}</Button>
              </span>
            ) : (
              <span className="om-notes__ask">
                {onCopyText === undefined ? null : <IconButton label={c.copy(brief(n.text))} icon={<Icon name="copy" size={18} />} onClick={() => { void onCopyText(n.text).then((ok) => { setSaid(ok ? c.copied : c.copyFailed); }, () => { setSaid(c.copyFailed); }); }} />}
                <IconButton label={c.remove(brief(n.text))} icon={<Icon name="trash" size={18} />} onClick={() => { setAsking(n.id); }} />
              </span>
            )}
          </li>
        ))}
      </ul>
      <div ref={end} />
      <p className="om-visually-hidden" role="status">{said}</p>
      {full ? <div className="om-page"><Text as="p" size="sm" tone="secondary">{c.full}</Text></div> : null}
      <div className="om-page om-notes__composer">
        <textarea ref={input} className="om-notes__input" aria-label={c.input} placeholder={c.input} rows={2} maxLength={MAX_NOTE_CHARS} value={draft} dir="auto" onChange={(e) => { onDraftChange(e.target.value); }} onKeyDown={onKeyDown} />
        <Button onClick={add} disabled={draft.trim() === "" || full}>{c.add}</Button>
      </div>
    </section>
  );
}
