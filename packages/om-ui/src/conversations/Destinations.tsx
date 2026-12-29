// The optional destinations (RECONCILED_INTERACTION_MODEL §2; ADR-0159): Calls, People and Files. Each is another view of
// what this device already holds. Showing one as a tab or not changes nothing it can do, and opening one sends nothing.
import { useCallback, useMemo, useState, type ReactNode } from "react";
import type { AttachmentView, CallNotice, ConversationId, ConversationSummary, GroupId, MessageId, PresentationView } from "@om/platform-api";
import { useChangeFeed } from "../groups/hooks";
import { groupApiOf } from "../groups/services";
import { Icon, type IconName } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import { Text } from "../shell/primitives/Text";
import { Avatar, usePhotoSource } from "./Avatar";
import { useUnexpired } from "./disappearing";
import { useTimelines } from "./hooks";
import type { ConversationServices } from "./services";
import { shownName } from "./shownName";
import type { StarredChat } from "./StarredList";

export interface CallsViewCopy {
  readonly missed: string;
  readonly missedSeveral: string;
  readonly missedHeading: string;
  readonly none: string;
  readonly start: string;
  readonly audio: string;
  readonly video: string;
  readonly time: (ms: number) => string;
}

export interface PeopleViewCopy { readonly empty: string }

export interface FilesViewCopy {
  readonly empty: string;
  readonly photo: string;
  readonly video: string;
  readonly audio: string;
  readonly file: string;
  readonly time: (ms: number) => string;
}

/** A contact as a row shows them: the name every list uses, with what tells two of the same name apart. */
export interface Person { readonly contact: ConversationSummary; readonly label: string }

/** By name, the way an address book reads. */
export const byName = (people: readonly Person[]): readonly Person[] => [...people].sort((a, b) => a.label.localeCompare(b.label));

function PersonRow({ person, onOpen, children }: { readonly person: Person; readonly onOpen: (id: ConversationId) => void; readonly children?: ReactNode }) {
  const photoOf = usePhotoSource();
  const { contact, label } = person;
  return (
    <li className="om-dest__row">
      <button type="button" className="om-dest__open" onClick={() => { onOpen(contact.id); }}>
        <Avatar name={shownName(contact)} photo={photoOf(contact.id, contact.photoTag)} />
        <bdi className="om-dest__name">{label}</bdi>
      </button>
      {children}
    </li>
  );
}

export function PeopleView({ people, onOpen, copy }: { readonly people: readonly Person[]; readonly onOpen: (id: ConversationId) => void; readonly copy: PeopleViewCopy }) {
  if (people.length === 0) return <div className="om-page"><Text as="p" tone="secondary">{copy.empty}</Text></div>;
  return <ul className="om-dest__list">{byName(people).map((p) => <PersonRow key={p.contact.id} person={p} onOpen={onOpen} />)}</ul>;
}

/** Missed calls, newest first, then everyone who can be called. Core keeps no record of answered or outgoing calls. */
export function CallsView({ notices, people, onOpen, onCall, copy }: {
  readonly notices: readonly CallNotice[];
  readonly people: readonly Person[];
  readonly onOpen: (id: ConversationId) => void;
  readonly onCall: (contact: ConversationSummary, kind: "audio" | "video") => void;
  readonly copy: CallsViewCopy;
}) {
  const byId = new Map(people.map((p) => [p.contact.id, p]));
  const missed = [...notices].sort((a, b) => b.atMs - a.atMs).flatMap((n) => { const p = byId.get(n.conversationId); return p === undefined ? [] : [{ notice: n, person: p }]; });
  // The same rule the call buttons in a chat use: only a contact Core lets this device call.
  const callable = byName(people.filter((p) => p.contact.allowCalls !== undefined));
  return (
    <>
      {missed.length === 0 ? <div className="om-page"><Text as="p" tone="secondary">{copy.none}</Text></div> : (
        <section aria-labelledby="om-calls-missed-h">
          <div className="om-page om-dest__head"><Text as="h2" size="md" weight="bold" id="om-calls-missed-h">{copy.missedHeading}</Text></div>
          <ul className="om-dest__list">
            {missed.map(({ notice, person }, index) => (
              <li key={`${notice.callSessionId}-${String(index)}`} className="om-dest__row">
                <button type="button" className="om-dest__open" onClick={() => { onOpen(person.contact.id); }}>
                  <span className="om-dest__icon" aria-hidden="true"><Icon name="phone" size={20} /></span>
                  <span className="om-dest__text">
                    <bdi className="om-dest__name">{person.label}</bdi>
                    <span className="om-dest__sub">{notice.folded ? copy.missedSeveral : copy.missed} · <time dateTime={new Date(notice.atMs).toISOString()}>{copy.time(notice.atMs)}</time></span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {callable.length === 0 ? null : (
        <section aria-labelledby="om-calls-start-h">
          <div className="om-page om-dest__head"><Text as="h2" size="md" weight="bold" id="om-calls-start-h">{copy.start}</Text></div>
          <ul className="om-dest__list">
            {callable.map((p) => (
              <PersonRow key={p.contact.id} person={p} onOpen={onOpen}>
                <IconButton label={`${copy.audio}: ${p.label}`} icon={<Icon name="phone" />} onClick={() => { onCall(p.contact, "audio"); }} />
                <IconButton label={`${copy.video}: ${p.label}`} icon={<Icon name="video" />} onClick={() => { onCall(p.contact, "video"); }} />
              </PersonRow>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export interface FileEntry {
  readonly chat: StarredChat;
  readonly message: MessageId;
  readonly key: string;
  readonly name: string | undefined;
  readonly mediaType: string;
  readonly at: number;
  readonly expiresAt?: number;
}

/**
 * The files of one message: not a voice or video message (those are things said, not files), nor the picture inside a link
 * card. A large file sent in pieces is one file.
 */
export function filesOf(attachments: readonly AttachmentView[] | undefined, presentation: PresentationView | undefined): readonly AttachmentView[] {
  if (attachments === undefined) return [];
  if (presentation?.filePieces !== undefined) return attachments.slice(0, 1);
  const skip = new Set([presentation?.voiceNote?.attachmentIndex, presentation?.videoNote?.attachmentIndex, presentation?.linkPreview?.imageAttachmentIndex]);
  return attachments.filter((a) => !skip.has(a.index));
}

const kindOf = (mediaType: string): "photo" | "video" | "audio" | "file" =>
  mediaType.startsWith("image/") ? "photo" : mediaType.startsWith("video/") ? "video" : mediaType.startsWith("audio/") ? "audio" : "file";
const ICON: Readonly<Record<ReturnType<typeof kindOf>, IconName>> = { photo: "eye", video: "play", audio: "play", file: "file" };

/**
 * Photos, videos and files from every chat and group, newest first, read from the chats as they are now. A row opens its
 * message, where the file is viewed or saved as usual; view-once messages are never listed.
 */
export function FilesView({ services, chats, onOpen, copy }: {
  readonly services: ConversationServices;
  readonly chats: readonly StarredChat[];
  readonly onOpen: (chat: ConversationId, message: MessageId) => void;
  readonly copy: FilesViewCopy;
}) {
  const oneToOne = chats.filter((c) => !c.group).map((c) => c.id);
  const timelines = useTimelines(services, oneToOne);
  const groups = groupApiOf(services);
  const [tick, setTick] = useState(0);
  useChangeFeed(groups ?? undefined, services.ctx.profileId, groups !== null, useCallback(() => { setTick((n) => n + 1); }, []));
  const found = useMemo(() => {
    // `tick` is a re-read trigger, not an input.
    // eslint-disable-next-line @typescript-eslint/no-meaningless-void-operator
    void tick;
    const out: FileEntry[] = [];
    const add = (chat: StarredChat, message: MessageId, attachments: readonly AttachmentView[], at: number, expiresAt: number | undefined): void => {
      for (const a of attachments) out.push({ chat, message, key: `${chat.id}\n${message}\n${String(a.index)}`, name: a.filename === undefined || a.filename === "" ? undefined : a.filename, mediaType: a.mediaType, at, ...(expiresAt === undefined ? {} : { expiresAt }) });
    };
    for (const chat of chats) {
      if (chat.group) {
        let messages: ReturnType<NonNullable<typeof groups>["messages"]> = [];
        try { messages = groups?.messages(services.ctx, chat.id as string as GroupId) ?? []; } catch { /* a stale context */ }
        for (const m of messages) {
          if (m.redacted === true || m.viewOnce !== undefined) continue;
          add(chat, m.id as MessageId, filesOf(m.attachments, m.presentation), m.atMs, m.expiresAt);
        }
      } else {
        for (const i of timelines.get(chat.id) ?? []) {
          if (i.viewOnce !== undefined || i.retention === "view_once") continue;
          add(chat, i.messageId, filesOf(i.attachments, i.presentation), i.sentAt, i.expiresAt);
        }
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }, [chats, timelines, groups, services.ctx, tick]);
  const shown = useUnexpired(found);
  const loading = oneToOne.some((id) => !timelines.has(id));
  if (shown.length === 0) return loading ? null : <div className="om-page"><Text as="p" tone="secondary">{copy.empty}</Text></div>;
  return (
    <ul className="om-dest__list">
      {shown.map((f) => (
        <li key={f.key} className="om-dest__row">
          <button type="button" className="om-dest__open" onClick={() => { onOpen(f.chat.id, f.message); }}>
            <span className="om-dest__icon" aria-hidden="true"><Icon name={ICON[kindOf(f.mediaType)]} size={20} /></span>
            <span className="om-dest__text">
              <bdi className="om-dest__name">{f.name ?? copy[kindOf(f.mediaType)]}</bdi>
              <span className="om-dest__sub"><bdi>{f.chat.name}</bdi> · <time dateTime={new Date(f.at).toISOString()}>{copy.time(f.at)}</time></span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
