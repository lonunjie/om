import { useRef, useState } from "react";
import { asConversationId, type AttachmentRefusal, type ConversationId, type ConversationTimelineItem, type MessageId } from "@om/platform-api";
import { groupApiOf } from "../groups/services";
import { Button } from "../shell/primitives/Button";
import { usePanelFocus } from "../shell/primitives/focus";
import type { ConversationCopy } from "./copy";
import { useForwardingChoice } from "./ForwardingSetting";
import { useConversationList } from "./hooks";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";
import { shownName } from "./shownName";

/**
 * What can go to another chat: words and files, a voice or video note included. A place, card, link preview, sticker or poll
 * stays where it was sent (Core refuses them), a disappearing or view-once message never outlives its own terms elsewhere,
 * and a file must be stored to be read again (not one passed straight between devices). A message still being sent waits.
 */
export const forwardable = (item: Pick<ConversationTimelineItem, "text" | "retention" | "viewOnce" | "attachments" | "presentation">): boolean =>
  (item.text.trim() !== "" || (item.attachments?.length ?? 0) > 0)
  && (item.retention === undefined || item.retention === "ordinary")
  && item.viewOnce === undefined
  && (item.attachments ?? []).every((a) => a.state === "remote" || a.state === "stored_for_later")
  && Object.keys(item.presentation ?? {}).every((k) => k === "voiceNote" || k === "videoNote" || k === "filePieces" || k === "forwarded" || k === "forwardedFrom");

/** One message to forward: its id, how many files it holds and the id that opens them. */
export interface ForwardSource { readonly messageId: MessageId; readonly files: number; readonly fileMessageId?: MessageId | undefined }

/**
 * The places a message can go to: the other active chats and groups of this profile, by the name the person sees. A tap sends
 * at once: forwarding is a new message of ours, with each file sealed again first (MESSENGER_BASELINE_V1 "Forwarding and
 * provenance", ADR-0410).
 */
export function ForwardPicker({ services, sourceConversationId, messageId, files = 0, fileMessageId, more, refusal, copy, onClose }: {
  readonly services: ConversationServices;
  readonly sourceConversationId: ConversationId;
  readonly messageId: MessageId;
  /** How many files the message holds, the id that opens them, and the words for a file that cannot be fetched. */
  readonly files?: number;
  readonly fileMessageId?: MessageId;
  /** Further messages of the same chat, sent after this one in order. */
  readonly more?: readonly ForwardSource[];
  readonly refusal?: (refusal: AttachmentRefusal) => string;
  readonly copy: ConversationCopy["forward"];
  /** Closes the list; `said` is the line to announce (sent, or why not), if any. */
  readonly onClose: (said: string | null) => void;
}) {
  const list = useConversationList(services);
  const [busy, setBusy] = useState(false);
  // Each forward starts from the account's choice, on unless turned off in Settings (ADR-0441). While it cannot be read,
  // nothing is sent; if it cannot be read at all, nothing is revealed.
  const saved = useForwardingChoice(services, "showSender");
  const [chosen, setChosen] = useState<boolean | null>(null);
  const marked = chosen ?? saved === true;
  // Cancel while several are going out stops the rest; what has gone stays.
  const stopped = useRef(false);
  const isStopped = (): boolean => stopped.current; // read afresh after each wait
  // Focus lands on the first place to send to (or Cancel), so Escape and the keyboard work from the start.
  const panel = usePanelFocus<HTMLDivElement>(".om-forward__list button, .om-edit__actions button");
  // Groups this person may write in are targets too (ADR-0368); Core checks again.
  const groups = groupApiOf(services);
  const rooms = (groups?.list(services.ctx) ?? [])
    .filter((g) => (g.conversationId as string) !== sourceConversationId && groups?.get(services.ctx, g.conversationId)?.canPost !== false)
    .map((g) => ({ id: asConversationId(g.conversationId), name: g.name }));
  const chats = list.status === "ready" ? list.value.filter((c) => c.id !== sourceConversationId && c.relationship === "active" && c.blocked !== true && c.closed !== true).map((c) => ({ id: c.id, name: shownName(c) })) : [];
  const targets = [...chats, ...rooms];
  const send = (to: ConversationId, name: string): void => {
    setBusy(true);
    const fail = (said = copy.failed): void => { setBusy(false); onClose(said); };
    void (async () => {
      for (const source of [{ messageId, files, fileMessageId }, ...(more ?? [])]) {
        if (isStopped()) return;
        const attachments: string[] = [];
        for (let index = 0; index < source.files; index += 1) {
          const r = await services.client.attachments?.prepareForward?.(services.ctx, { sourceConversationId, messageId: source.messageId, fileMessageId: source.fileMessageId ?? source.messageId, index });
          if (r === undefined) { fail(); return; }
          if (!r.ok) { fail(refusal?.(r.refusal)); return; }
          attachments.push(r.blobId);
        }
        if (isStopped()) return;
        const intent = resolveIntent(services, "forward-message", { sourceConversationId, messageId: source.messageId, conversationId: to, ...(source.files === 0 ? {} : { attachments }), ...(marked ? { marked } : {}) });
        if (intent.status !== "intent") { fail(); return; }
        const h = await services.client.dispatch(intent.intent);
        const o = await firstOutcome(services, h.operationId);
        if (o.kind === "Rejected") { fail(); return; }
      }
      setBusy(false);
      onClose(copy.done(name));
    })().catch(() => { fail(); });
  };
  return (
    <div ref={panel} className="om-conv-view__confirm om-forward" role="group" aria-label={copy.title} aria-busy={busy || list.status === "loading" || saved === undefined}
      onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.preventDefault(); e.stopPropagation(); onClose(null); } }}>
      <p>{copy.title}</p>
      {busy && (files > 0 || (more ?? []).some((m) => m.files > 0)) ? <p role="status">{copy.preparing}</p> : null}
      {list.status === "ready" && targets.length === 0 ? <p>{copy.none}</p> : null}
      {targets.length === 0 ? null : <label className="om-forward__mark"><input type="checkbox" role="switch" checked={marked} disabled={busy || saved === undefined} onChange={(e) => { setChosen(e.target.checked); }} />{" "}{copy.mark}</label>}
      <ul className="om-forward__list">
        {targets.map(({ id, name }) => <li key={id}><Button variant="quiet" disabled={busy || saved === undefined} aria-label={copy.to(name)} onClick={() => { send(id, name); }}>{name}</Button></li>)}
      </ul>
      <span className="om-edit__actions"><Button variant="quiet" onClick={() => { stopped.current = true; onClose(null); }}>{copy.cancel}</Button></span>
    </div>
  );
}
