// What members shared with a newcomer from before they joined (ADR-0431, GROUP_CHAT_ARCHITECTURE "Group history"). An archive under
// the sharer's name, above the group's own log: only the sharer is proven, so nothing in it can be answered, edited or reacted to.
import type { GroupEarlierView, GroupId } from "@om/platform-api";
import { asConversationId } from "@om/platform-api";
import { MessageAttachments } from "../conversations/Attachments";
import { RichText } from "../conversations/richtext";
import { textWithMentions } from "../conversations/mentions";
import type { ConversationServices } from "../conversations/services";
import { Text } from "../shell/primitives/Text";
import type { GroupsCopy } from "./copy";

export function EarlierMessages({ services, copy, groupId, earlier, who, when, attachmentCopy, onViewPhoto }: {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly groupId: GroupId;
  readonly earlier: readonly GroupEarlierView[];
  /** A member's name; `""` for this person. */
  readonly who: (account: string) => string;
  readonly when: (atMs: number) => string;
  readonly attachmentCopy: Parameters<typeof MessageAttachments>[0]["copy"] | undefined;
  readonly onViewPhoto: Parameters<typeof MessageAttachments>[0]["onViewPhoto"];
}) {
  const c = copy.members.earlier;
  return (
    <>
      {earlier.map((e) => (
        <details key={e.sharedBy} className="om-group-earlier" open>
          <summary>{c.heading(who(e.sharedBy))}</summary>
          <Text as="p" size="sm" tone="secondary">{c.note}</Text>
          <ol>
            {e.messages.map((m) => (
              <li key={m.id}>
                <Text as="p" size="sm" tone="secondary"><bdi>{m.claimedAuthor === "" ? c.someone : who(m.claimedAuthor) || copy.members.you}</bdi> · {when(m.claimedTimeS * 1000)}</Text>
                {m.text === "" ? null : <div className="om-group-text"><RichText doc={textWithMentions(m.text, [], undefined, [])} copy={copy.richText} /></div>}
                {m.attachmentMessageId === undefined || m.attachments === undefined || attachmentCopy === undefined ? null : (
                  <MessageAttachments services={services} conversationId={asConversationId(groupId)} item={{ messageId: m.attachmentMessageId, attachments: m.attachments }} copy={attachmentCopy} onViewPhoto={onViewPhoto} />
                )}
              </li>
            ))}
          </ol>
        </details>
      ))}
    </>
  );
}
