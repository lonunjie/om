import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import type { OrganizeControl } from "./organize";

export interface OrganizeRowProps {
  readonly organize: OrganizeControl;
  readonly copy: ConversationCopy["contact"]["organize"];
  /** Back to the chat list after marking unread: a chat that stays open is read again. */
  readonly onMarkedUnread: () => void;
}

/** Chat details: pin this chat to the top of the list, or mark it unread, on this device (ADR-0384). */
export function OrganizeRow({ organize, copy, onMarkedUnread }: OrganizeRowProps) {
  return (
    <section className="om-contact__organize" aria-labelledby="om-contact-organize-h">
      <Text as="h3" size="md" weight="bold" id="om-contact-organize-h">{copy.heading}</Text>
      <Text as="p" size="sm" tone="secondary">{copy.hint}</Text>
      <div className="om-contact__actions">
        <Button onClick={() => { organize.setPinned(!organize.pinned); }}>{organize.pinned ? copy.unpin : copy.pin}</Button>
        <Button onClick={() => { organize.setMarkedUnread(true); onMarkedUnread(); }}>{copy.markUnread}</Button>
        {organize.openFolders === undefined ? null : <Button onClick={organize.openFolders}>{copy.folders}</Button>}
      </div>
    </section>
  );
}
