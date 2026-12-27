import { useState } from "react";
import { asConversationId, type ConversationId, type ConversationTimelineItem, type MessageId } from "@om/platform-api";
import { groupApiOf } from "../groups/services";
import { Button } from "../shell/primitives/Button";
import { usePanelFocus } from "../shell/primitives/focus";
import type { ConversationCopy } from "./copy";
import { useConversationList } from "./hooks";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";
import { shownName } from "./shownName";

/**
 * A message can be forwarded when it is text alone: a photo, file, voice note, place or sticker would have to be fetched and
 * sealed again for the other chat, which Core does not do yet (it refuses them), and a disappearing or view-once message
 * never outlives its own terms elsewhere. A message still being sent waits.
 */
export const forwardable = (item: ConversationTimelineItem): boolean =>
  item.text.trim() !== "" && (item.retention === undefined || item.retention === "ordinary") && (item.attachments?.length ?? 0) === 0 && item.presentation === undefined;

/**
 * The places a message can go to: the other active chats and groups of this profile, by the name the person sees. A tap sends
 * at once (forwarding is a new message of ours with the text alone, MESSENGER_BASELINE_V1 "Forwarding and provenance").
 */
export function ForwardPicker({ services, sourceConversationId, messageId, copy, onClose }: {
  readonly services: ConversationServices;
  readonly sourceConversationId: ConversationId;
  readonly messageId: MessageId;
  readonly copy: ConversationCopy["forward"];
  /** Closes the list; `said` is the line to announce (sent, or why not), if any. */
  readonly onClose: (said: string | null) => void;
}) {
  const list = useConversationList(services);
  const [busy, setBusy] = useState(false);
  // Focus lands on the first place to send to (or Cancel), so Escape and the keyboard work from the start.
  const panel = usePanelFocus<HTMLDivElement>(".om-forward__list button, .om-edit__actions button");
  // Groups this person may write in are targets too (ADR-0368); Core checks again.
  const groups = groupApiOf(services);
  const rooms = (groups?.list(services.ctx) ?? [])
    .filter((g) => (g.conversationId as string) !== sourceConversationId && groups?.get(services.ctx, g.conversationId)?.canPost !== false)
    .map((g) => ({ id: asConversationId(g.conversationId), name: g.name }));
  const chats = list.status === "ready" ? list.value.filter((c) => c.id !== sourceConversationId && c.relationship === "active").map((c) => ({ id: c.id, name: shownName(c) })) : [];
  const targets = [...chats, ...rooms];
  const send = (to: ConversationId, name: string): void => {
    const r = resolveIntent(services, "forward-message", { sourceConversationId, messageId, conversationId: to });
    if (r.status !== "intent") { onClose(copy.failed); return; }
    setBusy(true);
    const fail = (): void => { setBusy(false); onClose(copy.failed); };
    services.client.dispatch(r.intent).then((h) => firstOutcome(services, h.operationId)).then((o) => {
      if (o.kind === "Rejected") fail(); else { setBusy(false); onClose(copy.done(name)); }
    }, fail);
  };
  return (
    <div ref={panel} className="om-conv-view__confirm om-forward" role="group" aria-label={copy.title} aria-busy={busy || list.status === "loading"}
      onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.preventDefault(); e.stopPropagation(); onClose(null); } }}>
      <p>{copy.title}</p>
      {list.status === "ready" && targets.length === 0 ? <p>{copy.none}</p> : null}
      <ul className="om-forward__list">
        {targets.map(({ id, name }) => <li key={id}><Button variant="quiet" disabled={busy} aria-label={copy.to(name)} onClick={() => { send(id, name); }}>{name}</Button></li>)}
      </ul>
      <span className="om-edit__actions"><Button variant="quiet" onClick={() => { onClose(null); }}>{copy.cancel}</Button></span>
    </div>
  );
}
