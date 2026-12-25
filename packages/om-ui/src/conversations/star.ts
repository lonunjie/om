// Starred messages on this device (ADR-0385). A star is a pointer to a message (its chat and its id), never a copy of its text:
// the list reads the message as it is now, so one that was deleted, removed or has expired is not there. Nothing is sent to anyone.
import { asConversationId, asMessageId, type ConversationId, type MessageId } from "@om/platform-api";

/** What a chat or a group can do with stars on its messages. */
export interface StarControl {
  readonly has: (messageId: MessageId) => boolean;
  readonly set: (messageId: MessageId, starred: boolean) => void;
}

/** The stored form of one star. */
export const starKey = (chat: ConversationId, message: MessageId): string => `${chat}\n${message}`;
export const readStarKey = (key: string): { readonly chat: ConversationId; readonly message: MessageId } | null => {
  const [chat, message, more] = key.split("\n");
  return chat === undefined || chat === "" || message === undefined || message === "" || more !== undefined ? null : { chat: asConversationId(chat), message: asMessageId(message) };
};
