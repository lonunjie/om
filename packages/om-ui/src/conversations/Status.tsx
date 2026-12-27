// SPDX-License-Identifier: MPL-2.0
import { useId, useState, type SyntheticEvent } from "react";
import type { ConversationId, ConversationSummary, MessageId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { IconButton } from "../shell/primitives/IconButton";
import { Icon } from "../shell/primitives/icons";
import { Avatar } from "./Avatar";
import type { StatusCopy } from "./liveCopy";
import { useNow } from "./LiveLocation";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";
import { shownName } from "./shownName";

/** A status lasts a day (ADR-0405). */
const STATUS_MS = 86_400_000;
const MAX_CHARS = 500;

/** A status of ours: the copies sent to each person, shown as one. */
export interface OwnStatus { readonly text: string; readonly until: number; readonly copies: readonly { readonly conversationId: ConversationId; readonly messageId: MessageId }[] }
export interface TheirStatus { readonly conversationId: ConversationId; readonly name: string; readonly messageId: MessageId; readonly text: string; readonly sentAt: number; readonly until: number }

/** The statuses still running, ours grouped and theirs newest first. */
export function statusesOf(chats: readonly ConversationSummary[], now: number): { readonly own: readonly OwnStatus[]; readonly theirs: readonly TheirStatus[] } {
  const own = new Map<string, { text: string; until: number; copies: { conversationId: ConversationId; messageId: MessageId }[] }>();
  const theirs: TheirStatus[] = [];
  for (const c of chats) {
    for (const s of c.statuses ?? []) {
      if (s.until <= now) continue;
      if (!s.outgoing) { theirs.push({ conversationId: c.id, name: shownName(c), messageId: s.messageId, text: s.text, sentAt: s.sentAt, until: s.until }); continue; }
      const key = `${String(s.until)} ${s.text}`;
      const group = own.get(key) ?? { text: s.text, until: s.until, copies: [] };
      group.copies.push({ conversationId: c.id, messageId: s.messageId });
      own.set(key, group);
    }
  }
  return { own: [...own.values()].sort((a, b) => b.until - a.until), theirs: theirs.sort((a, b) => b.sentAt - a.sentAt) };
}

/** People a status can be sent to: a running chat that is not blocked or closed. */
export const statusAudience = (chats: readonly ConversationSummary[]): readonly ConversationSummary[] =>
  chats.filter((c) => c.relationship === "active" && c.blocked !== true && c.closed !== true);

/** The one place statuses live: post to picked people, see theirs, take yours back. No views, reactions or counts. */
export function StatusScreen({ services, chats, copy, picked, onPicked, onBack, onReply }: {
  readonly services: ConversationServices; readonly chats: readonly ConversationSummary[]; readonly copy: StatusCopy;
  /** Who was picked last, kept by the caller while the app is open. */
  readonly picked: ReadonlySet<ConversationId>; readonly onPicked: (next: ReadonlySet<ConversationId>) => void;
  readonly onBack: () => void; readonly onReply: (conversationId: ConversationId) => void;
}) {
  const now = useNow();
  const headingId = useId();
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const people = statusAudience(chats);
  const chosen = people.filter((c) => picked.has(c.id));
  const { own, theirs } = statusesOf(chats, now);
  const ready = !busy && text.trim() !== "" && chosen.length > 0;

  const post = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setNotice(null);
    const until = Date.now() + STATUS_MS;
    const missed: string[] = [];
    for (const c of chosen) {
      const r = resolveIntent(services, "send-status", { conversationId: c.id, text: text.trim(), until });
      if (r.status !== "intent") { missed.push(shownName(c)); continue; }
      try {
        const handle = await services.client.dispatch(r.intent);
        if ((await firstOutcome(services, handle.operationId)).kind === "Rejected") missed.push(shownName(c));
      } catch { missed.push(shownName(c)); }
    }
    setBusy(false);
    if (missed[0] !== undefined) setNotice(copy.failed(missed[0], missed.length - 1));
    if (missed.length < chosen.length) { setText(""); setWriting(false); }
  };

  const remove = async (status: OwnStatus): Promise<void> => {
    setNotice(null);
    for (const m of status.copies) {
      const r = resolveIntent(services, "delete-message", { conversationId: m.conversationId, messageId: m.messageId });
      if (r.status !== "intent") { setNotice(copy.removeFailed); continue; }
      try {
        const handle = await services.client.dispatch(r.intent);
        if ((await firstOutcome(services, handle.operationId)).kind === "Rejected") setNotice(copy.removeFailed);
      } catch { setNotice(copy.removeFailed); }
    }
  };

  const toggle = (id: ConversationId): void => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    onPicked(next);
  };

  return (
    <section className="om-status om-page om-stack" aria-labelledby={headingId}>
      <div className="om-status__head">
        <IconButton label={copy.back} icon={<Icon name="back" />} onClick={onBack} />
        <h2 id={headingId}>{copy.title}</h2>
      </div>
      <p className="om-status__about">{copy.about}</p>
      {people.length === 0 ? <p>{copy.noPeople}</p> : !writing ? <Button variant="primary" onClick={() => { setNotice(null); setWriting(true); }}>{copy.add}</Button> : (
        <form className="om-status__form om-stack" onSubmit={(e) => { void post(e); }}>
          <label className="om-status__field">
            <span>{copy.words}</span>
            <textarea value={text} rows={3} maxLength={MAX_CHARS} placeholder={copy.placeholder} disabled={busy} autoFocus onChange={(e) => { setText(e.target.value); }} />
          </label>
          <fieldset className="om-status__who" disabled={busy}>
            <legend>{copy.who}</legend>
            <label><input type="checkbox" checked={chosen.length === people.length} onChange={(e) => { onPicked(new Set(e.target.checked ? people.map((c) => c.id) : [])); }} />{" "}{copy.all}</label>
            {people.map((c) => (
              <label key={c.id}><input type="checkbox" checked={picked.has(c.id)} onChange={() => { toggle(c.id); }} />{" "}<bdi>{shownName(c)}</bdi></label>
            ))}
          </fieldset>
          <p className="om-status__about">{copy.privacy}</p>
          <div className="om-status__actions">
            <Button variant="primary" type="submit" disabled={!ready}>{copy.post}</Button>
            <Button variant="quiet" disabled={busy} onClick={() => { setWriting(false); }}>{copy.cancel}</Button>
          </div>
        </form>
      )}
      {notice === null ? null : <p role="alert">{notice}</p>}
      {own.length === 0 ? null : (
        <>
          <h3>{copy.yours}</h3>
          <ul className="om-status__list">
            {own.map((s) => (
              <li key={`${String(s.until)} ${s.text}`} className="om-status__item">
                <bdi className="om-status__text">{s.text}</bdi>
                <span className="om-status__meta">{copy.sentTo(s.copies.length)} · {copy.left(s.until - now)}</span>
                <Button variant="quiet" onClick={() => { void remove(s); }}>{copy.remove}</Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>{copy.others}</h3>
      {theirs.length === 0 ? <p>{copy.empty}</p> : (
        <ul className="om-status__list">
          {theirs.map((s) => (
            <li key={`${s.conversationId} ${s.messageId}`} className="om-status__item">
              <span className="om-status__from"><Avatar name={s.name} /><bdi>{s.name}</bdi></span>
              <bdi className="om-status__text">{s.text}</bdi>
              <span className="om-status__meta">{copy.left(s.until - now)}</span>
              <Button variant="quiet" onClick={() => { onReply(s.conversationId); }}>{copy.reply}</Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The way in from the chat list: one quiet row, with how many are new. */
export function StatusRow({ chats, seenUpTo, copy, onOpen }: { readonly chats: readonly ConversationSummary[]; readonly seenUpTo: number; readonly copy: StatusCopy; readonly onOpen: () => void }) {
  const now = useNow();
  const unseen = statusesOf(chats, now).theirs.filter((s) => s.sentAt > seenUpTo).length;
  return (
    <div className="om-page om-status-row">
      <button type="button" className="om-status-row__open" onClick={onOpen}>
        <span className="om-status-row__title">{copy.title}{unseen === 0 ? null : <span className="om-status-row__new">{copy.unseen(unseen)}</span>}</span>
        <Icon name="chevron" size={20} />
      </button>
    </div>
  );
}
