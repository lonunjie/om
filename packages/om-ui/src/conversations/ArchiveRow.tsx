import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import type { ArchiveControl } from "./archive";

export interface ArchiveRowProps {
  readonly archive: ArchiveControl;
  readonly copy: ConversationCopy["contact"]["archive"];
}

/** Contact sheet: archive this chat on this device, or bring it back to the chat list (ADR-0316). */
export function ArchiveRow({ archive, copy }: ArchiveRowProps) {
  return (
    <section className="om-contact__archive" aria-labelledby="om-contact-archive-h">
      <Text as="h3" size="md" weight="bold" id="om-contact-archive-h">{copy.heading}</Text>
      <Text as="p" size="sm" tone="secondary">{copy.hint}</Text>
      {archive.archived ? <Text as="p" role="status">{copy.archivedNow}</Text> : null}
      <div className="om-contact__actions">
        <Button onClick={() => { archive.set(!archive.archived); }}>{archive.archived ? copy.unarchive : copy.archive}</Button>
      </div>
    </section>
  );
}
