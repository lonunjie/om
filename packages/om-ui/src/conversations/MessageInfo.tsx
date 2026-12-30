// A message's details (ADR-0395, ADR-UIUX-0025): who wrote it, when, and for one of our own what this device knows of its
// receipts. Nothing is asked for or sent: a receipt's time is when the receipt arrived here, and one that was not recorded is
// said to be so, never guessed.
import { Sheet } from "../shell/layout/Sheet";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";

export interface MessageDetails {
  /** Who wrote it, as this chat names them. */
  readonly from: string;
  readonly sentAt: number;
  readonly edited?: boolean | undefined;
  /** When this device deletes it (a disappearing message). */
  readonly expiresAt?: number | undefined;
  /** For one of our own messages that has gone out in a one-to-one chat. */
  readonly receipts?: { readonly state: string; readonly deliveredAt?: number | undefined; readonly readAt?: number | undefined } | undefined;
}

export function MessageInfoSheet({ details, copy, formatTime, onClose }: {
  readonly details: MessageDetails;
  readonly copy: ConversationCopy["info"];
  readonly formatTime: (ms: number) => string;
  readonly onClose: () => void;
}) {
  const { receipts } = details;
  const time = (at: number | undefined) => at === undefined ? copy.notKept : <time dateTime={new Date(at).toISOString()}>{formatTime(at)}</time>;
  const rows = [{ label: copy.from, value: <bdi>{details.from}</bdi> }, { label: copy.sent, value: time(details.sentAt) }];
  if (receipts?.state === "delivered" || receipts?.state === "read") rows.push({ label: copy.delivered, value: time(receipts.deliveredAt) });
  if (receipts?.state === "read") rows.push({ label: copy.read, value: time(receipts.readAt) });
  if (details.expiresAt !== undefined) rows.push({ label: copy.disappears, value: time(details.expiresAt) });
  return (
    <Sheet title={copy.title} closeLabel={copy.close} onClose={onClose}>
      <dl className="om-msg-info">
        {rows.map((r) => (
          <div key={r.label}>
            <dt>{r.label}</dt>
            <dd>{r.value}</dd>
          </div>
        ))}
      </dl>
      {details.edited === true ? <Text as="p" size="sm" tone="secondary">{copy.edited}</Text> : null}
      {receipts?.deliveredAt === undefined && receipts?.readAt === undefined ? null : <Text as="p" size="sm" tone="secondary">{copy.note}</Text>}
    </Sheet>
  );
}
