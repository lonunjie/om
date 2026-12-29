import { useState, type MouseEvent } from "react";
import type { AttachmentRefusal, ConversationId, MessageId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import type { ConversationCopy } from "./copy";
import { ForwardPicker, type ForwardSource } from "./Forward";
import { ReportSheet } from "./Report";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";

/** Messages one selection holds at most. */
export const MAX_SELECTED = 30;

/** While messages are being picked, a tap anywhere on one picks it, and nothing inside it (a link, a photo) opens. */
export const tapToPick = (toggle: () => void) => (e: MouseEvent): void => { e.preventDefault(); e.stopPropagation(); toggle(); };

/** One picked message, and what can be done with it. */
export interface PickedMessage extends ForwardSource { readonly canForward: boolean; readonly canDrop: boolean }

/** The bar under a chat while messages are picked: forward them one after another, delete them from this device, or report them. */
export function SelectionBar({ services, conversationId, picked, refusal, copy, forwardCopy, report, onDeleted, onDone }: {
  readonly services: ConversationServices;
  readonly conversationId: ConversationId;
  /** In the order they appear in the chat. */
  readonly picked: readonly PickedMessage[];
  readonly refusal?: ((refusal: AttachmentRefusal) => string) | undefined;
  readonly copy: ConversationCopy["select"];
  readonly forwardCopy?: ConversationCopy["forward"] | undefined;
  readonly report?: { readonly copy: ConversationCopy["report"]; readonly when: (ms: number) => string } | undefined;
  readonly onDeleted: (ids: readonly MessageId[]) => void;
  /** Leaves the selection; `said` is the line to announce, if any. */
  readonly onDone: (said: string | null) => void;
}) {
  const [asking, setAsking] = useState<"delete" | "forward" | "report" | null>(null);
  const [failed, setFailed] = useState(false);
  const [first, ...more] = picked;
  const drop = (): void => {
    const messageIds = picked.map((p) => p.messageId);
    setAsking(null);
    setFailed(false);
    const r = resolveIntent(services, "delete-for-me", { conversationId, messageIds });
    if (r.status !== "intent") { setFailed(true); return; }
    services.client.dispatch(r.intent).then((h) => firstOutcome(services, h.operationId)).then((o) => {
      if (o.kind === "Rejected") setFailed(true); else { onDeleted(messageIds); onDone(null); }
    }, () => { setFailed(true); });
  };
  return (
    <div className="om-select" role="group" aria-label={copy.count(picked.length)} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (asking === null) onDone(null); else setAsking(null); } }}>
      {failed ? <p role="alert">{copy.failed}</p> : null}
      {asking === "delete" ? (
        <div className="om-conv-view__confirm" role="group" aria-label={copy.confirm(picked.length)}>
          <p>{copy.confirm(picked.length)}</p>
          <span className="om-edit__actions">
            <Button variant="danger" onClick={drop}>{copy.delete}</Button>
            <Button variant="quiet" autoFocus onClick={() => { setAsking(null); }}>{copy.cancel}</Button>
          </span>
        </div>
      ) : asking === "forward" && first !== undefined && forwardCopy !== undefined ? (
        <ForwardPicker services={services} sourceConversationId={conversationId} messageId={first.messageId} files={first.files} {...(first.fileMessageId === undefined ? {} : { fileMessageId: first.fileMessageId })} more={more} {...(refusal === undefined ? {} : { refusal })} copy={forwardCopy} onClose={(said) => { setAsking(null); if (said !== null) onDone(said); }} />
      ) : asking === "report" && report !== undefined ? (
        <ReportSheet services={services} conversationId={conversationId} messageIds={picked.map((p) => p.messageId)} when={report.when} copy={report.copy} onClose={(said) => { setAsking(null); if (said !== null) onDone(said); }} />
      ) : (
        <div className="om-select__bar">
          <span role="status">{copy.count(picked.length)}</span>
          {forwardCopy === undefined ? null : <Button disabled={picked.length === 0 || picked.some((p) => !p.canForward)} onClick={() => { setAsking("forward"); }}>{copy.forward}</Button>}
          {report === undefined ? null : <Button disabled={picked.length === 0} onClick={() => { setAsking("report"); }}>{report.copy.action}</Button>}
          <Button disabled={picked.length === 0 || picked.some((p) => !p.canDrop)} onClick={() => { setAsking("delete"); }}>{copy.delete}</Button>
          <Button variant="quiet" onClick={() => { onDone(null); }}>{copy.cancel}</Button>
        </div>
      )}
    </div>
  );
}
