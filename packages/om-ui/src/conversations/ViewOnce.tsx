import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ConversationId, ConversationTimelineItem, ViewOnceView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { Sheet } from "../shell/layout/Sheet";
import type { AttachmentCopy } from "./copy";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";

/**
 * A view-once message (ADR-0400). The file is fetched on the press, the message is marked opened in Core, and only then is
 * it shown. Closing drops the only copy this screen holds. The sender sees the label and no file.
 */
export function ViewOnceMessage({ services, conversationId, item, once, copy }: {
  readonly services: ConversationServices;
  readonly conversationId: ConversationId;
  readonly item: Pick<ConversationTimelineItem, "messageId" | "attachments">;
  readonly once: ViewOnceView;
  readonly copy: AttachmentCopy;
}) {
  const t = copy.viewOnce;
  const [shown, setShown] = useState<{ readonly url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const isHere = (): boolean => alive.current; // read afresh after each wait
  useEffect(() => () => { if (shown !== null) URL.revokeObjectURL(shown.url); }, [shown]);
  const file = item.attachments?.[0];
  const api = services.client.attachments;

  const open = async (): Promise<void> => {
    if (api === undefined || file === undefined || busy) return;
    setBusy(true);
    setProblem("");
    try {
      const r = await api.open(services.ctx, item.messageId, file.index);
      // Left while it was fetched: it is not spent on a screen nobody sees.
      if (!isHere()) return;
      if (!r.ok) { setProblem(copy.refusal(r.refusal)); return; }
      const intent = resolveIntent(services, "view-once-open", { conversationId, messageId: item.messageId });
      if (intent.status !== "intent") { setProblem(t.failed); return; }
      const handle = await services.client.dispatch(intent.intent);
      // Shown only once Core has recorded the opening: otherwise it could be opened again.
      if ((await firstOutcome(services, handle.operationId)).kind !== "Committed") { setProblem(t.failed); return; }
      if (alive.current) setShown({ url: URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: file.mediaType })) });
    } catch {
      if (alive.current) setProblem(t.failed);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const label = t[once.media];
  return (
    <div className="om-file om-once" data-opened={once.opened ? "" : undefined}>
      <span className="om-file__icon" aria-hidden="true"><Icon name={once.media === "voice" ? "mic" : "file"} /></span>
      <span className="om-file__meta">
        <span className="om-file__name">{label}</span>
        {once.opened ? <span className="om-file__detail">{t.opened}</span> : null}
      </span>
      {file !== undefined && !once.opened && api !== undefined ? (
        <Button variant="secondary" className="om-file__action" aria-haspopup="dialog" disabled={busy} onClick={() => { void open(); }}>{busy ? copy.downloading : t.open}</Button>
      ) : null}
      <span className="om-file__note" role="status">{problem}</span>
      {shown === null ? null : createPortal(
        // Outside the message: a transform or animation on the message would otherwise hold the sheet inside it, under the top bar.
        <div className="om-photo">
          <Sheet title={label} closeLabel={copy.photo.close} onClose={() => { setShown(null); }}>
            <div className="om-photo__stage">
              {once.media === "photo" ? <img className="om-photo__image" src={shown.url} alt={label} draggable={false} />
                : once.media === "video" ? <video className="om-photo__image" src={shown.url} controls autoPlay playsInline controlsList="nodownload" aria-label={label} />
                  : <audio src={shown.url} controls autoPlay controlsList="nodownload" aria-label={label} />}
            </div>
            <p className="om-photo__note">{t.closing}</p>
          </Sheet>
        </div>,
        document.body,
      )}
    </div>
  );
}
