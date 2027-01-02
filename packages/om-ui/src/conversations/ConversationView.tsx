import { textWithMentions } from "./mentions";
import { DayLine, sameDay, UnreadLine, useFirstUnread } from "./dividers";
import { Fragment, useContext, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { ConversationId, ConversationSummary, ConversationTimelineItem, MessageId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import { Text } from "../shell/primitives/Text";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";
import type { ConversationCopy } from "./copy";
import { Avatar, usePhotoSource } from "./Avatar";
import { BlockRow, ContactDetail } from "./ContactDetail";
import type { MuteControl } from "./mute";
import type { ArchiveControl } from "./archive";
import type { OrganizeControl } from "./organize";
import type { WallpaperControl } from "./wallpaper";
import type { StarControl } from "./star";
import { shownName } from "./shownName";
import { JumpToNewest, useStickToEnd } from "./stickToEnd";
import { PresenceStatus } from "./Presence";
import { TypingIndicator } from "./TypingIndicator";
import { PatternAvatar } from "../groups/PatternAvatar";
import type { SameName } from "../groups/sameName";
import { contactsLine, type SameNameCopy } from "./nameCues";
import { ExpressiveAsset } from "../expressive/Asset";
import { ExpressivePickerSheet } from "../expressive/Picker";
import type { ExpressiveSurface } from "../expressive/host";
import { MessageAttachments } from "./Attachments";
import { DeliveryIndicator, RETRYABLE_REASONS, deliveryOf, isSettled } from "./delivery";
import { useConversationView } from "./hooks";
import { DeleteConfirm, EditForm, Quote, ReactionChips, ReactionControl, gistOf } from "./chatContext";
import { isFresh } from "./fresh";
import { ForwardPicker, forwardable } from "./Forward";
import { ReportSheet } from "./Report";
import { MAX_SELECTED, SelectionBar, tapToPick } from "./Selection";
import { PhotoViewer, photosOf } from "./PhotoViewer";
import { PeerRecovery } from "./PeerRecovery";
import { TouchBubble, useTouchScreen, type MessageAction, type MessageMenuOrigin } from "./touchActions";
import { MessageMenu } from "./MessageMenu";
import { asksEditLast, keyHint, useMessageKeys, type MessageCommand } from "./messageKeys";
import { EmojiSheet } from "./EmojiSheet";
import { EmojiUseContext } from "./emojiUse";
import { useToast } from "../shell/layout/Toast";
import { MessageInfoSheet } from "./MessageInfo";
import { timerChangeAt, useUnexpired } from "./disappearing";

const NO_ITEMS: readonly ConversationTimelineItem[] = [];
import { SecurityNotices } from "./notices";
import type { RecoveryContactCopy } from "../recovery/copy";
import { RichText, plainTextToRichText } from "./richtext";
import { emojiOnly } from "./emojiUse";
import { isFormatted, plainOf } from "./markup";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";
import "./conversations.css";

/** What the composer needs to quote a message: its id and the bounded start of its text (read from the timeline, never from the wire). */
export interface ReplyTarget {
  readonly messageId: MessageId;
  readonly preview: string;
  readonly hasAttachment: boolean;
  /** The original is our own message. */
  readonly outgoing: boolean;
  /** Who wrote the original, already as the screen shows them (a group names the person; a chat knows it already). */
  readonly who?: string;
}

export interface ConversationViewProps {
  readonly services: ConversationServices;
  readonly conversationId: ConversationId;
  readonly copy: ConversationCopy;
  /** Words for a contact's recovery of their account (ADR-0190). Without it nothing is said here, but Core still refuses to send to them. */
  readonly recoveryCopy?: RecoveryContactCopy;
  /** Supplies the RichTextV1 document (untrusted) for an item; defaults to its plain text as paragraphs. */
  readonly richTextFor?: (item: ConversationTimelineItem) => unknown;
  readonly expressive?: ExpressiveSurface | undefined;
  /** Slot below the timeline, normally the Composer. */
  readonly footer?: ReactNode;
  readonly callActions?: ((contact: ConversationSummary) => ReactNode) | undefined;
  /** This chat's calls, shown among the messages by time (ADR-0432). */
  readonly calls?: readonly { readonly key: string; readonly at: number; readonly line: ReactNode }[] | undefined;
  /** Told after "Clear chat" went through. */
  readonly onChatCleared?: (() => void) | undefined;
  /** With it the header shows a Back control (compact screens, where the conversation replaces the list). */
  readonly onBack?: () => void;
  /** A message to bring into view and mark briefly (a search hit). Ignored if the message is not in this conversation. */
  readonly focusMessageId?: MessageId | undefined;
  /** This contact's place among contacts who show the same name or one that looks alike, and the words for it (ADR-0197). Null or missing: no cue. */
  readonly sameName?: SameName | null;
  readonly sameNameCopy?: SameNameCopy;
  /** Starts a reply to a message (the composer owns the quote chip). Without it no Reply control is offered. */
  readonly onReply?: (target: ReplyTarget) => void;
  /** The message a reply is being written to, marked in the timeline. */
  readonly replyingTo?: MessageId | null;
  /** The message being answered is no longer here (deleted or expired): Core would refuse the reply, so it ends and the words stay. */
  readonly onReplyGone?: () => void;
  /** Mute this chat on this device (ADR-0311), offered in the contact sheet; a muted chat shows a quiet mark in the header. */
  readonly mute?: MuteControl | undefined;
  /** Archive this chat on this device (ADR-0316), offered in the contact sheet. */
  readonly archive?: ArchiveControl | undefined;
  /** Pin and mark unread on this device (ADR-0384), offered in the chat's details. */
  readonly organize?: OrganizeControl | undefined;
  /** This chat's wallpaper, set from its details (ADR-0394). */
  readonly wallpaper?: WallpaperControl | undefined;
  /** Stars messages on this device (ADR-0385). Without it no star is offered. */
  readonly stars?: StarControl | undefined;
  /** Puts a message's text on the clipboard, at the person's request. Without it the touch menu offers no copy. */
  readonly onCopyText?: ((text: string) => Promise<boolean>) | undefined;
  /** How far this chat had been read when it was opened; what is theirs and newer is under an "unread" line. */
  readonly readUpTo?: number | undefined;
}

/** Messages from one person within this gap read as one run: the time (and the tail of the bubble) is shown once. */
const RUN_GAP_MS = 5 * 60 * 1000;

/** A short spoken name for a message, so "Reply" says which one. */
const messageGist = (item: ConversationTimelineItem, copy: ConversationCopy): string => gistOf(item.text, copy.reply.attachment);

export function ConversationView({ services, conversationId, copy, recoveryCopy, richTextFor, expressive: surface, footer, callActions, calls, onChatCleared, onBack, focusMessageId, sameName, sameNameCopy, onReply, replyingTo, onReplyGone, mute, archive, organize, wallpaper, stars, onCopyText, readUpTo }: ConversationViewProps) {
  const photoOf = usePhotoSource();
  const state = useConversationView(services, conversationId);
  const expressive = services.client.expressive?.available() === true ? surface : undefined;
  const retrying = useRef(new Set<MessageId>());
  const [, rerender] = useState(0);
  const [contactOpen, setContactOpen] = useState(false);
  const [customReaction, setCustomReaction] = useState<MessageId | null>(null);
  const [receivedPack, setReceivedPack] = useState<{ messageId: MessageId; index: number; sender: string } | null>(null);
  const [picking, setPicking] = useState<MessageId | null>(null);
  const [reactFailed, setReactFailed] = useState(false);
  const [editing, setEditing] = useState<{ readonly id: MessageId; readonly text: string } | null>(null);
  const [deleting, setDeleting] = useState<MessageId | null>(null);
  /** Picked messages while several are being chosen; `null` outside that. */
  const [selected, setSelected] = useState<ReadonlySet<MessageId> | null>(null);
  const [reporting, setReporting] = useState<MessageId | null>(null);
  const [changeFailed, setChangeFailed] = useState<string | null>(null);
  // A screen that cannot hover keeps the row's buttons for screen readers, and its picker offers any emoji.
  const touch = useTouchScreen();
  // A message's actions also open from the message itself; this is the one whose menu is open.
  const toast = useToast();
  const [actionsFor, setActionsFor] = useState<{ readonly id: MessageId; readonly origin: MessageMenuOrigin } | null>(null);
  const [anyEmojiFor, setAnyEmojiFor] = useState<MessageId | null>(null);
  const emojiUse = useContext(EmojiUseContext);
  const [infoFor, setInfoFor] = useState<MessageId | null>(null);
  const [viewing, setViewing] = useState<{ readonly messageId: MessageId; readonly index: number } | null>(null);
  // Forward: the message whose chat list is open, and the one line said after (sent, copied, or not).
  const [forwarding, setForwarding] = useState<MessageId | null>(null);
  const [forwardSaid, setForwardSaid] = useState<string | null>(null);
  const fullTimeline = state.status === "loading" || state.status === "failed" ? null : state.value.view.timeline;
  // A disappearing message leaves the screen the moment it expires (ADR-0318), before Core's next batch deletes it.
  const unexpired = useUnexpired(fullTimeline ?? NO_ITEMS);
  const timeline = fullTimeline === null ? null : unexpired;
  const count = timeline?.length ?? -1;
  const newest = timeline?.[timeline.length - 1];
  const newestOutgoing = newest?.direction === "outgoing";
  const firstUnread = useFirstUnread(readUpTo, timeline, (i) => (i.direction === "incoming" ? i.sentAt : null), (i) => i.messageId);
  const stick = useStickToEnd(count, newestOutgoing);
  const replyGone = replyingTo != null && timeline !== null && !timeline.some((i) => i.messageId === replyingTo);
  useEffect(() => { if (replyGone) onReplyGone?.(); }, [replyGone]);

  // A search hit opens the chat at the exact message: scroll it to the middle, mark it for a moment (no motion if reduced), once per target.
  const [marked, setMarked] = useState<MessageId | null>(null);
  const shownFocus = useRef<MessageId | null>(null);
  const hasFocus = focusMessageId !== undefined && timeline !== null && timeline.some((i) => i.messageId === focusMessageId);
  useEffect(() => {
    if (focusMessageId === undefined) { shownFocus.current = null; return; }
    if (!hasFocus || shownFocus.current === focusMessageId) return;
    shownFocus.current = focusMessageId;
    const el = document.getElementById(`om-msg-${focusMessageId}`);
    if (el === null) return;
    const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
    setMarked(focusMessageId);
    const t = setTimeout(() => { setMarked(null); }, 2400);
    return () => { clearTimeout(t); setMarked(null); };
  }, [focusMessageId, hasFocus]);

  /** A change to `id` went through: its own box closes, not one opened on another message since. */
  const done = (id: MessageId): void => { setEditing((e) => (e?.id === id ? null : e)); setDeleting((d) => (d === id ? null : d)); };

  /** Edit or delete one of our own messages. A refusal is said once; the message stays as it was. */
  const change = (actionId: "edit-message" | "delete-message", messageId: MessageId, text: string | null, failed: string): void => {
    const r = resolveIntent(services, actionId, { conversationId, messageId, ...(text === null ? {} : { text }) });
    if (r.status !== "intent") { setChangeFailed(failed); return; }
    setChangeFailed(null);
    const fail = (): void => { setChangeFailed(failed); };
    services.client.dispatch(r.intent).then((h) => firstOutcome(services, h.operationId)).then((o) => {
      // Waiting on the person is not done either: the box stays, with the new words in it.
      if (o.kind === "Rejected" || o.kind === "NeedsUserAction") fail(); else done(messageId);
    }, fail);
  };

  /** Delete for me: from this device only. */
  const drop = (messageId: MessageId): void => {
    const r = resolveIntent(services, "delete-for-me", { conversationId, messageIds: [messageId] });
    if (r.status !== "intent") { setChangeFailed(copy.change.deleteFailed); return; }
    setChangeFailed(null);
    const fail = (): void => { setChangeFailed(copy.change.deleteFailed); };
    services.client.dispatch(r.intent).then((h) => firstOutcome(services, h.operationId)).then((o) => {
      if (o.kind === "Rejected") fail(); else { done(messageId); stars?.set(messageId, false); }
    }, fail);
  };

  /** Set or remove our reaction on a message. A refusal is said once, plainly; the chip simply does not change. */
  const react = (messageId: MessageId, reaction: string, present: boolean): void => {
    const r = resolveIntent(services, "react-message", { conversationId, messageId, reaction, present });
    if (r.status !== "intent") return;
    if (present) emojiUse?.record(reaction);
    setReactFailed(false);
    setPicking(null);
    const fail = (): void => { setReactFailed(true); };
    services.client.dispatch(r.intent).then((h) => firstOutcome(services, h.operationId)).then((o) => { if (o.kind === "Rejected") fail(); }, fail);
  };

  /** Tap the quoted block: scroll to the original and mark it for a moment (nothing moves if reduced motion is asked for). */
  const jumpTo = (target: MessageId): void => {
    const el = document.getElementById(`om-msg-${target}`);
    if (el === null) return;
    const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
    setMarked(target);
    setTimeout(() => { setMarked((m) => (m === target ? null : m)); }, 2400);
  };

  // Set on each render that has a timeline: the keys need what each message offers.
  const onCommand = useRef<(id: string, command: MessageCommand, item: HTMLElement) => boolean>(() => false);
  const keys = useMessageKeys((id, command, item) => onCommand.current(id, command, item));

  if (state.status === "loading") return <div className="om-conv-view" aria-busy="true" />;
  if (state.status === "failed") return <div className="om-conv-view"><p role="alert">{copy.view.loadFailed}</p></div>;
  const { view: fullView, ops } = state.value;
  const view = timeline === null || timeline === fullView.timeline ? fullView : { ...fullView, timeline };
  // A call goes before the first message sent after it.
  const callsBetween = (after: number | undefined, upTo: number | undefined): ReactNode => calls?.filter((c) => (after === undefined || c.at > after) && (upTo === undefined || c.at <= upTo))
    .map((c) => <li key={c.key} className="om-conv-view__call">{c.line}</li>);
  const cue = sameName ?? null;

  const retry = (messageId: MessageId): void => {
    if (retrying.current.has(messageId)) return;
    const r = resolveIntent(services, "retry-message", { messageId });
    if (r.status !== "intent") return;
    retrying.current.add(messageId);
    rerender((n) => n + 1);
    // Same logical message only: the intent carries the MessageId, never new text.
    const done = (): void => { retrying.current.delete(messageId); rerender((n) => n + 1); };
    services.client.dispatch(r.intent).then(done, done);
  };

  /** What can be done with one message, the same for its buttons and for the touch menu. */
  const offered = (item: ConversationTimelineItem) => {
    const delivery = item.direction === "outgoing" ? deliveryOf(item.delivery, item.readOnly === true ? undefined : ops.get(item.operationId)) : null;
    const settled = delivery === null || isSettled(delivery);
    const live = item.readOnly !== true && view.summary.relationship === "active";
    const canDelete = item.direction === "outgoing" && live && settled;
    const moved = item.presentation?.liveLocation;
    return {
      // Delete for me: any message but one still on its way out, or a live location still being shared (Core refuses both).
      canDrop: (delivery === null || (delivery.kind !== "pending" && delivery.kind !== "pending_network" && delivery.kind !== "pending_reconciliation" && delivery.kind !== "waiting_for_peer_recovery"))
        && !(item.direction === "outgoing" && moved?.point !== undefined && moved.until > Date.now()),
      canReact: live && settled,
      canReply: onReply !== undefined && live && settled,
      // Core forwards only what a chat itself holds: not history kept beside it, such as a restored backup (ADR-0438).
      canForward: item.readOnly !== true && forwardable(item) && settled,
      canDelete,
      // Every message (ADR-UIUX-0026); ours once it has gone out, since before that there is no sent time to tell.
      canInfo: delivery !== null ? isSettled(delivery) : true,
      canStar: stars !== undefined && item.retention !== "view_once",
      // Words are never added to a shared place or card, or to a view-once message (ADR-0400).
      canEdit: canDelete && item.byAgent !== true && item.viewOnce === undefined && item.presentation?.liveLocation === undefined && item.presentation?.locationCard === undefined && item.presentation?.contactCard === undefined,
      canCopy: onCopyText !== undefined && item.text.trim() !== "" && item.retention !== "view_once",
    };
  };
  const select = (id?: MessageId): void => {
    setEditing(null); setDeleting(null); setForwarding(null); setPicking(null);
    setSelected(new Set(id === undefined ? [] : [id]));
  };
  const toggle = (id: MessageId): void => {
    setSelected((now) => {
      if (now === null) return now;
      const next = new Set(now);
      if (!next.delete(id) && next.size < MAX_SELECTED) next.add(id);
      return next;
    });
  };
  const reply = (item: ConversationTimelineItem): void => {
    onReply?.({ messageId: item.messageId, preview: Array.from(plainOf(item.text)).slice(0, 140).join(""), hasAttachment: (item.attachments?.length ?? 0) > 0, outgoing: item.direction === "outgoing" });
  };
  const copyText = (text: string): void => {
    setForwardSaid(null);
    const failed = (): void => { setForwardSaid(copy.messageActions.copyFailed); };
    onCopyText?.(text).then((ok) => {
      if (!ok) failed(); else if (toast === null) setForwardSaid(copy.messageActions.copied); else toast.show(copy.messageActions.copied);
    }, failed);
  };
  const keepFiles = (id: MessageId, count: number): void => {
    setForwardSaid(null);
    const said = (ok: boolean): void => {
      const line = ok ? copy.messageActions.kept : copy.messageActions.keepFailed;
      if (toast === null) setForwardSaid(line); else toast.show(line);
    };
    void services.keepFile?.keep(id, count).then(said, () => { said(false); });
  };
  const menuItem = actionsFor === null ? undefined : view.timeline.find((i) => i.messageId === actionsFor.id);
  const infoItem = infoFor === null ? undefined : view.timeline.find((i) => i.messageId === infoFor);
  const isMine = (item: ConversationTimelineItem, key: string): boolean => item.reactions?.some((r) => r.key === key && r.mine) ?? false;
  const anyEmojiItem = anyEmojiFor === null ? undefined : view.timeline.find((i) => i.messageId === anyEmojiFor);
  const menu = (item: ConversationTimelineItem, origin: MessageMenuOrigin) => {
    const can = offered(item);
    const id = item.messageId;
    const actions: MessageAction[] = [];
    if (can.canReply) actions.push({ key: "reply", label: copy.reply.action, icon: "reply", hint: keyHint("reply"), run: () => { reply(item); } });
    if (can.canForward) actions.push({ key: "forward", label: copy.forward.action, icon: "forward", hint: keyHint("forward"), run: () => { setForwardSaid(null); setForwarding(id); } });
    if (can.canStar) { const on = stars?.has(id) === true; actions.push({ key: "star", label: on ? copy.star.unstar : copy.star.star, icon: on ? "starred" : "star", run: () => { stars?.set(id, !on); } }); }
    if (can.canCopy) actions.push({ key: "copy", label: copy.messageActions.copyText, icon: "copy", hint: keyHint("copy"), run: () => { copyText(item.text); } });
    // Never for view-once or disappearing content (ADR-0419 decision 7); Core refuses those too.
    const files = item.attachments?.length ?? 0;
    if (files > 0 && item.viewOnce === undefined && item.retention !== "view_once" && services.keepFile?.on() === true) actions.push({ key: "keep", label: copy.messageActions.keep, icon: "archive", run: () => { keepFiles(id, files); } });
    if (can.canEdit) actions.push({ key: "edit", label: copy.change.edit, icon: "edit", hint: keyHint("edit"), run: () => { setDeleting(null); setEditing({ id, text: item.text }); } });
    if (can.canInfo) actions.push({ key: "info", label: copy.info.action, icon: "info", hint: keyHint("info"), run: () => { setInfoFor(id); } });
    actions.push({ key: "select", label: copy.select.action, icon: "check", run: () => { select(id); } });
    // Their messages only, and never a view-once one (Core leaves it out too).
    if (item.direction === "incoming" && item.fromBackup !== true && item.viewOnce === undefined && item.retention !== "view_once") actions.push({ key: "report", label: copy.report.action, icon: "shield", run: () => { setForwardSaid(null); setReporting(id); } });
    if (can.canDrop) actions.push({ key: "delete", label: copy.change.delete, icon: "trash", hint: keyHint("delete"), run: () => { setEditing(null); setDeleting(id); } });
    return (
      <MessageMenu title={copy.messageActions.title} closeLabel={copy.messageActions.close} onClose={() => { setActionsFor(null); }} actions={actions}
        origin={origin} direction={item.direction} version={`${String(item.edited === true)}\n${item.text}`}
        select={can.canCopy ? { copyLabel: copy.messageActions.copySelected, allLabel: copy.messageActions.selectAll, onCopy: copyText } : undefined}
        react={!can.canReact ? undefined : {
          copy: copy.react, onPick: (key, present) => { react(id, key, present); },
          isMine: (key) => isMine(item, key),
          more: expressive === undefined ? undefined : <Button variant="quiet" aria-haspopup="dialog" onClick={() => { setActionsFor(null); setCustomReaction(id); }}>{expressive.copy.reactions}</Button>,
        }} />
    );
  };

  onCommand.current = (id, command, row) => {
    const item = view.timeline.find((i) => i.messageId === id);
    if (item === undefined) return false;
    if (selected !== null) { if (command !== "menu") return false; toggle(item.messageId); return true; }
    const can = offered(item);
    switch (command) {
      case "menu": {
        const element = row.querySelector<HTMLElement>(".om-conv-view__bubble");
        if (element === null || editing?.id === item.messageId) return false;
        setActionsFor({ id: item.messageId, origin: { element, point: null, via: "keys" } });
        return true;
      }
      case "reply": if (can.canReply) reply(item); return can.canReply;
      case "forward": if (can.canForward) { setForwardSaid(null); setForwarding(item.messageId); } return can.canForward;
      case "edit": if (can.canEdit) { setDeleting(null); setEditing({ id: item.messageId, text: item.text }); } return can.canEdit;
      case "info": if (can.canInfo) setInfoFor(item.messageId); return can.canInfo;
      case "delete": if (can.canDrop) { setEditing(null); setDeleting(item.messageId); } return can.canDrop;
      case "copy": if (can.canCopy) copyText(item.text); return can.canCopy;
    }
  };
  const editLast = (e: KeyboardEvent<HTMLElement>): void => {
    if (selected !== null || editing !== null || !asksEditLast(e)) return;
    const last = view.timeline.findLast((i) => i.direction === "outgoing" && offered(i).canEdit);
    if (last === undefined) return;
    e.preventDefault();
    setDeleting(null);
    setEditing({ id: last.messageId, text: last.text });
  };

  const tabIndexOf = keys.tabStop(view.timeline.map((i) => i.messageId));

  return (
    <section className="om-conv-view" aria-label={shownName(view.summary)} onKeyDown={editLast}>
      <header className="om-conv-view__header">
        {onBack ? <IconButton className="om-conv-view__back" label={copy.view.back} icon={<Icon name="back" />} onClick={onBack} /> : null}
        {cue === null ? <Avatar name={shownName(view.summary)} photo={photoOf(conversationId, view.summary.photoTag)} /> : <PatternAvatar seed={conversationId} />}
        <div className="om-conv-view__who">
          <Text as="h2" size="lg" weight="bold"><button type="button" className="om-conv-view__name" title={copy.contact.open(shownName(view.summary))} onClick={() => { setContactOpen(true); }}>{cue === null || sameNameCopy === undefined ? shownName(view.summary) : <bdi>{sameNameCopy.of(shownName(view.summary), cue.index, cue.of)}</bdi>}</button></Text>
          {cue === null || sameNameCopy === undefined ? null : <Text as="p" size="sm" tone="secondary" className="om-conv-view__samename" data-samename={cue.kind}><bdi>{contactsLine(sameNameCopy, cue)}</bdi></Text>}
          {view.summary.nickname === undefined ? null : <Text as="p" size="sm" tone="secondary" className="om-conv-view__original"><bdi>{view.summary.displayName}</bdi></Text>}
          {services.presence === undefined ? null : <PresenceStatus service={services.presence} conversationId={conversationId} copy={copy.presence} />}
        </div>
        {callActions?.(view.summary)}
        <IconButton className="om-conv-view__contact" label={copy.contact.open(shownName(view.summary))} icon={<Icon name="user" />} onClick={() => { setContactOpen(true); }} />
      </header>
      {view.summary.joinedByInvite !== true || view.summary.blocked === true || view.timeline.some((i) => i.direction === "outgoing" && i.fromBackup !== true) ? null : (
        <div className="om-conv-view__joined">
          <p className="om-conv-view__relationship" role="status">{copy.joinedByInvite(shownName(view.summary))}</p>
          <BlockRow services={services} summary={view.summary} copy={copy.contact.block} bare />
        </div>
      )}
      {view.summary.relationship === "active" && view.summary.blocked !== true && view.summary.closed !== true && view.summary.notices.length === 0 && (view.summary.peerRecovery === undefined || recoveryCopy === undefined) ? null : (
        <div className="om-conv-view__notes">
          {view.summary.peerRecovery !== undefined && recoveryCopy !== undefined
            ? <PeerRecovery services={services} conversationId={conversationId} name={shownName(view.summary)} recovery={view.summary.peerRecovery} copy={recoveryCopy} />
            : null}
          {view.summary.blocked === true ? <p className="om-conv-view__relationship" role="status" data-blocked="true">{copy.contact.block.blockedNow}</p> : null}
          {view.summary.closed === true ? <p className="om-conv-view__relationship" role="status" data-closed="true">{copy.closed(shownName(view.summary))}</p> : null}
          {view.summary.relationship === "active" ? null : <p className="om-conv-view__relationship" role="status" data-relationship={view.summary.relationship}>{copy.relationship[view.summary.relationship]}</p>}
          <SecurityNotices notices={view.summary.notices} copy={copy.notices} />
        </div>
      )}
      {changeFailed === null ? null : <p className="om-conv-view__relationship" role="status">{changeFailed}</p>}
      {forwardSaid === null ? null : <p className="om-conv-view__relationship" role="status">{forwardSaid}</p>}
      {view.summary.disappearAfterS === undefined || view.summary.disappearAfterS === 0 ? null : <p className="om-conv-view__relationship" data-disappearing="">{copy.contact.disappearing.on(view.summary.disappearAfterS)}</p>}
      {reactFailed ? <p className="om-conv-view__relationship" role="status">{copy.react.failed}</p> : null}
      <div role="log" aria-label={copy.view.label} className="om-conv-view__log">
        {view.timeline.length === 0 && (calls?.length ?? 0) === 0 ? <p className="om-conv-view__empty">{copy.view.empty}</p> : (
          <ol className="om-conv-view__timeline" {...keys.listProps}>
            {view.timeline.map((item, i) => {
              const outgoing = item.direction === "outgoing";
              const editable = item.readOnly !== true && view.summary.relationship === "active";
              const delivery = item.direction === "outgoing" ? deliveryOf(item.delivery, item.readOnly === true ? undefined : ops.get(item.operationId)) : null;
              const prev = view.timeline[i - 1];
              const next = view.timeline[i + 1];
              // Backup history above a live chat (ADR-0438) is set apart. A chat that is only a restored copy says so once, above.
              const saved = item.fromBackup === true && view.summary.relationship !== "restored";
              const edge = (other: ConversationTimelineItem) => (other.fromBackup === true) !== (item.fromBackup === true);
              const joinsPrev = prev !== undefined && !edge(prev) && prev.direction === item.direction && item.sentAt - prev.sentAt < RUN_GAP_MS;
              const lastOfRun = next === undefined || edge(next) || next.direction !== item.direction || next.sentAt - item.sentAt >= RUN_GAP_MS;
              // A message that is not settled (sending, waiting, refused) always says so, even in the middle of a run.
              const unsettled = delivery !== null && !isSettled(delivery);
              const timerChange = timerChangeAt(view.timeline, i);
              const { canReact, canEdit, canDelete, canDrop, canReply, canForward, canCopy, canStar, canInfo } = offered(item);
              const starred = canStar && stars?.has(item.messageId) === true;
              const gestures = selected === null && editing?.id !== item.messageId && (canReact || canDrop || canReply || canForward || canCopy || canStar || canInfo);
              return (
                <Fragment key={item.messageId}>
                {callsBetween(prev?.sentAt, item.sentAt)}
                <li id={`om-msg-${item.messageId}`} data-message={item.messageId} tabIndex={tabIndexOf(item.messageId)} className="om-conv-view__item" data-found={marked === item.messageId ? "true" : undefined} data-selecting={selected === null ? undefined : ""} data-direction={item.direction} data-fresh={outgoing && isFresh(item.sentAt) ? "true" : undefined} data-joined={joinsPrev ? "true" : undefined} data-last={lastOfRun ? "true" : undefined} data-from-backup={saved ? "true" : undefined}>
                  {saved && (prev === undefined || edge(prev)) ? <p className="om-conv-view__backup">{copy.view.backupStart}</p> : null}
                  {prev?.fromBackup === true && item.fromBackup !== true ? <p className="om-conv-view__backup">{copy.view.backupEnd}</p> : null}
                  {prev !== undefined && sameDay(prev.sentAt, item.sentAt) ? null : <DayLine label={copy.view.day(item.sentAt)} />}
                  {firstUnread === item.messageId ? <UnreadLine label={copy.view.unread} /> : null}
                  {timerChange === null ? null : <p className="om-conv-view__timer-change" data-timer={timerChange}>{copy.contact.disappearing.changed(timerChange)}</p>}
                  <VisuallyHidden>{outgoing ? copy.view.outgoing : copy.view.incoming}</VisuallyHidden>
                  <div className="om-conv-view__row">
                  {selected === null ? null : <label className="om-conv-view__pick"><input type="checkbox" checked={selected.has(item.messageId)} aria-label={copy.select.message(messageGist(item, copy))} onChange={() => { toggle(item.messageId); }} /></label>}
                  <TouchBubble className="om-conv-view__bubble" data-state={delivery?.kind} data-emoji-only={editing?.id !== item.messageId && item.reply === undefined && item.presentation === undefined && item.viewOnce === undefined && (item.attachments?.length ?? 0) === 0 && richTextFor?.(item) === undefined && emojiOnly(item.text) ? "true" : undefined} data-expressive-only={expressive !== undefined && item.reply === undefined && item.attachments?.length === 1 && item.attachments[0]?.mediaType === "image/webp" ? "" : undefined}
                    onClickCapture={selected === null ? undefined : tapToPick(() => { toggle(item.messageId); })}
                    onOpenActions={gestures ? (origin) => { setActionsFor({ id: item.messageId, origin }); } : undefined} onSwipeReply={gestures && canReply ? () => { reply(item); } : undefined}
                    onSwipeDetails={gestures && canInfo ? () => { setInfoFor(item.messageId); } : undefined}>
                    {item.presentation?.forwarded === true ? <span className="om-conv-view__forwarded">{item.presentation.forwardedFrom === undefined ? copy.view.forwarded : <>{copy.view.forwardedFrom} <bdi>{item.presentation.forwardedFrom}</bdi></>}</span> : null}
                    {item.reply === undefined ? null : <Quote reply={item.reply} name={shownName(view.summary)} copy={copy.reply} onJump={jumpTo} />}
                    {editable && editing?.id === item.messageId ? (
                      <EditForm copy={copy.change} text={editing.text} onChange={(next) => { setEditing({ id: item.messageId, text: next }); }} onSave={() => { if (editing.text === item.text) setEditing(null); else change("edit-message", item.messageId, editing.text, copy.change.editFailed); }} onCancel={() => { setEditing(null); }} />
                    ) : item.presentation?.contactCard !== undefined || item.presentation?.liveLocation !== undefined ? null /* the card below says it; the line is for apps without cards (ADR-0401, ADR-0405) */
                    // Words are never empty on their own: this is a file, photo or voice message whose history came here without it.
                    : item.text === "" && (item.attachments?.length ?? 0) === 0 && item.presentation === undefined && item.viewOnce === undefined ? <p className="om-conv-view__original">{copy.view.notHere}</p>
                    : <RichText doc={richTextFor?.(item) ?? ((item.mentions === undefined || item.mentions.length === 0) && item.lists === undefined && !isFormatted(item.text) ? plainTextToRichText(item.text) : textWithMentions(item.text, item.mentions ?? [], undefined, item.lists))} copy={copy.richText}
                      emoji={expressive === undefined ? undefined : (index, fallback, interactive) => <ExpressiveAsset interactive={interactive} key={`${item.text}:${String(index)}`} services={services} surface={expressive} messageId={item.messageId} source={{ kind: "inline", index }} size="inline" fallback={<bdi>{fallback}</bdi>} />}
                    />}
                    <MessageAttachments services={services} item={item} outgoing={item.direction === "outgoing"} conversationId={conversationId} cardCopy={copy.contactCard} copy={copy.attachments} onViewPhoto={(messageId, index) => { setViewing({ messageId, index }); }}
                      reviewPack={expressive === undefined || outgoing || services.client.attachments === undefined ? undefined : {
                        label: expressive.copy.review, open: (index) => {
                          setReceivedPack({ messageId: item.messageId, index, sender: shownName(view.summary) });
                        },
                      }}
                      renderWebp={expressive === undefined ? undefined : (index, fallback) => <ExpressiveAsset services={services} surface={expressive} messageId={item.messageId} source={{ kind: "attachment", index }} size="message" fallback={fallback} revision={item.attachments?.find((attachment) => attachment.index === index)?.state} />} />
                  </TouchBubble>
                  {selected !== null ? null : <div className="om-conv-view__acts">
                  {!canReact ? null : (
                    <ReactionControl
                      copy={copy.react} gist={messageGist(item, copy)} open={picking === item.messageId}
                      onToggle={() => { setPicking((p) => (p === item.messageId ? null : item.messageId)); }} onClose={() => { setPicking(null); }}
                      onPick={(key, present) => { react(item.messageId, key, present); }} isMine={(key) => item.reactions?.some((r) => r.key === key && r.mine) ?? false}
                      custom={expressive === undefined && !touch ? null : <>
                        {!touch ? null : <Button variant="quiet" aria-haspopup="dialog" onClick={() => { setPicking(null); setAnyEmojiFor(item.messageId); }}>{copy.react.any.more}</Button>}
                        {expressive === undefined ? null : <Button variant="quiet" aria-haspopup="dialog" onClick={() => { setCustomReaction(item.messageId); }}>{expressive.copy.reactions}</Button>}
                      </>}
                    />
                  )}
                  {canEdit ? <IconButton className="om-conv-view__reply" label={`${copy.change.edit}: ${messageGist(item, copy)}`} icon={<Icon name="edit" size={18} />} onClick={() => { setDeleting(null); setEditing({ id: item.messageId, text: item.text }); }} /> : null}
                  {canDrop ? <IconButton className="om-conv-view__reply" label={`${copy.change.delete}: ${messageGist(item, copy)}`} icon={<Icon name="trash" size={18} />} onClick={() => { setEditing(null); setDeleting(item.messageId); }} /> : null}
                  {!canReply ? null : (
                    <IconButton
                      className="om-conv-view__reply" label={`${copy.reply.action}: ${messageGist(item, copy)}`} icon={<Icon name="reply" size={18} />}
                      aria-pressed={replyingTo === item.messageId}
                      onClick={() => { reply(item); }}
                    />
                  )}
                  {!canForward ? null : (
                    <IconButton
                      className="om-conv-view__reply" label={`${copy.forward.action}: ${messageGist(item, copy)}`} icon={<Icon name="forward" size={18} />}
                      aria-expanded={forwarding === item.messageId}
                      onClick={() => { setForwardSaid(null); setForwarding((f) => (f === item.messageId ? null : item.messageId)); }}
                    />
                  )}
                  {!canStar ? null : (
                    <IconButton className="om-conv-view__reply" label={`${starred ? copy.star.unstar : copy.star.star}: ${messageGist(item, copy)}`} icon={<Icon name={starred ? "starred" : "star"} size={18} />}
                      onClick={() => { stars?.set(item.messageId, !starred); }} />
                  )}
                  {!canInfo ? null : (
                    <IconButton className="om-conv-view__reply" label={`${copy.info.action}: ${messageGist(item, copy)}`} icon={<Icon name="info" size={18} />}
                      aria-haspopup="dialog" onClick={() => { setInfoFor(item.messageId); }} />
                  )}
                  </div>}
                  </div>
                  {forwarding === item.messageId ? <ForwardPicker services={services} sourceConversationId={conversationId} messageId={item.messageId} files={item.attachments?.length ?? 0} refusal={copy.attachments.refusal} copy={copy.forward} onClose={(said) => { setForwarding(null); setForwardSaid(said); }} /> : null}
                  {canDrop && deleting === item.messageId ? <DeleteConfirm copy={copy.change} onForMe={() => { drop(item.messageId); }} onForEveryone={canDelete ? () => { change("delete-message", item.messageId, null, copy.change.deleteFailed); } : undefined} onCancel={() => { setDeleting(null); }} /> : null}
                  <ReactionChips copy={copy.react} reactions={item.reactions ?? []} expressive={expressive === undefined ? undefined : (reaction) => (
                    <>
                      {reaction.mine ? <ExpressiveAsset key="mine" services={services} surface={expressive} messageId={item.messageId} source={{ kind: "reaction", key: reaction.key, mine: true }} size="inline" /> : null}
                      {reaction.count > (reaction.mine ? 1 : 0) ? <ExpressiveAsset key="other" services={services} surface={expressive} messageId={item.messageId} source={{ kind: "reaction", key: reaction.key, mine: false }} size="inline" /> : null}
                    </>
                  )} {...(editable ? { onPick: (key, present) => { react(item.messageId, key, present); } } : {})} />
                  {/* The mark is on each message an agent sent by itself: themes and plugins cannot hide it (ADR-0421). */}
                  {item.byAgent === true ? <span className="om-conv-view__agent" data-by-agent="true">{copy.view.byAgent}</span> : null}
                  {lastOfRun || unsettled || starred ? (
                    <span className="om-conv-view__foot">
                      <time dateTime={new Date(item.sentAt).toISOString()}>{copy.view.formatTime(item.sentAt)}</time>
                      {starred ? <span className="om-conv-view__starred"><Icon name="starred" size={12} /><VisuallyHidden>{copy.star.marked}</VisuallyHidden></span> : null}
                      {item.edited === true && item.presentation?.liveLocation === undefined ? <span className="om-conv-view__edited">{copy.change.edited}</span> : null}
                      {saved ? <span className="om-conv-view__saved">{copy.view.backupMark}</span> : null}
                      {delivery ? <DeliveryIndicator delivery={delivery} copy={copy.delivery} /> : null}
                      {delivery?.kind === "rejected" && item.readOnly !== true && view.summary.relationship !== "restored" && RETRYABLE_REASONS.has(delivery.reason)
                        ? <Button variant="quiet" disabled={retrying.current.has(item.messageId)} onClick={() => { retry(item.messageId); }}>{copy.view.retry}</Button>
                        : null}
                    </span>
                  ) : null}
                </li>
                </Fragment>
              );
            })}
            {/* Nothing new yet: the history still ends with its own line. */}
            {view.summary.relationship !== "restored" && view.timeline[view.timeline.length - 1]?.fromBackup === true ? <li className="om-conv-view__backup">{copy.view.backupEnd}</li> : null}
            {callsBetween(view.timeline[view.timeline.length - 1]?.sentAt, undefined)}
          </ol>
        )}
        <div ref={stick.end} className="om-conv-view__end" aria-hidden="true" />
      </div>
      <JumpToNewest state={stick} copy={copy.view.jump} />
      {selected === null ? null : (
        <SelectionBar services={services} conversationId={conversationId} copy={copy.select} forwardCopy={copy.forward} refusal={copy.attachments.refusal}
          report={{ copy: copy.report, when: (ms) => `${copy.view.day(ms)}, ${copy.view.formatTime(ms)}` }}
          picked={view.timeline.filter((i) => selected.has(i.messageId)).map((i) => { const can = offered(i); return { messageId: i.messageId, files: i.attachments?.length ?? 0, canForward: can.canForward, canDrop: can.canDrop }; })}
          onDeleted={(ids) => { for (const id of ids) stars?.set(id, false); }}
          onDone={(said) => { setSelected(null); if (said !== null) setForwardSaid(said); }} />
      )}
      {services.typing === undefined ? null : <TypingIndicator service={services.typing} conversationId={conversationId} name={shownName(view.summary)} words={copy.typingNow} />}
      {selected === null ? footer : null}
      {menuItem === undefined || actionsFor === null ? null : menu(menuItem, actionsFor.origin)}
      {anyEmojiItem === undefined ? null : <EmojiSheet copy={copy.react.any} set={copy.react.set} isMine={(key) => isMine(anyEmojiItem, key)} onPick={(key, present) => { react(anyEmojiItem.messageId, key, present); }} onClose={() => { setAnyEmojiFor(null); }} />}
      {reporting === null ? null : <ReportSheet services={services} conversationId={conversationId} messageIds={[reporting]} when={(ms) => `${copy.view.day(ms)}, ${copy.view.formatTime(ms)}`} copy={copy.report} onClose={(said) => { setReporting(null); if (said !== null) setForwardSaid(said); }} />}
      {infoItem === undefined ? null : <MessageInfoSheet copy={copy.info} formatTime={copy.view.formatTime} onClose={() => { setInfoFor(null); }} details={{
        from: infoItem.direction === "outgoing" ? copy.info.you : shownName(view.summary), sentAt: infoItem.sentAt, edited: infoItem.edited, expiresAt: infoItem.expiresAt,
        ...(infoItem.direction === "outgoing" ? { receipts: { state: infoItem.delivery.state, deliveredAt: infoItem.deliveredAt, readAt: infoItem.readAt } } : {}),
      }} />}
      {viewing === null ? null : <PhotoViewer services={services} photos={photosOf(view.timeline, copy.attachments.file)} start={viewing} copy={copy.attachments} onClose={() => { setViewing(null); }} />}
      {contactOpen ? <ContactDetail services={services} wallpaper={wallpaper} summary={view.summary} ownAccount={view.ownAccount} copy={copy.contact} cardCopy={copy.contactCard} changeCopy={copy.change} selectLabel={copy.select.open} onSelectMessages={() => { setContactOpen(false); select(); }} onChatCleared={onChatCleared} onClose={() => { setContactOpen(false); }} mute={mute} archive={archive} organize={organize} onMarkedUnread={onBack} /> : null}
      {expressive !== undefined && receivedPack !== null && view.timeline.some((item) => item.messageId === receivedPack.messageId && item.direction === "incoming")
        ? <ExpressivePickerSheet services={services} surface={expressive} conversationId={conversationId} receivedPack={receivedPack}
            onClose={() => { setReceivedPack(null); }} /> : null}
      {expressive !== undefined && customReaction !== null && view.summary.relationship === "active" && view.timeline.some((item) => item.messageId === customReaction && item.readOnly !== true)
        ? <ExpressivePickerSheet services={services} surface={expressive} conversationId={conversationId} reactionTo={customReaction} onClose={() => { setCustomReaction(null); }} />
        : null}
    </section>
  );
}
