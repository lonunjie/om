import { useState } from "react";
import type { ConversationId, ConversationTimelineItem, MessageId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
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
 * The chats a message can go to: the other active one-to-one chats of this profile, by the name the person sees. A tap sends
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
  const targets = list.status === "ready" ? list.value.filter((c) => c.id !== sourceConversationId && c.relationship === "active") : [];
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
    <div className="om-conv-view__confirm om-forward" role="group" aria-label={copy.title} aria-busy={busy || list.status === "loading"}>
      <p>{copy.title}</p>
      {list.status === "ready" && targets.length === 0 ? <p>{copy.none}</p> : null}
      <ul className="om-forward__list">
        {targets.map((c) => {
          const name = shownName(c);
          return <li key={c.id}><Button variant="quiet" disabled={busy} aria-label={copy.to(name)} onClick={() => { send(c.id, name); }}>{name}</Button></li>;
        })}
      </ul>
      <span className="om-edit__actions"><Button variant="quiet" onClick={() => { onClose(null); }}>{copy.cancel}</Button></span>
    </div>
  );
}
