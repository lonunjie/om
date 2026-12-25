// What this device knows about one of our own messages (ADR-0395). Nothing is asked for or sent: a receipt's time is when the
// receipt arrived here, and one that was not recorded is said to be so, never guessed.
import type { ConversationTimelineItem } from "@om/platform-api";
import { Sheet } from "../shell/layout/Sheet";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";

export function MessageInfoSheet({ item, copy, onClose }: {
  readonly item: ConversationTimelineItem & { readonly direction: "outgoing" };
  readonly copy: ConversationCopy;
  readonly onClose: () => void;
}) {
  const state = item.delivery.state;
  const rows: { readonly label: string; readonly at: number | undefined }[] = [{ label: copy.info.sent, at: item.sentAt }];
  if (state === "delivered" || state === "read") rows.push({ label: copy.info.delivered, at: item.deliveredAt });
  if (state === "read") rows.push({ label: copy.info.read, at: item.readAt });
  return (
    <Sheet title={copy.info.title} closeLabel={copy.info.close} onClose={onClose}>
      <dl className="om-msg-info">
        {rows.map((r) => (
          <div key={r.label}>
            <dt>{r.label}</dt>
            <dd>{r.at === undefined ? copy.info.notKept : <time dateTime={new Date(r.at).toISOString()}>{copy.view.formatTime(r.at)}</time>}</dd>
          </div>
        ))}
      </dl>
      {item.deliveredAt === undefined && item.readAt === undefined ? null : <Text as="p" size="sm" tone="secondary">{copy.info.note}</Text>}
    </Sheet>
  );
}
