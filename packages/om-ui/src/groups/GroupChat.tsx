import { PollCard, PollForm } from "./Polls";
import { DayLine, sameDay, UnreadLine, useFirstUnread } from "../conversations/dividers";
import { JumpToNewest, useStickToEnd } from "../conversations/stickToEnd";
import { isFresh } from "../conversations/fresh";
import { RemoveConfirm } from "./RemoveConfirm";
import { PinnedBar } from "./PinnedBar";
import { EarlierMessages } from "./EarlierMessages";
import { chooseTopic, MoveTopicSheet, NewTopicSheet, TopicBar, useTopics, type TopicAttentionControl } from "./Topics";
import { openThread, threadsOf, useThread } from "./threads";
import { RichText } from "../conversations/richtext";
import { EVERYONE, everyoneRanges, mayMentionEveryone, picksOf, textWithMentions } from "../conversations/mentions";
import { useMentions } from "../conversations/MentionPicker";
import type { MentionCandidate } from "../conversations/mentions";
import { useMemo } from "react";
import { focusLost, useFocusOnReply, useKeepWriting } from "../shell/primitives/focus";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { KeyboardEvent, ReactNode } from "react";
import { asConversationId, asMessageId } from "@om/platform-api";
import type { ConversationSummary, CoreIntent, GroupId, GroupMessageView, GroupNoticeView, GroupRejoinReviewView, MessageId, PickedFile, ReplyView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import { Text } from "../shell/primitives/Text";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";
import { Sheet } from "../shell/layout/Sheet";
import { Avatar, usePhotoSource } from "../conversations/Avatar";
import { firstOutcome, resolveIntent, settledOutcome, type ConversationServices } from "../conversations/services";
import { MessageAttachments } from "../conversations/Attachments";
import { LinkDraft, useLinkDraft } from "../conversations/LinkDraft";
import { attachmentInputs, MAX_STAGED, RecordingBar, StagedTray, unsealed, useStaging, withQuality, type ComposerCapture, type StagedItem } from "../conversations/staging";
import type { AttachmentCopy, ConversationCopy } from "../conversations/copy";
import { ScheduleForm, takeHeld, withTaken, ScheduledList, type ScheduleControl } from "../conversations/Schedule";
import { ForwardPicker, forwardable } from "../conversations/Forward";
import { continueList, formatShortcut, plainOf, withoutEmptyItem } from "../conversations/markup";
import { leftAfter } from "../conversations/Composer";
import { ReportSheet } from "../conversations/Report";
import { MAX_SELECTED, SelectionBar, tapToPick } from "../conversations/Selection";
import { PhotoViewer, photosOf } from "../conversations/PhotoViewer";
import type { MuteControl } from "../conversations/mute";
import type { ArchiveControl } from "../conversations/archive";
import type { OrganizeControl } from "../conversations/organize";
import type { StarControl } from "../conversations/star";
import { ExpressiveAsset } from "../expressive/Asset";
import { ExpressivePickerSheet } from "../expressive/Picker";
import { ComposerMore, type ComposerMoreItem } from "../conversations/ComposerMore";
import type { ExpressiveSurface } from "../expressive/host";
import type { ReplyTarget } from "../conversations/ConversationView";
import { DeleteConfirm, EditForm, Quote, ReactionChips, ReactionControl, ReplyChip, gistOf } from "../conversations/chatContext";
import { asksEditLast, keyHint, useMessageKeys, type MessageCommand } from "../conversations/messageKeys";
import { TouchBubble, useTouchScreen, type MessageAction, type MessageMenuOrigin } from "../conversations/touchActions";
import { MessageMenu } from "../conversations/MessageMenu";
import { MessageInfoSheet } from "../conversations/MessageInfo";
import { EmojiSheet } from "../conversations/EmojiSheet";
import { EmojiUseContext } from "../conversations/emojiUse";
import { useToast } from "../shell/layout/Toast";
import type { GroupsCopy } from "./copy";
import { useUnexpired } from "../conversations/disappearing";
import { GroupDetails } from "./GroupDetails";
import { isBotChat } from "./BotChat";
import { useSecondsLeft } from "./GroupModeration";
import { NoticeLine } from "./notices";
import { GroupRejoinReview } from "./GroupRejoin";
import { GroupStatus } from "./GroupStatus";
import { useGroupChat, usePeopleNames, type GroupEventsState } from "./hooks";
import { groupApiOf, runGroupAction, type GroupSharing } from "./services";
import "../conversations/conversations.css";
import "./groups.css";

const RUN_GAP_MS = 5 * 60 * 1000;
const cancelled = (signal: AbortSignal): boolean => signal.aborted;

export interface GroupChatProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly groupId: GroupId;
  readonly chats: readonly ConversationSummary[];
  /** Slot below the messages, normally the GroupComposer. */
  readonly footer?: ReactNode;
  /** Slot under the header for the Room's call line (`GroupCallBar`), where the host offers group calls. */
  readonly callBar?: ReactNode;
  readonly onBack?: () => void;
  /** A search hit: the message to bring into view and mark for a moment, once (it opens where the person found it, as a chat does). */
  readonly focusMessageId?: string | undefined;
  /** The person left (or is no longer in) the group. */
  readonly onLeft: () => void;
  /** Bump to re-read after a step made elsewhere (the composer). */
  readonly refreshKey?: number;
  readonly onChanged?: () => void;
  /** The background states of the group carriage (from `useGroupEvents`); without it no state line is shown. */
  readonly events?: GroupEventsState;
  /** "Send anyway" for what waits for Wi-Fi (ADR-0332 rule 5); without it the line only says they wait. */
  readonly onSendAnyway?: (() => void) | undefined;
  readonly rejoinReviews?: readonly GroupRejoinReviewView[];
  /** Starts a reply to a message (the composer owns the quote chip). Without it no Reply control is offered. */
  readonly onReply?: (target: ReplyTarget) => void;
  /** The message a reply is being written to, marked in the timeline. */
  readonly replyingTo?: MessageId | null;
  /** The message being answered is no longer here (deleted or expired): Core would refuse the reply, so it ends and the words stay. */
  readonly onReplyGone?: () => void;
  /** Puts a message's text on the clipboard, at the person's request. Without it the touch menu offers no copy. */
  readonly onCopyText?: ((text: string) => Promise<boolean>) | undefined;
  readonly expressive?: ExpressiveSurface | undefined;
  readonly attachmentCopy?: AttachmentCopy;
  /** Words for forwarding (ADR-0315). Without them no Forward control is offered. */
  readonly forwardCopy?: ConversationCopy["forward"];
  /** Mute this group on this device (ADR-0311 amendment), offered on the group's page; without it no mute is offered. */
  readonly mute?: MuteControl | undefined;
  /** Archive this group on this device (ADR-0316 amendment), offered on the group's page; without it no archive is offered. */
  readonly archive?: ArchiveControl | undefined;
  /** Follow and mute one topic (ADR-0434) or reply thread (ADR-0456) for yourself; without it neither is offered. */
  readonly topicAttention?: TopicAttentionControl | undefined;
  /** Pin and mark unread on this device (ADR-0384), offered on the group's page. */
  readonly organize?: OrganizeControl | undefined;
  /** Stars messages on this device (ADR-0385). Without it no star is offered. */
  readonly stars?: StarControl | undefined;
  /** Raising this opens the group's page (an alert about someone waiting to join leads there). */
  readonly pageRequest?: number | undefined;
  /** How a group link is copied, shared and drawn on this host (ADR-0373). */
  readonly sharing?: GroupSharing | undefined;
  /** How far this group had been read when it was opened (ADR-0393 counts the same way). */
  readonly readUpTo?: number | undefined;
}

type Entry = { readonly kind: "message"; readonly m: GroupMessageView } | { readonly kind: "notice"; readonly n: GroupNoticeView };

/** Messages and settings notices in time order; at the same time a message comes first. */
function timeline(messages: readonly GroupMessageView[], notices: readonly GroupNoticeView[]): readonly Entry[] {
  const all: Entry[] = [...messages.map((m): Entry => ({ kind: "message", m })), ...notices.map((n): Entry => ({ kind: "notice", n }))];
  const at = (e: Entry): number => (e.kind === "message" ? e.m.atMs : e.n.atMs);
  return all.map((e, i) => ({ e, i })).sort((a, b) => at(a.e) - at(b.e) || a.i - b.i).map((x) => x.e);
}

/** Follow or mute the open thread, for yourself (ADR-0456). */
function ThreadAttention({ copy, control, rootId, onChanged }: { readonly copy: GroupsCopy; readonly control: TopicAttentionControl; readonly rootId: string; readonly onChanged: () => void }) {
  const asks = control.get(rootId);
  return (
    <div className="om-group-thread__attention">
      <div className="om-topics__actions">
        {(["follow", "mute"] as const).map((v) => (
          <button key={v} type="button" className="om-topics__chip" aria-pressed={asks === v} onClick={() => { control.set(rootId, asks === v ? null : v); onChanged(); }}>
            <Icon name={v === "follow" ? "bell" : "bellOff"} size={16} />{v === "follow" ? copy.topics.follow : copy.topics.mute}
          </button>
        ))}
      </div>
      <Text as="p" size="sm" tone="secondary">{copy.chat.thread.followNote}</Text>
    </div>
  );
}

interface ThreadRow {
  readonly id: string;
  readonly who: string;
  readonly gist: string;
  readonly replies: string;
}

/** Every thread of the group, the one replied to last first. */
function ThreadList({ copy, rows, attention, onOpen, onClose }: { readonly copy: GroupsCopy; readonly rows: readonly ThreadRow[]; readonly attention: TopicAttentionControl | undefined; readonly onOpen: (rootId: string) => void; readonly onClose: () => void }) {
  return (
    <Sheet title={copy.chat.thread.all} closeLabel={copy.topics.close} onClose={onClose}>
      <ul className="om-group-navs">
        {rows.map((r) => {
          const asks = attention?.get(r.id) ?? null;
          return (
            <li key={r.id}>
              <button type="button" className="om-group-nav" onClick={() => { onOpen(r.id); }}>
                <span className="om-group-nav__text">
                  <bdi>{r.who}</bdi>
                  <Text as="span" size="sm" tone="secondary"><bdi>{r.gist}</bdi></Text>
                  <Text as="span" size="sm" tone="secondary">{r.replies}</Text>
                </span>
                {asks === null ? null : <><Icon name={asks === "follow" ? "bell" : "bellOff"} size={16} /><span className="om-visually-hidden">{asks === "follow" ? copy.topics.follow : copy.topics.mutedMark}</span></>}
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

/** A group is an ordinary conversation with more people: the same header, bubbles and rhythm as a chat, plus who said it and a people sheet. */
export function GroupChat({ services, copy, groupId, chats, footer, callBar, onBack, onLeft, refreshKey = 0, onChanged, events, rejoinReviews = [], onReply, replyingTo, onReplyGone, onCopyText, focusMessageId, expressive, attachmentCopy, mute, archive, organize, stars, pageRequest = 0, sharing, forwardCopy, readUpTo, topicAttention, onSendAnyway }: GroupChatProps) {
  const c = copy.chat;
  const api = groupApiOf(services);
  const touch = useTouchScreen();
  const [bump, setBump] = useState(0);
  const { detail, messages: held, notices } = useGroupChat(services, groupId, refreshKey + bump + (events?.version ?? 0));
  // A disappearing message is hidden the moment its time passes, without waiting for Core's next step to delete it.
  const messages = useUnexpired(held);
  const invites = api === null ? [] : safeInvites(services);
  const names = usePeopleNames(detail);
  const [sheet, setSheet] = useState(false);
  const photoOf = usePhotoSource();
  useEffect(() => { if (pageRequest > 0) setSheet(true); }, [pageRequest]);
  const [said, setSaid] = useState("");
  const [picking, setPicking] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ readonly id: string; readonly text: string } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  /** Picked messages while several are being chosen; `null` outside that. */
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const toast = useToast();
  const [actionsFor, setActionsFor] = useState<{ readonly id: string; readonly origin: MessageMenuOrigin } | null>(null);
  const [anyEmojiFor, setAnyEmojiFor] = useState<string | null>(null);
  const [infoFor, setInfoFor] = useState<string | null>(null);
  const emojiUse = useContext(EmojiUseContext);
  const [viewing, setViewing] = useState<{ readonly messageId: MessageId; readonly index: number } | null>(null);
  const [forwarding, setForwarding] = useState<string | null>(null);
  const [forwardSaid, setForwardSaid] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [listing, setListing] = useState(false);
  const topics = useTopics(services, groupId);
  const topicId = topics.open?.id ?? null;
  const openedThread = useThread(services, groupId);
  const inThread = useMemo(() => threadsOf(messages), [messages]);
  /** The first message of the thread being looked at; a thread whose first message goes is left. */
  const root = openedThread === null ? undefined : messages.find((m) => m.id === openedThread);
  const rootId = root?.id ?? null;
  const main = messages.filter((m) => !inThread.has(m.id));
  /** What the timeline shows: one thread, the whole group, or the messages of the open topic. */
  const inView = root !== undefined ? [root, ...messages.filter((m) => inThread.get(m.id) === root.id)]
    : topicId === null ? main : main.filter((m) => m.topicId === topicId);
  const [receivedPack, setReceivedPack] = useState<{ messageId: MessageId; index: number; sender: string } | null>(null);
  const firstUnread = useFirstUnread(readUpTo, detail === null ? null : main, (m) => (m.outgoing ? null : m.atMs), (m) => m.id);
  // Where this person had read to when the group was opened; a group met just now has that only a moment later.
  const [since, setSince] = useState(readUpTo);
  if (since === undefined && readUpTo !== undefined) setSince(readUpTo);
  // The topic left open last time must not hide what came in since: opening the group then shows all of it (ADR-0412: a view choice).
  const opened = useRef(false);
  const hides = !opened.current && topicId !== null && since !== undefined && main.some((m) => !m.outgoing && m.atMs > since && m.topicId !== topicId);
  /** The newest reply of each thread this person has looked at since the group was opened. */
  const [seen, setSeen] = useState<ReadonlyMap<string, number>>(new Map());
  const newestInThread = root === undefined ? 0 : Math.max(0, ...inView.map((m) => m.atMs));
  useEffect(() => {
    if (rootId !== null) setSeen((now) => (now.get(rootId) === newestInThread ? now : new Map(now).set(rootId, newestInThread)));
  }, [rootId, newestInThread]);
  /** How many replies each thread has, how many are new, and when the latest of the new ones came. */
  const threadCounts = new Map<string, { readonly n: number; readonly fresh: number; readonly at: number }>();
  for (const m of messages) {
    const of = inThread.get(m.id);
    if (of === undefined) continue;
    const had = threadCounts.get(of) ?? { n: 0, fresh: 0, at: 0 };
    const isNew = !m.outgoing && since !== undefined && m.atMs > Math.max(since, seen.get(of) ?? 0);
    threadCounts.set(of, { n: had.n + 1, fresh: had.fresh + (isNew ? 1 : 0), at: isNew ? Math.max(had.at, m.atMs) : had.at });
  }
  // A muted thread does not call for you.
  const freshThread = [...threadCounts].filter(([id, t]) => t.fresh > 0 && topicAttention?.get(id) !== "mute").sort((a, b) => b[1].at - a[1].at)[0]?.[0];
  // Leaving the group's screen leaves the thread: it opens on the group again.
  useEffect(() => () => { openThread(services, groupId, null); }, [services, groupId]);
  useEffect(() => {
    if (detail === null) return;
    if (hides) chooseTopic(services, groupId, null);
    opened.current = true;
  }, [detail === null, hides, services, groupId]);
  const whole = rootId === null && topicId === null;
  const count = detail === null || hides ? -1 : inView.length + (whole ? notices.length : 0);
  const newest = inView.at(-1);
  // Yours only when the newest thing is your message, not a notice after it.
  const stick = useStickToEnd(count, newest?.outgoing === true && notices.every((n) => n.atMs <= newest.atMs), rootId ?? topicId ?? "");

  const replyGone = replyingTo != null && detail !== null && !messages.some((m) => m.id === replyingTo && m.redacted !== true);
  useEffect(() => { if (replyGone) onReplyGone?.(); }, [replyGone]);
  // A quote chosen in one view is not carried into another: it would be sent somewhere its message is not.
  const view = useRef(rootId);
  useEffect(() => {
    if (view.current === rootId) return;
    view.current = rootId;
    setEditing(null); setDeleting(null); setPicking(null);
    if (replyingTo != null && !inView.some((m) => m.id === replyingTo)) onReplyGone?.();
  }, [rootId]);

  const shownFocus = useRef<string | null>(null);
  const hasFocus = focusMessageId !== undefined && inView.some((m) => m.id === focusMessageId);
  const focusElsewhere = focusMessageId !== undefined && !hasFocus && messages.some((m) => m.id === focusMessageId);
  useEffect(() => {
    if (!focusElsewhere || shownFocus.current === focusMessageId) return;
    chooseTopic(services, groupId, null);
    openThread(services, groupId, inThread.get(focusMessageId) ?? null);
  }, [focusElsewhere, focusMessageId, services, groupId]);
  useEffect(() => {
    if (focusMessageId === undefined) { shownFocus.current = null; return; }
    if (!hasFocus || shownFocus.current === focusMessageId) return;
    shownFocus.current = focusMessageId;
    const el = document.getElementById(`om-gmsg-${focusMessageId}`);
    if (el === null) return;
    const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
    setMarked(focusMessageId);
    const t = setTimeout(() => { setMarked((m) => (m === focusMessageId ? null : m)); }, 2400);
    return () => { clearTimeout(t); };
  }, [focusMessageId, hasFocus]);
  // A bot writes under its own id; its name is what its head says (ADR-0446). Release clients have no such view yet.
  const bots = useMemo(() => new Map((detail === null ? [] : api?.scope?.(services.ctx, groupId) ?? []).filter((v) => v.object === "service").map((v) => [v.id, v.name ?? copy.scope.bot.unnamed])), [api, services.ctx, groupId, detail, copy]);
  // A group this person is no longer in (left, or removed) has no screen: back to the list.
  useEffect(() => { if (api !== null && detail === null) onLeft(); }, [api, detail, onLeft]);
  // Set on each render that has the group: the keys need what each message offers.
  const onCommand = useRef<(id: string, command: MessageCommand, item: HTMLElement) => boolean>(() => false);
  const keys = useMessageKeys((id, command, item) => onCommand.current(id, command, item));
  if (detail === null) return <div className="om-conv-view" aria-busy="true" />;
  const group = detail.summary.name;
  // A person's own chat with one bot reads as a chat with it, always marked as a bot (ADR-0468).
  const botChat = isBotChat(services, detail);
  const headcount = botChat ? copy.scope.bot.mark : c.people(detail.summary.members);
  const shown = (a: string, name: string): string => { const s = names.sameName(a); return s === null ? name : copy.sameName.of(name, s.index, s.of); };
  const senderLabel = (a: string): string => { const bot = bots.get(a); if (bot !== undefined) return bot; const n = names.nameOf(a); return n === null ? copy.members.someone(names.unnamedNumber(a)) : shown(a, n); };
  const entries = timeline(inView, whole ? notices : []);
  // Core's answer, never a role label: replies, edits and the composer need it; reactions do not.
  const mayPost = detail.canPost !== false;
  // A paused or limited person reads why they cannot write, and until about when (ADR-0371).
  const you = detail.people.find((p) => p.you);
  const paused = you?.pausedUntil ?? null;
  const limits = you?.limits ?? [];
  const limitsEnd = you?.limitsUntil == null ? null : copy.moderation.about(you.limitsUntil * 1000);
  const limitedLine = limits.length === 0 ? null : copy.moderation.youLimited(limits.map((l) => copy.moderation.limit[l]), limitsEnd);
  const why = paused !== null ? copy.moderation.youPaused(copy.moderation.about(paused * 1000)) : limits.includes("post") && limitedLine !== null ? limitedLine : c.adminsOnly;
  const whoLabel = (a: string): string => (names.isYou(a) ? copy.notices.youChanged : bots.get(a) ?? shown(a, names.nameOf(a) ?? copy.notices.someone));
  /** One typed step on a message (react, edit, delete). A refusal is said once, plainly; the message stays as it was. */
  const act = (actionId: string, params: Readonly<Record<string, unknown>>, fail: string, done?: () => void): void => {
    void runGroupAction(services, actionId, { conversationId: groupId, ...params }).then((r) => {
      if (r.ok) { setFailed(null); done?.(); setBump((n) => n + 1); onChanged?.(); } else setFailed(fail);
    });
  };
  /** A change to `id` went through: its own box closes, not one opened on another message since. */
  const closeFor = (id: string): void => { setEditing((e) => (e?.id === id ? null : e)); setDeleting((d) => (d === id ? null : d)); };
  /** Delete for me: from this device only (nothing is sent to the group). */
  const drop = (messageId: string): void => {
    const r = resolveIntent(services, "delete-for-me", { conversationId: groupId, messageIds: [messageId] });
    if (r.status !== "intent") { setFailed(c.change.deleteFailed); return; }
    const fail = (): void => { setFailed(c.change.deleteFailed); };
    services.client.dispatch(r.intent).then((h) => firstOutcome(services, h.operationId)).then((o) => {
      if (o.kind === "Rejected") { fail(); return; }
      setFailed(null); closeFor(messageId); stars?.set(asMessageId(messageId), false); setBump((n) => n + 1); onChanged?.();
    }, fail);
  };
  const jumpTo = (target: string): void => {
    let el = document.getElementById(`om-gmsg-${target}`);
    if (el === null) {
      // It is in another view: a thread, or the whole group.
      flushSync(() => { chooseTopic(services, groupId, null); openThread(services, groupId, inThread.get(target) ?? null); });
      el = document.getElementById(`om-gmsg-${target}`);
    }
    if (el === null) return;
    const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
    setMarked(target);
    setTimeout(() => { setMarked((m) => (m === target ? null : m)); }, 2400);
  };
  const reply = (m: GroupMessageView): void => {
    onReply?.({ messageId: asMessageId(m.id), preview: Array.from(plainOf(m.text)).slice(0, 140).join(""), hasAttachment: (m.attachments?.length ?? 0) > 0, outgoing: names.isYou(m.senderAccount), who: senderLabel(m.senderAccount) });
  };
  const copyText = (text: string): void => {
    const fail = (): void => { setFailed(c.messageActions.copyFailed); };
    onCopyText?.(text).then((ok) => {
      if (!ok) { fail(); return; }
      setFailed(null);
      if (toast === null) setSaid(c.messageActions.copied); else toast.show(c.messageActions.copied);
    }, fail);
  };
  const keepFiles = (id: MessageId, count: number): void => {
    setFailed(null);
    const said = (ok: boolean): void => {
      if (!ok) { if (toast === null) setFailed(c.messageActions.keepFailed); else toast.show(c.messageActions.keepFailed); return; }
      if (toast === null) setSaid(c.messageActions.kept); else toast.show(c.messageActions.kept);
    };
    void services.keepFile?.keep(id, count).then(said, () => { said(false); });
  };
  /** The people a message names, plus `@everyone` when its sender may use it (ADR-0396). */
  const mentionsShown = (m: GroupMessageView) => {
    const named = (m.mentions ?? []).map((x) => ({ ...x, me: names.isYou(x.account) }));
    if (!mayMentionEveryone(detail.people, m.senderAccount)) return named;
    return [...named, ...everyoneRanges(m.text, named).map((r) => ({ ...r, me: !names.isYou(m.senderAccount) }))];
  };
  const reactTo = (messageId: string, key: string, present: boolean): void => {
    if (present) emojiUse?.record(key);
    setPicking(null);
    act("group-react-message", { messageId, reaction: key, present }, c.react.failed);
  };
  const isMine = (m: GroupMessageView, key: string): boolean => m.reactions?.some((r) => r.key === key && r.mine) ?? false;
  /** What can be done with one message, the same for its buttons and for the touch menu. */
  const offered = (m: GroupMessageView) => {
    const mine = names.isYou(m.senderAccount);
    const open = detail.canSend && m.redacted !== true;
    const canChange = open && mine;
    return {
      canReact: open && paused === null && !limits.includes("react"),
      canReply: onReply !== undefined && open && mayPost,
      canThread: rootId === null && open && mayPost && !inThread.has(m.id),
      // What a member's agent wrote is not rewritten into that member's words (ADR-0421).
      canEdit: canChange && mayPost && m.viewOnce === undefined && m.agent === undefined,
      canDelete: canChange,
      canStar: stars !== undefined && m.redacted !== true && m.viewOnce === undefined,
      canPin: open && detail.canPin === true,
      // Every message (ADR-UIUX-0026); one that never reached the group has no sent time.
      canInfo: m.notSent !== true && m.redacted !== true,
      canRemove: open && !mine && (detail.canRedact === true || m.moderatedHere === true),
      canCopy: onCopyText !== undefined && m.redacted !== true && m.text.trim() !== "",
      // As in a chat: words and files, no card or poll, and nothing that disappears (ADR-0315, ADR-0368, ADR-0412).
      canForward: forwardCopy !== undefined && m.redacted !== true && m.notSent !== true && m.poll === undefined && m.expiresAt === undefined
        && forwardable(m) && (m.attachments === undefined || (m.attachmentMessageId !== undefined && attachmentCopy !== undefined)),
    };
  };
  // Its author puts a message in a topic, or whoever runs topics (Core checks each as every member will).
  const mayMove = (m: GroupMessageView): boolean => detail.canSend && m.redacted !== true && rootId === null && !inThread.has(m.id) && topics.all.some((t) => t.status !== 3)
    && ((names.isYou(m.senderAccount) && mayPost) || detail.canCreateTopics === true || m.moderatedHere === true);
  const select = (id?: string): void => {
    setEditing(null); setDeleting(null); setRemoving(null); setForwarding(null); setPicking(null);
    setSelected(new Set(id === undefined ? [] : [id]));
  };
  const toggle = (id: string): void => {
    setSelected((now) => {
      if (now === null) return now;
      const next = new Set(now);
      if (!next.delete(id) && next.size < MAX_SELECTED) next.add(id);
      return next;
    });
  };
  const menu = (m: GroupMessageView, origin: MessageMenuOrigin) => {
    const can = offered(m);
    const actions: MessageAction[] = [];
    if (can.canReply) actions.push({ key: "reply", label: c.reply.action, icon: "reply", hint: keyHint("reply"), run: () => { reply(m); } });
    if (can.canThread) actions.push({ key: "thread", label: c.thread.action, icon: "chat", run: () => { openThread(services, groupId, m.id); } });
    if (can.canForward && forwardCopy !== undefined) actions.push({ key: "forward", label: forwardCopy.action, icon: "forward", hint: keyHint("forward"), run: () => { setForwardSaid(null); setForwarding(m.id); } });
    if (can.canStar) { const on = stars?.has(asMessageId(m.id)) === true; actions.push({ key: "star", label: on ? c.star.unstar : c.star.star, icon: on ? "starred" : "star", run: () => { stars?.set(asMessageId(m.id), !on); } }); }
    if (mayMove(m)) actions.push({ key: "topic", label: copy.topics.move, icon: "folder", run: () => { setMoving(m.id); } });
    if (can.canCopy) actions.push({ key: "copy", label: c.messageActions.copyText, icon: "copy", hint: keyHint("copy"), run: () => { copyText(m.text); } });
    // Never for view-once or disappearing content (ADR-0419 decision 7); Core refuses those too.
    const files = m.attachments?.length ?? 0;
    const stored = m.attachmentMessageId;
    if (files > 0 && stored !== undefined && m.viewOnce === undefined && m.expiresAt === undefined && m.redacted !== true && services.keepFile?.on() === true) actions.push({ key: "keep", label: c.messageActions.keep, icon: "archive", run: () => { keepFiles(stored, files); } });
    if (can.canPin) actions.push({ key: "pin", label: m.pinnedAt === undefined ? c.pin.pin : c.pin.unpin, icon: "pin", run: () => { act("group-pin-message", { messageId: m.id, present: m.pinnedAt === undefined }, c.pin.failed); } });
    if (can.canEdit) actions.push({ key: "edit", label: c.change.edit, icon: "edit", hint: keyHint("edit"), run: () => { setDeleting(null); setEditing({ id: m.id, text: m.text }); } });
    if (can.canInfo) actions.push({ key: "info", label: c.info.action, icon: "info", hint: keyHint("info"), run: () => { setInfoFor(m.id); } });
    actions.push({ key: "select", label: c.select.action, icon: "check", run: () => { select(m.id); } });
    // Other people's messages only, and never a view-once or a removed one (Core leaves them out too).
    if (!m.outgoing && m.viewOnce === undefined && m.redacted !== true) actions.push({ key: "report", label: c.report.action, icon: "shield", run: () => { setForwardSaid(null); setReporting(m.id); } });
    actions.push({ key: "delete", label: c.change.delete, icon: "trash", hint: keyHint("delete"), run: () => { setEditing(null); setDeleting(m.id); } });
    if (can.canRemove) actions.push({ key: "remove", label: c.remove.action, icon: "trash", run: () => { setRemoving(m.id); } });
    return (
      <MessageMenu title={c.messageActions.title} closeLabel={c.messageActions.close} onClose={() => { setActionsFor(null); }} actions={actions}
        origin={origin} direction={m.outgoing ? "outgoing" : "incoming"} version={`${String(m.edited === true)}\n${String(m.redacted === true)}\n${m.text}`}
        select={can.canCopy && m.viewOnce === undefined ? { copyLabel: c.messageActions.copySelected, allLabel: c.messageActions.selectAll, onCopy: copyText } : undefined}
        react={!can.canReact ? undefined : {
          copy: c.react,
          onPick: (key, present) => { reactTo(m.id, key, present); },
          isMine: (key) => isMine(m, key),
        }} />
    );
  };
  const menuMessage = actionsFor === null ? undefined : messages.find((m) => m.id === actionsFor.id);
  const anyEmojiMessage = anyEmojiFor === null ? undefined : messages.find((m) => m.id === anyEmojiFor);
  const infoMessage = infoFor === null ? undefined : messages.find((m) => m.id === infoFor);
  const changed = (what: "invited" | "removed" | "admin"): void => { setBump((n) => n + 1); if (what !== "admin") setSaid(what === "invited" ? copy.done.invited : copy.done.removed); onChanged?.(); };
  onCommand.current = (id, command, row) => {
    const m = messages.find((x) => x.id === id);
    if (m === undefined) return false;
    if (selected !== null) { if (command !== "menu") return false; toggle(m.id); return true; }
    const can = offered(m);
    switch (command) {
      case "menu": {
        const element = row.querySelector<HTMLElement>(".om-conv-view__bubble");
        if (element === null || editing?.id === m.id) return false;
        setActionsFor({ id: m.id, origin: { element, point: null, via: "keys" } });
        return true;
      }
      case "reply": if (can.canReply) reply(m); return can.canReply;
      case "forward": if (can.canForward && forwardCopy !== undefined) { setForwardSaid(null); setForwarding(m.id); return true; } return false;
      case "edit": if (can.canEdit) { setDeleting(null); setEditing({ id: m.id, text: m.text }); } return can.canEdit;
      case "info": if (can.canInfo) setInfoFor(m.id); return can.canInfo;
      // Every message of a group has Delete (for me); what it offers is asked before anything goes.
      case "delete": setEditing(null); setDeleting(m.id); return true;
      case "copy": if (can.canCopy) copyText(m.text); return can.canCopy;
    }
  };
  const editLast = (e: KeyboardEvent<HTMLElement>): void => {
    if (selected !== null || editing !== null || !asksEditLast(e)) return;
    const last = entries.flatMap((x) => (x.kind === "message" ? [x.m] : [])).findLast((m) => names.isYou(m.senderAccount) && offered(m).canEdit);
    if (last === undefined) return;
    e.preventDefault();
    setDeleting(null);
    setEditing({ id: last.id, text: last.text });
  };
  const tabIndexOf = keys.tabStop(entries.flatMap((x) => (x.kind === "message" ? [x.m.id] : [])));

  return (
    <section className="om-conv-view" aria-label={group} onKeyDown={editLast}>
      {root === undefined ? (
        <header className="om-conv-view__header">
          {onBack ? <IconButton className="om-conv-view__back" label={c.back} icon={<Icon name="back" />} onClick={onBack} /> : null}
          <Avatar name={group} photo={photoOf(groupId, detail.summary.photoTag)} />
          <div className="om-conv-view__who">
            <Text as="h2" size="lg" weight="bold">{group}</Text>
            {botChat ? <Text as="p" size="sm" tone="secondary">{copy.scope.bot.chatLine}</Text> : null}
          </div>
          <Button variant="quiet" className="om-group-people" aria-label={c.openPeople(group, headcount)} onClick={() => { setSheet(true); }}>
            <Icon name="users" size={20} />{headcount}
          </Button>
        </header>
      ) : (
        // A thread is inside the group: its back button, at every width, returns there (ADR-0426).
        <header className="om-conv-view__header">
          <IconButton className="om-group-thread__back" label={c.back} icon={<Icon name="back" />} onClick={() => { openThread(services, groupId, null); }} />
          <div className="om-conv-view__who">
            <Text as="h2" size="lg" weight="bold">{c.thread.title}</Text>
            <Text as="p" size="sm" tone="secondary"><bdi>{group}</bdi></Text>
          </div>
        </header>
      )}
      {root === undefined || topicAttention === undefined ? null : <ThreadAttention copy={copy} control={topicAttention} rootId={root.id} onChanged={() => { setBump((n) => n + 1); }} />}
      {botChat ? null : callBar}
      {rejoinReviews.map((review) => (
        <GroupRejoinReview key={review.id} services={services} copy={copy} chats={chats} review={review} onChanged={() => { onChanged?.(); }} />
      ))}
      {names.sharedNames.map((g) => <Text key={g.name} as="p" size="sm" tone="secondary" className="om-group-samename"><bdi>{(g.kind === "alike" ? copy.sameName.alike : copy.sameName.here)(g.name, g.count)}</bdi></Text>)}
      {failed === null ? null : <p className="om-conv-view__relationship" role="status">{failed}</p>}
      {forwardSaid === null ? null : <p className="om-conv-view__relationship" role="status">{forwardSaid}</p>}
      {root !== undefined ? null : <>
        <TopicBar services={services} copy={copy} groupId={groupId} topics={topics} canCreate={detail.canCreateTopics === true && detail.canSend} attention={topicAttention} canAppoint={detail.canAppointModerators === true}
          people={detail.people.map((p) => ({ account: p.account, name: names.isYou(p.account) ? copy.members.you : p.display ?? copy.members.someone(names.unnamedNumber(p.account)) }))} onChanged={() => { setBump((n) => n + 1); }} />
        <PinnedBar copy={c.pin} messages={messages} onOpen={jumpTo} />
        {freshThread === undefined ? null : (
          <button type="button" className="om-group-thread__fresh" onClick={() => { openThread(services, groupId, freshThread); }}>
            <Icon name="chat" size={16} />{c.thread.fresh}
          </button>
        )}
      </>}
      <div role="log" aria-label={c.label} className="om-conv-view__log">
        {root !== undefined || topicId !== null || detail.earlier === undefined || detail.earlier.length === 0 ? null : (
          <EarlierMessages services={services} copy={copy} groupId={groupId} earlier={detail.earlier} who={(a) => (names.isYou(a) ? "" : senderLabel(a))} when={(ms) => `${c.day(ms)}, ${c.formatTime(ms)}`} attachmentCopy={attachmentCopy} onViewPhoto={(messageId, index) => { setViewing({ messageId, index }); }} />
        )}
        {entries.length === 0 ? <p className="om-conv-view__empty">{topicId === null ? c.empty : copy.topics.empty}</p> : (
          <ol className="om-conv-view__timeline" {...keys.listProps}>
            {entries.map((e, i) => {
              if (e.kind === "notice") return <NoticeLine key={`n-${String(e.n.atMs)}-${String(i)}`} copy={copy} notice={e.n} who={whoLabel(e.n.byAccount)} whom={(a) => (names.isYou(a) ? null : shown(a, names.nameOf(a) ?? copy.notices.someone))} />;
              const m = e.m;
              const prev = entries[i - 1];
              const earlier = entries.slice(0, i).findLast((x) => x.kind === "message");
              const newDay = earlier?.kind !== "message" || !sameDay(earlier.m.atMs, m.atMs);
              const next = entries[i + 1];
              const sameAsPrev = prev?.kind === "message" && prev.m.senderAccount === m.senderAccount && m.atMs - prev.m.atMs < RUN_GAP_MS;
              const lastOfRun = next?.kind !== "message" || next.m.senderAccount !== m.senderAccount || next.m.atMs - m.atMs >= RUN_GAP_MS;
              const direction = m.outgoing ? "outgoing" : "incoming";
              const gist = gistOf(m.text, c.reply.attachment);
              const attachmentMessageId = m.attachmentMessageId;
              const original = m.replyTo === undefined ? undefined : messages.find((x) => x.id === m.replyTo);
              const quoted: ReplyView | undefined = m.replyTo === undefined ? undefined
                : original === undefined || original.redacted === true ? { messageId: asMessageId(m.replyTo), available: false }
                : { messageId: asMessageId(original.id), available: true, outgoing: names.isYou(original.senderAccount), preview: Array.from(plainOf(original.text)).slice(0, 140).join("") };
              const can = offered(m);
              const gestures = selected === null && editing?.id !== m.id;
              const starred = can.canStar && stars?.has(asMessageId(m.id)) === true;
              const react = (key: string, present: boolean): void => { reactTo(m.id, key, present); };
              // In the whole group, the first message of a run from one topic says which topic that is.
              const tag = topicId !== null || m.topicId === undefined || (earlier?.kind === "message" && earlier.m.topicId === m.topicId) ? undefined : topics.all.find((t) => t.id === m.topicId);
              return (
                <li key={m.id} id={`om-gmsg-${m.id}`} data-message={m.id} tabIndex={tabIndexOf(m.id)} className="om-conv-view__item" data-found={marked === m.id ? "true" : undefined} data-selecting={selected === null ? undefined : ""} data-direction={direction} data-fresh={m.outgoing && isFresh(m.atMs) ? "true" : undefined} data-joined={sameAsPrev ? "true" : undefined} data-last={lastOfRun ? "true" : undefined}>
                  {newDay ? <DayLine label={c.day(m.atMs)} /> : null}
                  {firstUnread === m.id ? <UnreadLine label={c.unread} /> : null}
                  {m.outgoing || sameAsPrev ? <VisuallyHidden>{m.outgoing ? c.outgoing : c.incoming}</VisuallyHidden> : <span className="om-group-sender"><bdi>{senderLabel(m.senderAccount)}</bdi></span>}
                  <div className="om-conv-view__row">
                    {selected === null ? null : <label className="om-conv-view__pick"><input type="checkbox" checked={selected.has(m.id)} aria-label={c.select.message(gist)} onChange={() => { toggle(m.id); }} /></label>}
                    <TouchBubble className="om-conv-view__bubble" onClickCapture={selected === null ? undefined : tapToPick(() => { toggle(m.id); })} onOpenActions={gestures ? (origin) => { setActionsFor({ id: m.id, origin }); } : undefined} onSwipeReply={gestures && can.canReply ? () => { reply(m); } : undefined} onSwipeDetails={gestures && can.canInfo ? () => { setInfoFor(m.id); } : undefined}>
                      {tag === undefined ? null : tag.status === 3
                        ? <span className="om-topics__tag"><bdi>{tag.title}</bdi></span>
                        : <button type="button" className="om-topics__tag" aria-label={copy.topics.openTopic(tag.title)} onClick={() => { chooseTopic(services, groupId, tag.id); }}><bdi>{tag.title}</bdi></button>}
                      {m.presentation?.forwarded === true ? <span className="om-conv-view__forwarded">{m.presentation.forwardedFrom === undefined ? c.forwarded : <>{c.forwardedFrom} <bdi>{m.presentation.forwardedFrom}</bdi></>}</span> : null}
                      {quoted === undefined ? null : <Quote reply={quoted} name={original === undefined ? "" : senderLabel(original.senderAccount)} copy={c.reply} onJump={(id) => { jumpTo(id); }} />}
                      {m.redacted === true ? <Text as="p" size="sm" tone="secondary">{c.removed}</Text>
                        : editing?.id === m.id
                        ? <EditForm copy={c.change} text={editing.text} onChange={(next) => { setEditing({ id: m.id, text: next }); }} onSave={() => { if (editing.text === m.text) setEditing(null); else act("group-edit-message", { messageId: m.id, text: editing.text }, c.change.editFailed, () => { closeFor(m.id); }); }} onCancel={() => { setEditing(null); }} />
                        : m.poll !== undefined ? <PollCard question={m.text} poll={m.poll} copy={copy.poll} busy={false} onVote={(optionIds) => { act("group-vote-poll", { pollId: m.id, optionIds }, copy.poll.failed); }} onClose={() => { act("group-close-poll", { pollId: m.id }, copy.poll.failed); }} />
                        : m.text === "" ? null : <div className="om-group-text"><RichText doc={textWithMentions(m.text, mentionsShown(m), undefined, m.lists)} copy={copy.richText} /></div>}
                      {(attachmentMessageId === undefined || m.attachments === undefined) && m.presentation === undefined && m.viewOnce === undefined || attachmentCopy === undefined ? null : (
                        <MessageAttachments services={services} conversationId={asConversationId(groupId)} item={{ messageId: attachmentMessageId ?? asMessageId(m.id), ...(m.attachments === undefined ? {} : { attachments: m.attachments }), ...(m.presentation === undefined ? {} : { presentation: m.presentation }), ...(m.viewOnce === undefined ? {} : { viewOnce: m.viewOnce }) }} copy={attachmentCopy}
                          onViewPhoto={(messageId, index) => { setViewing({ messageId, index }); }}
                          renderWebp={expressive === undefined || attachmentMessageId === undefined || m.expressiveFallback === true ? undefined : (index, fallback) => (
                            <ExpressiveAsset services={services} surface={expressive} messageId={attachmentMessageId} source={{ kind: "attachment", index }} size="message" fallback={fallback} />
                          )}
                          reviewPack={expressive === undefined || attachmentMessageId === undefined || m.outgoing || services.client.attachments === undefined ? undefined : {
                            label: expressive.copy.review,
                            open: (index) => { setReceivedPack({ messageId: attachmentMessageId, index, sender: senderLabel(m.senderAccount) }); },
                          }} />
                      )}
                      {m.agent === 1 ? <span className="om-conv-view__agent" data-by-agent="true">{c.byAgent}</span> : null}
                      {m.automated === true ? <span className="om-conv-view__agent" data-by-bot="true">{copy.scope.bot.mark}</span> : null}
                      {expressive !== undefined && m.expressiveFallback === true ? <Text as="p" size="sm" tone="secondary">{expressive.copy.roomFallback}</Text> : null}
                    </TouchBubble>
                    {selected !== null ? null : <div className="om-conv-view__acts">
                    {!can.canReact ? null : (
                      <ReactionControl
                        copy={c.react} gist={gist} open={picking === m.id} onToggle={() => { setPicking((p) => (p === m.id ? null : m.id)); }} onClose={() => { setPicking(null); }}
                        onPick={react} isMine={(key) => isMine(m, key)}
                        custom={!touch ? null : <Button variant="quiet" aria-haspopup="dialog" onClick={() => { setPicking(null); setAnyEmojiFor(m.id); }}>{c.react.any.more}</Button>}
                      />
                    )}
                    {!can.canPin ? null : (
                      <IconButton className="om-conv-view__reply" label={`${m.pinnedAt === undefined ? c.pin.pin : c.pin.unpin}: ${gist}`} icon={<Icon name="pin" size={18} />} aria-pressed={m.pinnedAt !== undefined}
                        onClick={() => { act("group-pin-message", { messageId: m.id, present: m.pinnedAt === undefined }, c.pin.failed); }} />
                    )}
                    {!can.canRemove ? null : (
                      <IconButton className="om-conv-view__reply" label={`${c.remove.action}: ${gist}`} icon={<Icon name="trash" size={18} />} onClick={() => { setRemoving(m.id); }} />
                    )}
                    {can.canEdit ? <IconButton className="om-conv-view__reply" label={`${c.change.edit}: ${gist}`} icon={<Icon name="edit" size={18} />} onClick={() => { setDeleting(null); setEditing({ id: m.id, text: m.text }); }} /> : null}
                    <IconButton className="om-conv-view__reply" label={`${c.change.delete}: ${gist}`} icon={<Icon name="trash" size={18} />} onClick={() => { setEditing(null); setDeleting(m.id); }} />
                    {!can.canInfo ? null : <IconButton className="om-conv-view__reply" label={`${c.info.action}: ${gist}`} icon={<Icon name="info" size={18} />} aria-haspopup="dialog" onClick={() => { setInfoFor(m.id); }} />}
                    {!can.canForward || forwardCopy === undefined ? null : (
                      <IconButton className="om-conv-view__reply" label={`${forwardCopy.action}: ${gist}`} icon={<Icon name="forward" size={18} />} aria-expanded={forwarding === m.id}
                        onClick={() => { setForwardSaid(null); setForwarding((f) => (f === m.id ? null : m.id)); }} />
                    )}
                    {!can.canReply ? null : (
                      <IconButton
                        className="om-conv-view__reply" label={`${c.reply.action}: ${gist}`} icon={<Icon name="reply" size={18} />} aria-pressed={replyingTo === m.id}
                        onClick={() => { reply(m); }}
                      />
                    )}
                    {!can.canThread ? null : <IconButton className="om-conv-view__reply" label={`${c.thread.action}: ${gist}`} icon={<Icon name="chat" size={18} />} onClick={() => { openThread(services, groupId, m.id); }} />}
                    {!mayMove(m) ? null : (
                      <IconButton className="om-conv-view__reply" label={`${copy.topics.move}: ${gist}`} icon={<Icon name="folder" size={18} />} onClick={() => { setMoving(m.id); }} />
                    )}
                    {!can.canStar ? null : (
                      <IconButton className="om-conv-view__reply" label={`${starred ? c.star.unstar : c.star.star}: ${gist}`} icon={<Icon name={starred ? "starred" : "star"} size={18} />}
                        onClick={() => { stars?.set(asMessageId(m.id), !starred); }} />
                    )}
                    </div>}
                  </div>
                  {forwarding === m.id && forwardCopy !== undefined ? <ForwardPicker services={services} sourceConversationId={asConversationId(groupId)} messageId={asMessageId(m.id)} files={m.attachments?.length ?? 0} {...(m.attachmentMessageId === undefined ? {} : { fileMessageId: m.attachmentMessageId })} {...(attachmentCopy === undefined ? {} : { refusal: attachmentCopy.refusal })} copy={forwardCopy} onClose={(line) => { setForwarding(null); setForwardSaid(line); }} /> : null}
                  {deleting === m.id ? <DeleteConfirm copy={c.change} onForMe={() => { drop(m.id); }} onForEveryone={can.canDelete ? () => { act("group-delete-message", { messageId: m.id }, c.change.deleteFailed, () => { closeFor(m.id); }); } : undefined} onCancel={() => { setDeleting(null); }} /> : null}
                  {removing === m.id && m.redacted !== true ? <RemoveConfirm copy={c.remove} cancel={c.change.cancel} onConfirm={() => { act("group-redact-message", { messageId: m.id }, c.remove.failed, () => { setRemoving(null); }); }} onCancel={() => { setRemoving(null); }} /> : null}
                  <ReactionChips copy={c.react} reactions={m.reactions ?? []} onPick={react} />
                  {root !== undefined || !threadCounts.has(m.id) ? null : (
                    <button type="button" className="om-group-thread__open" data-fresh={(threadCounts.get(m.id)?.fresh ?? 0) > 0 ? "true" : undefined} onClick={() => { openThread(services, groupId, m.id); }}>
                      <Icon name="chat" size={16} />{c.thread.replies(threadCounts.get(m.id)?.n ?? 0, threadCounts.get(m.id)?.fresh ?? 0)}
                    </button>
                  )}
                  {m.notSent === true ? <Text as="p" size="sm" tone="secondary" className="om-group-notsent">{c.notSent}</Text> : null}
                  {lastOfRun || starred ? (
                    <span className="om-conv-view__foot">
                      <time dateTime={new Date(m.atMs).toISOString()}>{c.formatTime(m.atMs)}</time>
                      {starred ? <span className="om-conv-view__starred"><Icon name="starred" size={12} /><VisuallyHidden>{c.star.marked}</VisuallyHidden></span> : null}
                      {m.edited === true ? <span className="om-conv-view__edited">{c.change.edited}</span> : null}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
        <div ref={stick.end} className="om-conv-view__end" aria-hidden="true" />
      </div>
      <JumpToNewest state={stick} copy={c.jump} />
      {events === undefined ? null : (
        <GroupStatus copy={copy} states={events.states} scope={{ groupId, groupName: group }} onDismissUndeliverable={events.dismissUndeliverable} onDismissSettingBlocked={events.dismissSettingBlocked} onDismissAdmitBlocked={events.dismissAdmitBlocked} onSendAnyway={onSendAnyway} />
      )}
      {detail.canSend ? null : <p className="om-group-paused" role="status">{c.paused}</p>}
      {mayPost && paused === null && limitedLine !== null ? <p className="om-group-paused" role="status">{limitedLine}</p> : null}
      {selected !== null ? (
        <SelectionBar services={services} conversationId={asConversationId(groupId)} copy={c.select} {...(forwardCopy === undefined ? {} : { forwardCopy })} {...(attachmentCopy === undefined ? {} : { refusal: attachmentCopy.refusal })}
          report={{ copy: c.report, when: (ms) => `${c.day(ms)}, ${c.formatTime(ms)}` }}
          picked={messages.filter((m) => selected.has(m.id)).map((m) => ({ messageId: asMessageId(m.id), files: m.attachments?.length ?? 0, ...(m.attachmentMessageId === undefined ? {} : { fileMessageId: m.attachmentMessageId }), canForward: offered(m).canForward, canDrop: true }))}
          onDeleted={(ids) => { for (const id of ids) stars?.set(id, false); setBump((n) => n + 1); onChanged?.(); }}
          onDone={(line) => { setSelected(null); if (line !== null) setForwardSaid(line); }} />
      ) : mayPost && paused === null ? footer : <p className="om-group-paused" role="status">{why}</p>}
      {menuMessage === undefined || actionsFor === null ? null : menu(menuMessage, actionsFor.origin)}
      {anyEmojiMessage === undefined ? null : <EmojiSheet copy={c.react.any} set={c.react.set} isMine={(key) => isMine(anyEmojiMessage, key)} onPick={(key, present) => { reactTo(anyEmojiMessage.id, key, present); }} onClose={() => { setAnyEmojiFor(null); }} />}
      {infoMessage === undefined ? null : <MessageInfoSheet copy={c.info} formatTime={c.formatTime} onClose={() => { setInfoFor(null); }}
        details={{ from: infoMessage.outgoing ? c.info.you : senderLabel(infoMessage.senderAccount), sentAt: infoMessage.atMs, edited: infoMessage.edited, expiresAt: infoMessage.expiresAt }} />}
      {reporting === null ? null : <ReportSheet services={services} conversationId={asConversationId(groupId)} messageIds={[asMessageId(reporting)]} when={(ms) => `${c.day(ms)}, ${c.formatTime(ms)}`} copy={c.report} onClose={(said) => { setReporting(null); if (said !== null) setForwardSaid(said); }} />}
      {starting ? <NewTopicSheet services={services} copy={copy} groupId={groupId} onClose={() => { setStarting(false); setBump((n) => n + 1); }} /> : null}
      {moving === null ? null : (
        <MoveTopicSheet copy={copy} topics={topics} current={messages.find((m) => m.id === moving)?.topicId} onClose={() => { setMoving(null); }}
          onPick={(to) => { const messageId = moving; setMoving(null); act("group-move-to-topic", { messageId, ...(to === null ? {} : { topicId: to }) }, copy.topics.moveFailed); }} />
      )}
      {viewing === null || attachmentCopy === undefined ? null : (
        <PhotoViewer services={services} start={viewing} copy={attachmentCopy} onClose={() => { setViewing(null); }}
          photos={photosOf([...(detail.earlier ?? []).flatMap((e) => e.messages).flatMap((m) => (m.attachmentMessageId === undefined || m.attachments === undefined ? [] : [{ messageId: m.attachmentMessageId, attachments: m.attachments }])), ...messages.flatMap((m) => (m.viewOnce !== undefined || m.attachmentMessageId === undefined || m.attachments === undefined ? [] : [{ messageId: m.attachmentMessageId, attachments: m.attachments, ...(m.presentation === undefined ? {} : { presentation: m.presentation }) }]))], attachmentCopy.file)} />
      )}
      {expressive !== undefined && receivedPack !== null && messages.some((m) => m.attachmentMessageId === receivedPack.messageId && !m.outgoing)
        ? <ExpressivePickerSheet services={services} surface={expressive} receivedPack={receivedPack} onClose={() => { setReceivedPack(null); }} /> : null}
      <p className="om-visually-hidden" role="status">{said}</p>
      {listing ? (
        <ThreadList copy={copy} attention={topicAttention} onClose={() => { setListing(false); }} onOpen={(id) => { setListing(false); openThread(services, groupId, id); }}
          rows={[...threadCounts].flatMap(([id, t]) => {
            const first = messages.find((m) => m.id === id);
            if (first === undefined) return [];
            const latest = Math.max(...messages.filter((m) => inThread.get(m.id) === id).map((m) => m.atMs));
            return [{ id, latest, who: names.isYou(first.senderAccount) ? copy.members.you : senderLabel(first.senderAccount), gist: gistOf(first.text, c.reply.attachment), replies: c.thread.replies(t.n, t.fresh) }];
          }).sort((a, b) => b.latest - a.latest)} />
      ) : null}
      {sheet ? (
        <GroupDetails services={services} copy={copy} detail={detail} names={names} invites={invites} notices={notices} chats={chats} onChanged={changed}
          onClose={() => { setSheet(false); }} onLeft={() => { setSheet(false); setSaid(copy.done.left); onLeft(); }} mute={mute} archive={archive} organize={organize} onMarkedUnread={onBack} sharing={sharing} onNewTopic={detail.canSend ? () => { setSheet(false); setStarting(true); } : undefined} onSelectMessages={() => { setSheet(false); select(); }} onThreads={threadCounts.size === 0 ? undefined : () => { setSheet(false); setListing(true); }} />
      ) : null}
    </section>
  );
}

function safeInvites(s: ConversationServices) {
  try { return groupApiOf(s)?.invites(s.ctx) ?? []; } catch { return []; }
}

export interface GroupComposerProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly groupId: GroupId;
  readonly draft: string;
  /** `sent` as in a chat's composer: empty the box only if it still holds exactly that text. */
  readonly onDraftChange: (next: string, sent?: string) => void;
  /** Controls placed before Send (the Omnibar trigger), as in a chat. */
  readonly trailing?: ReactNode;
  readonly onSent?: () => void;
  /** The message being answered: shown as a chip above the box and named in the send (`reply_to`). Controlled by the parent, like the draft. */
  readonly replyTo?: ReplyTarget | null;
  /** Ends the reply (the cancel control, Escape, or after a send). */
  readonly onCancelReply?: () => void;
  /** Starts the reply again when a held message that answered one is taken back to edit (ADR-0418). */
  readonly onRestoreReply?: (target: ReplyTarget) => void;
  readonly expressive?: ExpressiveSurface | undefined;
  readonly attachmentCopy: AttachmentCopy;
  /** What this device can capture, as for a chat. Files and voice are offered only to a member who may upload. */
  readonly capture?: ComposerCapture | undefined;
  /** Controlled tray (the parent keeps it across remounts); without it the composer keeps its own. */
  readonly staged?: readonly StagedItem[];
  readonly onStagedChange?: (next: readonly StagedItem[]) => void;
  /** Files handed to this chat (dragged onto the window), staged once like picked ones. */
  readonly incoming?: readonly PickedFile[];
  readonly onIncomingTaken?: () => void;
  /** The person turned Link previews on (ADR-0320). A group with a disappearing timer offers none whatever this says. */
  readonly linkPreviews?: boolean;
  /** Device-local scheduled send (ADR-0224, ADR-0414). Without it no scheduling is offered. */
  readonly schedule?: ScheduleControl;
}

/** A send with files that has not been answered yet, so that asking again is the same operation and not a second message. */
interface FileSend { readonly key: StagedItem; readonly intent: CoreIntent; readonly text: string; readonly once: boolean; readonly ids: readonly string[]; readonly replyTo: MessageId | undefined }
/** By the first staged file: the tray outlives the composer (another chat, the Omnibar), and so must the wait for its answer. */
const fileSends = new WeakMap<StagedItem, FileSend>();
/** The message goes out when every file is stored, however long that takes: the wait ends only when the composer goes. */
const UNTIL_ANSWERED_MS = 2_147_483_647;

const enterSends = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;

/** The same pill, "+" sheet, tray and voice button as a chat's. The draft stays until the step went through; a refusal is said and the words stay. */
export function GroupComposer({ services, copy, groupId, draft, onDraftChange, trailing, onSent, replyTo, onCancelReply, onRestoreReply, expressive, attachmentCopy, capture, staged, onStagedChange, incoming, onIncomingTaken, linkPreviews = false, schedule }: GroupComposerProps) {
  const c = copy.chat;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // The reply shown now, which can be a newer one than a send still on its way answers.
  const replyRef = useRef(replyTo);
  replyRef.current = replyTo;
  const input = useRef<HTMLTextAreaElement>(null);
  useKeepWriting(groupId, input);
  useFocusOnReply(replyTo?.messageId, input);
  // Who can be mentioned: the people in the Room now, other than the person using this device, by the names the people list shows (ADR-0222).
  // Read again after a send, so that the wait of slow mode starts at once.
  const [sent, setSent] = useState(0);
  const { detail, messages: heldMessages } = useGroupChat(services, groupId, sent);
  // What is written while a topic is open goes into it.
  const topics = useTopics(services, groupId);
  const topic = topics.open;
  // In a thread, what is written goes into it, wherever its first message was (ADR-0426).
  const openedThread = useThread(services, groupId);
  const thread = openedThread !== null && heldMessages.some((m) => m.id === openedThread) ? openedThread : null;
  const inPlace = thread !== null ? { threadRootId: thread } : topic === null ? {} : { topicId: topic.id };
  /** A poll, a sticker and a view-once message have no place in a topic or a thread here. */
  const whole = thread === null && topic === null;
  const slow = detail?.slowMode ?? null;
  // Null for whoever may remove others' messages: they do not wait (ADR-0371). Each person's own app keeps it.
  const next = detail?.nextMessageMs;
  const wait = useSecondsLeft(slow === null ? null : next);
  const conversationId = asConversationId(groupId);
  const upload = detail?.canUpload === true;
  // A member who may not send files keeps none: dropped ones are let go rather than appearing later.
  useEffect(() => { if (detail !== null && !upload && incoming !== undefined) onIncomingTaken?.(); }, [detail !== null, upload, incoming]);
  const media = upload && services.client.expressive?.available() === true ? expressive : undefined;
  const { pasteFiles, items, itemsRef, setItems, hasVoice, canAttach, canRecord, canRecordVideo, recording, elapsed, pickFiles, startVideo, startVoice, stopVoice, discardVoice, maxFile, seal } =
    useStaging({ services, att: attachmentCopy, conversationId, capture: upload ? capture : undefined, staged, onStagedChange, incoming: upload ? incoming : undefined, onIncomingTaken, allowDirect: false, setNotice });
  const link = useLinkDraft(linkPreviews && detail !== null && detail.protection.disappearingTimer === null, draft);
  // View once (ADR-0404): offered for one picture, video or voice note, as in a chat.
  const [onceAsked, setOnceAsked] = useState(false);
  const onceHint = useId();
  const single = items.length === 1 && items[0] !== undefined && /^(image|video|audio)\//.test(items[0].mediaType);
  const once = onceAsked && single && whole;
  // A switch never carries over to the next file.
  useEffect(() => { if (items.length === 0) setOnceAsked(false); }, [items.length]);
  const cardSend = useRef<{ readonly key: string; readonly intent: CoreIntent } | null>(null);
  const [waiting, setWaiting] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const job = new AbortController();
    lifetime.current = job;
    return () => { job.abort(); };
  }, [services.ctx, groupId]);
  const names = usePeopleNames(detail);
  const candidates = useMemo<readonly MentionCandidate[]>(() => {
    const all = detail?.people ?? [];
    const people: MentionCandidate[] = all.filter((p) => p.status === "member" && !p.you).map((p) => ({ id: p.account, name: names.nameOf(p.account) ?? copy.members.someone(names.unnamedNumber(p.account)) }));
    const me = all.find((p) => p.you)?.account;
    // Offered after the people, so a typed name is never taken over by it (ADR-0396).
    if (people.length > 1 && me !== undefined && mayMentionEveryone(all, me)) people.push({ id: EVERYONE, name: EVERYONE, note: copy.mentions.everyone });
    return people;
  }, [detail, names, copy]);
  const mentions = useMentions({ candidates, copy: copy.mentions, draft, onDraftChange, input, ctx: services.ctx, chat: groupId });
  const [pollOpen, setPollOpen] = useState(false);
  const [pollProblem, setPollProblem] = useState<string | null>(null);
  /** Core holds the message until every file is stored; the tray and the words stay until it answers. */
  const deliver = async (send: FileSend): Promise<void> => {
    const signal = lifetime.current?.signal;
    if (signal === undefined || cancelled(signal)) return;
    fileSends.set(send.key, send);
    setWaiting(true);
    setNotice(attachmentCopy.waiting);
    try {
      const handle = await services.client.dispatch(send.intent);
      const outcome = await settledOutcome(services, handle.operationId, { signal, timeoutMs: UNTIL_ANSWERED_MS });
      if (cancelled(signal)) return;
      fileSends.delete(send.key);
      if (outcome.kind === "Committed") {
        setItems(itemsRef.current.filter((i) => !send.ids.includes(i.id)));
        if (draftRef.current === send.text) { onDraftChange("", send.text); mentions.reset(); }
        if (send.replyTo !== undefined && replyRef.current?.messageId === send.replyTo) onCancelReply?.();
        setNotice(null);
        setSent((n) => n + 1);
        onSent?.();
      } else {
        // Core let go of the sealed files with the refusal: the next Send seals them again.
        setItems(unsealed(itemsRef.current, send.ids));
        setNotice(outcome.kind === "Rejected" && outcome.reason === "too_large" ? attachmentCopy.tooBig(maxFile()) : c.sendFailed);
      }
    } catch { if (!cancelled(signal)) setNotice(c.sendFailed); }
    finally { if (!cancelled(signal)) setWaiting(false); }
  };
  // Coming back to a group whose files are still on their way: take up the wait again, under the same operation.
  useEffect(() => {
    const first = itemsRef.current[0];
    const send = first === undefined ? undefined : fileSends.get(first);
    if (send !== undefined) void deliver(send);
  }, [services.ctx, groupId]);
  const sendFiles = async (text: string, tray: readonly StagedItem[]): Promise<void> => {
    const held = tray[0] === undefined ? undefined : fileSends.get(tray[0]);
    if (once && (text.trim() !== "" || replyTo !== undefined && replyTo !== null)) { setNotice(attachmentCopy.viewOnce.noWords); return; }
    // A file sent in pieces is the whole message's files (ADR-0422).
    if (tray.length > 1 && tray.some((i) => i.pieces !== undefined)) { setNotice(attachmentCopy.direct.alone); return; }
    if (held !== undefined && held.once === once && held.text === text && held.replyTo === replyTo?.messageId && held.ids.join() === tray.map((i) => i.id).join()) { await deliver(held); return; }
    setBusy(true);
    setNotice(null);
    try {
      const sealed = await seal(tray, false, once);
      const key = sealed?.[0];
      if (sealed === null || key === undefined) return;
      const r = once ? resolveIntent(services, "send-view-once", { conversationId, blobId: key.blobId ?? "" }) : resolveIntent(services, "send-attachments", {
        ...inPlace,
        conversationId, text: withoutEmptyItem(text), ...(replyTo ? { replyTo: replyTo.messageId } : {}),
        attachments: attachmentInputs(sealed),
      });
      if (r.status !== "intent") { setNotice(c.sendFailed); return; }
      setBusy(false);
      await deliver({ key, intent: r.intent, text, once, ids: sealed.map((i) => i.id), replyTo: replyTo?.messageId });
    } catch { setNotice(c.sendFailed); }
    finally { setBusy(false); }
  };
  /** A message with a link card, or in a thread, goes through the chat's own send intent, which takes a group as it takes a chat. */
  const sendCard = async (params: Readonly<Record<string, unknown>>): Promise<boolean> => {
    const key = JSON.stringify(params);
    let intent = cardSend.current?.key === key ? cardSend.current.intent : null;
    if (intent === null) {
      const r = resolveIntent(services, "send-message", params);
      if (r.status !== "intent") return false;
      intent = r.intent;
      cardSend.current = { key, intent };
    }
    try {
      const handle = await services.client.dispatch(intent);
      const outcome = await firstOutcome(services, handle.operationId);
      cardSend.current = null;
      return outcome.kind !== "Rejected" && outcome.kind !== "NeedsUserAction";
    } catch { return false; }
  };
  // Send switches itself off while it works, which drops focus: put a keyboard user back in the box.
  const refocus = useRef(false);
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    if (focusLost() && enterSends()) input.current?.focus({ preventScroll: true });
  }, [busy]);
  const submit = async (): Promise<void> => {
    const text = draftRef.current;
    const tray = itemsRef.current;
    if (busy || waiting || recording !== null || wait > 0) return;
    if (tray.length > 0) { await sendFiles(text, tray); return; }
    if (text.trim() === "") return;
    refocus.current = input.current?.form?.contains(document.activeElement) === true;
    setBusy(true);
    setNotice(null);
    const words = withoutEmptyItem(text);
    const ranges = mentions.ranges(words);
    const card = link.cardFor(words);
    let refused: string | null = null;
    if (card !== null) {
      const ok = await sendCard({ conversationId: groupId, text: words, linkPreview: card, ...inPlace, ...(replyTo ? { replyTo: replyTo.messageId } : {}), ...(ranges.length > 0 ? { mentions: ranges } : {}) });
      if (!ok) refused = "invalid";
    } else if (thread !== null) {
      const ok = await sendCard({ conversationId: groupId, text: words, threadRootId: thread, ...(replyTo ? { replyTo: replyTo.messageId } : {}), ...(ranges.length > 0 ? { mentions: ranges } : {}) });
      if (!ok) refused = "invalid";
    } else {
      const r = topic !== null
        ? await runGroupAction(services, "group-send-in-topic", { conversationId: groupId, topicId: topic.id, text: words, ...(replyTo ? { replyTo: replyTo.messageId } : {}), ...(ranges.length > 0 ? { mentions: ranges } : {}) })
        : ranges.length > 0
        ? await runGroupAction(services, "group-send-mentions", { conversationId: groupId, text: words, mentions: ranges, ...(replyTo ? { replyTo: replyTo.messageId } : {}) })
        : replyTo
          ? await runGroupAction(services, "group-send-reply", { conversationId: groupId, text: words, replyTo: replyTo.messageId })
          : await runGroupAction(services, "group-send-text", { conversationId: groupId, text: words });
      if (!r.ok) refused = r.refused;
    }
    setBusy(false);
    setSent((n) => n + 1);
    if (refused === null) {
      if (draftRef.current === text) { onDraftChange("", text); mentions.reset(); }
      else if (leftAfter(draftRef.current, text) !== draftRef.current) onDraftChange(leftAfter(draftRef.current, text), draftRef.current);
      if (card !== null) link.setPreview(null);
      if (replyRef.current?.messageId === replyTo?.messageId) onCancelReply?.();
      onSent?.();
    } else setNotice(refused === "invalid" ? c.sendFailed : copy.refused(refused));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (mentions.onKeyDown(e) || formatShortcut(e, (next) => { onDraftChange(next); })) return;
    if (e.key === "Escape" && replyTo && onCancelReply) { e.preventDefault(); onCancelReply(); return; }
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    if (e.ctrlKey || e.metaKey || (!e.shiftKey && enterSends())) { e.preventDefault(); void submit(); }
    else continueList(e, (next) => { onDraftChange(next); });
  };
  const [stickersOpen, setStickersOpen] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const locked = busy || waiting;
  const sendable = draft.trim() !== "" || items.length > 0;
  // Voice takes Send's place while there is nothing to send; with words or a file waiting it moves behind "+".
  const voiceTrails = canRecord && !sendable && recording === null && !hasVoice;
  // A held reply taken back to edit answers the same message again, if it is still there.
  const restoreReply = (id: string | undefined): void => {
    const m = id === undefined ? undefined : heldMessages.find((x) => x.id === id);
    if (m === undefined || m.redacted === true) return;
    const n = names.nameOf(m.senderAccount);
    const same = names.sameName(m.senderAccount);
    const who = n === null ? copy.members.someone(names.unnamedNumber(m.senderAccount)) : same === null ? n : copy.sameName.of(n, same.index, same.of);
    onRestoreReply?.({ messageId: asMessageId(m.id), preview: Array.from(plainOf(m.text)).slice(0, 140).join(""), hasAttachment: (m.attachments?.length ?? 0) > 0, outgoing: names.isYou(m.senderAccount), who });
  };
  const more: readonly ComposerMoreItem[] = [
    ...(whole ? [{ label: copy.poll.create, icon: "check" as const, disabled: busy, onSelect: () => { setPollProblem(null); setPollOpen(true); } }] : []),
    ...(canAttach ? [{ label: attachmentCopy.attach, icon: "attach" as const, disabled: locked || items.length >= MAX_STAGED, onSelect: () => { void pickFiles(); } }] : []),
    ...(canRecord && !voiceTrails ? [{ label: attachmentCopy.recordVoice, icon: "mic" as const, disabled: locked || recording !== null || hasVoice, onSelect: () => { void startVoice(); } }] : []),
    ...(canRecordVideo ? [{ label: attachmentCopy.recordVideo, icon: "video" as const, disabled: locked || recording !== null || hasVoice, onSelect: () => { void startVideo(); } }] : []),
    ...(media === undefined || !(whole || thread !== null) ? [] : [{ label: media.copy.picker, icon: "smile" as const, disabled: busy, onSelect: () => { setStickersOpen(true); } }]),
    // Words, the people named, the message answered, the open topic or thread and the waiting files are held, as a chat's schedule holds them (ADR-0418, ADR-0423, ADR-0456).
    ...(schedule === undefined || once ? [] : [{ label: schedule.copy.action, icon: "delivery" as const, disabled: locked || recording !== null || !sendable || scheduling, onSelect: () => { setScheduling(true); } }]),
  ];
  // Whoever may not write gets no box; GroupChat says why. A host may place this apart from GroupChat, so it asks Core itself.
  if (detail !== null && (detail.canPost === false || detail.people.some((p) => p.you && p.pausedUntil != null))) {
    return trailing === undefined ? null : <div className="om-composer">{trailing}</div>;
  }
  return (
    <>
    {schedule === undefined ? null : <ScheduledList control={schedule} conversationId={conversationId} placeOf={(item) => (item.threadRootId !== undefined ? c.thread.title : topics.all.find((t) => t.id === item.topicId)?.title)}
      onEdit={(item) => { void takeHeld(schedule, item, itemsRef.current.length > 0, setItems, setNotice).then((taken) => { if (!taken) return; chooseTopic(services, groupId, item.topicId ?? null); openThread(services, groupId, item.threadRootId ?? null); mentions.keep(picksOf(item.text, item.mentions ?? [])); onDraftChange(withTaken(draftRef.current, item.text)); restoreReply(item.replyTo); }); }} />}
    {schedule !== undefined && scheduling ? <ScheduleForm control={schedule} conversationId={conversationId} text={withoutEmptyItem(draft)} files={items} extra={{ ...inPlace, ...(replyTo ? { replyTo: replyTo.messageId } : {}), mentions: items.length > 0 ? [] : mentions.ranges(withoutEmptyItem(draft)) }} held={schedule.items.length} onDone={() => { setScheduling(false); if (items.length > 0) setItems(itemsRef.current.filter((i) => !items.includes(i))); onDraftChange(""); mentions.reset(); if (replyTo) onCancelReply?.(); }} onCancel={() => { setScheduling(false); }} /> : null}
    <form className="om-composer" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      {replyTo ? <ReplyChip copy={c.reply} who={replyTo.who ?? ""} outgoing={replyTo.outgoing} preview={replyTo.preview} busy={busy} onCancel={() => { onCancelReply?.(); }} /> : null}
      <StagedTray items={items} att={attachmentCopy} disabled={locked} onRemove={(id) => { setItems(itemsRef.current.filter((i) => i.id !== id)); setNotice(null); }} onQuality={(full) => { setItems(withQuality(itemsRef.current, full)); }} />
      {!single || !whole ? null : (
        <div className="om-once-switch">
          <label className="om-contact__calls">
            <input type="checkbox" role="switch" checked={once} disabled={locked} aria-describedby={onceHint} onChange={(e) => { setOnceAsked(e.target.checked); setNotice(null); }} />
            {" "}{attachmentCopy.viewOnce.toggle}
          </label>
          {once ? <span id={onceHint} className="om-once-switch__hint">{attachmentCopy.viewOnce.groupHint}</span> : null}
        </div>
      )}
      <RecordingBar recording={recording} elapsed={elapsed} att={attachmentCopy} onStop={() => { void stopVoice(); }} onDiscard={discardVoice} />
      <LinkDraft link={link} copy={attachmentCopy.linkPreview} busy={busy} offer={items.length === 0} />
      {mentions.picker}
      <div className="om-composer__pill">
        <ComposerMore label={c.more} closeLabel={c.moreClose} items={more} />
        <textarea
          ref={input} className="om-composer__input" aria-label={c.composerLabel} placeholder={thread !== null ? c.thread.placeholder : topic === null ? c.placeholder : copy.topics.placeholder(topic.title)} rows={1} value={draft}
          spellCheck={false} autoComplete="off" autoCorrect="off" readOnly={waiting} onChange={mentions.onChange} onPaste={(e) => { if (!pasteFiles(e)) link.onPaste(e); }} onSelect={mentions.onSelect} onKeyDown={onKeyDown} {...mentions.inputProps}
        />
        {trailing}
        {voiceTrails
          ? <IconButton className="om-composer__send" label={attachmentCopy.recordVoice} icon={<Icon name="mic" />} disabled={locked || wait > 0} onClick={() => { void startVoice(); }} />
          : <IconButton type="submit" className="om-composer__send" data-variant="primary" label={c.send} icon={<Icon name="send" />} disabled={locked || recording !== null || wait > 0 || !sendable} />}
      </div>
      {slow === null || next == null ? null : <p className="om-composer__notice">{wait > 0 ? `${copy.moderation.slowOn(slow)} · ${copy.moderation.slowLeft(wait)}` : copy.moderation.slowOn(slow)}</p>}
      {notice === null ? null : <p className="om-composer__notice" role="status">{notice}</p>}
    </form>
        {media !== undefined && stickersOpen ? <ExpressivePickerSheet services={services} surface={media} conversationId={conversationId} {...(thread === null ? {} : { threadRootId: thread })} {...(onSent === undefined ? {} : { onSent })} onClose={() => { setStickersOpen(false); }} /> : null}
        {pollOpen ? (
          <Sheet title={copy.poll.title} closeLabel={copy.poll.cancel} onClose={() => { setPollOpen(false); }}>
            <PollForm copy={copy.poll} busy={busy} problem={pollProblem} onCancel={() => { setPollOpen(false); }} onCreate={(poll) => {
              setBusy(true);
              setPollProblem(null);
              void runGroupAction(services, "group-create-poll", { conversationId: groupId, ...poll }).then((r) => {
                setBusy(false);
                if (r.ok) { setPollOpen(false); onSent?.(); } else setPollProblem(r.refused === "invalid" ? copy.poll.failed : copy.refused(r.refused));
              });
            }} />
          </Sheet>
        ) : null}
    </>
  );
}
