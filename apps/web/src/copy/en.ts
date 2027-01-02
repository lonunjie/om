// The only place user-visible English lives. Components take these as props; keys are machine reason codes, so a
// missing code is a compile error. Wording rules: plain language, no provider names, honest about limits.
import { intlLocale, t, timeLocale } from "../i18n/i18n";
import type { SettingKey, SettingsPageId } from "../core/settingsRegistry.ts";
import type { AddressErrorCode, ClientOriginChoiceCode, HomeObserverCode, LimitCode, RejectReason, SecurityNoticeCode, UserActionCode, VaultErrorReason, VaultStage, WrappingMethod, WrappingReason } from "@om/platform-api";
import { createElement, Fragment } from "react";
import type { BeaconExplainerCopy, PhotoPickerCopy, BeaconListCopy, BeaconUpdateCopy, BridgeCopy, CommunitiesCopy, HomeScreenFirstCopy, IosHomeScreenCopy, ConversationCopy, DevicesCopy, ExpressiveCopy, FreeUseCopy, GroupCallCopy, GroupsCopy, HomeCopy, JoinCopy, OmnibarCopy, OnboardingCopy, OutcomeCopy, PluginsCopy, PortabilityCopy, ProfileSwitcherLabels, ProtectionCopy, AlertsCopy, RecoveryCopy, LostDevicesCopy, ApproveRecoveryCopy, DiscoveryCopy, ServicesCopy, ShellLabels, UnlockCopy } from "@om/ui";
import { liveEn, statusEn } from "./enLive";

/** Names of the offered disappearing timers (ADR-0318), by seconds. */
const DISAPPEAR_NAMES: Readonly<Record<number, string>> = { 300: t("DISAPPEAR_NAMES.300", "5 minutes"), 3600: t("DISAPPEAR_NAMES.3600", "1 hour"), 28800: t("DISAPPEAR_NAMES.28800", "8 hours"), 86400: t("DISAPPEAR_NAMES.86400", "1 day"), 604800: t("DISAPPEAR_NAMES.604800", "1 week"), 2419200: t("DISAPPEAR_NAMES.2419200", "4 weeks") };

const REJECT: Readonly<Record<RejectReason, string>> = {
  invalid: t("REJECT.invalid", "That was not valid."),
  unsupported: t("REJECT.unsupported", "This version of OM cannot do that yet."),
  unauthorized: t("REJECT.unauthorized", "You are not allowed to do that here."),
  revoked: t("REJECT.revoked", "That access was withdrawn."),
  expired: t("REJECT.expired", "That has expired."),
  stale_state: t("REJECT.stale_state", "Something changed. Try again."),
  conflict: t("REJECT.conflict", "That clashes with an earlier change."),
  policy_denied: t("REJECT.policy_denied", "The rules here don't allow that."),
  quota: t("REJECT.quota", "A usage limit was reached."),
  rate_limited: t("REJECT.rate_limited", "Too many tries. Wait a moment."),
  integrity_failure: t("REJECT.integrity_failure", "A safety check failed, so this was stopped."),
  unavailable: t("REJECT.unavailable", "OM can't reach what it needs right now."),
  not_found: t("REJECT.not_found", "OM could not find that anymore."),
  too_large: t("REJECT.too_large", "This file is too big to send right now."),
  peer_recovering: t("REJECT.peer_recovering", "They're recovering their account. Message them once it finishes."),
  beacon_too_old: t("REJECT.beacon_too_old", "Update your Beacon first: open Settings, then Your Beacon."),
  not_beacon_owner: t("REJECT.not_beacon_owner", "Only the device you set your Beacon up on can do this."),
};
const withPrefix = (prefix: string): Readonly<Record<RejectReason, string>> =>
  Object.fromEntries(Object.entries(REJECT).map(([k, v]) => [k, `${prefix} ${v}`])) as Record<RejectReason, string>;

const NEEDS_ACTION: Readonly<Record<UserActionCode, string>> = {
  authorize_with_device: t("NEEDS_ACTION.authorize_with_device", "Approve on your other device, then try again."),
  confirm_security_change: t("NEEDS_ACTION.confirm_security_change", "Review and confirm the security change first."),
  reauthenticate: t("NEEDS_ACTION.reauthenticate", "Unlock OM again to continue."),
  update_client: t("NEEDS_ACTION.update_client", "Update OM, then try again."),
};

export const NOTICE_LABELS: Readonly<Record<SecurityNoticeCode, string>> = {
  safety_number_changed: t("NOTICE_LABELS.safety_number_changed", "Their safety number changed. Check it in person before you trust this chat."),
  device_added: t("NOTICE_LABELS.device_added", "A new device was added to this contact's account."),
  unverified_contact: t("NOTICE_LABELS.unverified_contact", "You have not verified this contact yet."),
  session_reset: t("NOTICE_LABELS.session_reset", "Couldn't open a message, so OM asked for it again."),
  message_not_recovered: t("NOTICE_LABELS.message_not_recovered", "Couldn't get a message back. Ask them to send it again."),
  integrity_failure: t("NOTICE_LABELS.integrity_failure", "A safety check failed. Be careful with recent messages."),
};

const timeFormat = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" });
const clockFormat = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });
const withYearFormat = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", month: "short", day: "numeric", year: "numeric" });
/** A message sent today shows only its time; an older one adds the day, and the year once it is not this year. */
function sentAt(ms: number, now: Date = new Date()): string {
  const then = new Date(ms);
  if (then.toDateString() === now.toDateString()) return clockFormat.format(then);
  return (then.getFullYear() === now.getFullYear() ? timeFormat : withYearFormat).format(then);
}
const headingDayFormat = new Intl.DateTimeFormat("en", { weekday: "long", month: "short", day: "numeric" });
const headingYearFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });
/** The heading over a day's messages. */
function dayOf(ms: number, now: Date = new Date()): string {
  const then = new Date(ms);
  if (then.toDateString() === now.toDateString()) return t("dayOf", "Today");
  if (then.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return t("dayOf.2", "Yesterday");
  return (then.getFullYear() === now.getFullYear() ? headingDayFormat : headingYearFormat).format(then);
}
const shortDay = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
/** "at 3:04 PM" today, "Dec 3, 3:04 PM" before that (ADR-0403). */
const lastSeenWhen = (ms: number): string => (new Date(ms).toDateString() === new Date().toDateString() ? t("lastSeenWhen", "at {ms}", { ms: sentAt(ms) }) : sentAt(ms));
/** "0:07", "12:03": a duration for a recording or a voice note. */
const clock = (ms: number): string => { const s = Math.max(0, Math.round(ms / 1000)); return `${String(Math.floor(s / 60))}:${String(s % 60).padStart(2, "0")}`; };
/** "12 KB", "3.4 MB": decimal units, one digit only when it helps. */
function fileSize(bytes: number): string {
  if (bytes < 1000) return t("fileSize", "{bytes} bytes", { bytes: String(bytes) });
  const units = [t("fileSize.units.0", "KB"), t("fileSize.units.1", "MB"), t("fileSize.units.2", "GB")];
  let v = bytes / 1000;
  let u = 0;
  while (v >= 1000 && u < units.length - 1) { v /= 1000; u += 1; }
  return `${v >= 100 || Number.isInteger(v) ? String(Math.round(v)) : v.toFixed(1)} ${units[u] ?? t("fileSize.2", "KB")}`;
}
const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

export const conversationCopy: ConversationCopy = {
  list: {
    label: t("conversationCopy.list.label", "Conversations"),
    empty: t("conversationCopy.list.empty", "No chats yet, say hi to someone"),
    noActivity: t("conversationCopy.list.noActivity", "Say the first hi"),
    joinedByInvite: t("conversationCopy.list.joinedByInvite", "Just joined with your invite"),
    unread: (n) => t("conversationCopy.list.unread", "{n} unread", { n: String(n) }),
    you: t("conversationCopy.list.you", "You:"),
    draft: t("conversationCopy.list.draft", "Draft:"),
    backup: t("conversationCopy.list.backup", "Backup:"),
    securityNotice: t("conversationCopy.list.securityNotice", "Security notice"),
    muted: t("conversationCopy.list.muted", "Muted"), pinned: t("conversationCopy.list.pinned", "Pinned"), markedUnread: t("conversationCopy.list.markedUnread", "Marked as unread"), mentioned: t("conversationCopy.list.mentioned", "You were mentioned"), actions: { close: t("conversationCopy.list.actions.close", "Close"), pin: t("conversationCopy.list.actions.pin", "Pin"), unpin: t("conversationCopy.list.actions.unpin", "Unpin"), markUnread: t("conversationCopy.list.actions.markUnread", "Mark as unread"), markRead: t("conversationCopy.list.actions.markRead", "Mark as read"), folders: t("conversationCopy.list.actions.folders", "Folders"), block: t("conversationCopy.list.actions.block", "Block"), unblock: t("conversationCopy.list.actions.unblock", "Unblock"), archive: t("conversationCopy.list.actions.archive", "Archive"), unarchive: t("conversationCopy.list.actions.unarchive", "Move back to chats"), archived: t("conversationCopy.list.actions.archived", "Archived") },
    showArchived: (count) => t("conversationCopy.list.showArchived", "Archived ({count})", { count: String(count) }),
    archivedLabel: t("conversationCopy.list.archivedLabel", "Archived chats"),
    hideArchived: t("conversationCopy.list.hideArchived", "Back to chats"),
  },
  view: {
    label: t("conversationCopy.view.label", "Messages"),
    empty: t("conversationCopy.view.empty", "Quiet in here, say hi"),
    loadFailed: t("conversationCopy.view.loadFailed", "Couldn't load these messages"),
    incoming: t("conversationCopy.view.incoming", "They said:"),
    outgoing: t("conversationCopy.view.outgoing", "You said:"),
    retry: t("conversationCopy.view.retry", "Try sending again"),
    back: t("conversationCopy.view.back", "Back to chats"),
    formatTime: (ms) => sentAt(ms),
    jump: { newest: t("conversationCopy.view.jump.newest", "Go to newest message"), fresh: t("conversationCopy.view.jump.fresh", "New messages") },
    day: (ms) => dayOf(ms),
    backupStart: t("conversationCopy.view.backupStart", "From your backup file. Not verified"),
    backupEnd: t("conversationCopy.view.backupEnd", "End of backup"),
    backupMark: t("conversationCopy.view.backupMark", "From backup"),
    unread: t("conversationCopy.view.unread", "Unread messages"),
    notHere: t("conversationCopy.view.notHere", "A photo, file or voice message not on this device"),
    byAgent: t("conversationCopy.view.byAgent", "AI agent"),
    forwarded: t("conversationCopy.view.forwarded", "Forwarded"),
    forwardedFrom: t("conversationCopy.view.forwardedFrom", "Forwarded from"),
  },
  reply: {
    action: t("conversationCopy.reply.action", "Reply"),
    replyingTo: (name) => t("conversationCopy.reply.replyingTo", "Replying to {name}", { name }),
    replyingToSelf: t("conversationCopy.reply.replyingToSelf", "Replying to yourself"),
    cancel: t("conversationCopy.reply.cancel", "Cancel reply"),
    inReplyTo: (name) => t("conversationCopy.reply.inReplyTo", "In reply to {name}", { name }),
    inReplyToSelf: t("conversationCopy.reply.inReplyToSelf", "In reply to you"),
    unavailable: t("conversationCopy.reply.unavailable", "Original message unavailable"),
    attachment: t("conversationCopy.reply.attachment", "Attachment"),
    jump: t("conversationCopy.reply.jump", "Go to the original message"),
  },
  change: {
    edit: t("conversationCopy.change.edit", "Edit"),
    editLabel: t("conversationCopy.change.editLabel", "Edit message"),
    save: t("conversationCopy.change.save", "Save"),
    cancel: t("conversationCopy.change.cancel", "Cancel"),
    edited: t("conversationCopy.change.edited", "Edited"),
    editFailed: t("conversationCopy.change.editFailed", "Couldn't send the edit"),
    delete: t("conversationCopy.change.delete", "Delete"),
    deleteTitle: t("conversationCopy.change.deleteTitle", "Delete this message?"),
    deleteForMe: t("conversationCopy.change.deleteForMe", "Delete for me"),
    deleteForMeBody: t("conversationCopy.change.deleteForMeBody", "This device only. Others keep theirs."),
    clear: t("conversationCopy.change.clear", "Clear chat"),
    clearTitle: t("conversationCopy.change.clearTitle", "Clear this chat?"),
    clearBody: t("conversationCopy.change.clearBody", "This device only. Others keep theirs; anything still sending stays."),
    clearDone: t("conversationCopy.change.clearDone", "Chat cleared"),
    clearFailed: t("conversationCopy.change.clearFailed", "Couldn't clear the chat"),
    deleteBody: t("conversationCopy.change.deleteBody", "Delete for me removes it here only. Readers may keep a copy, even after delete for everyone."),
    deleteConfirm: t("conversationCopy.change.deleteConfirm", "Delete for everyone"),
    deleteFailed: t("conversationCopy.change.deleteFailed", "Couldn't delete the message"),
  },
  report: {
    action: t("conversationCopy.report.action", "Report"),
    title: t("conversationCopy.report.title", "Report messages"),
    sends: t("conversationCopy.report.sends", "OM sends nothing. Save the report and give it to whoever you choose"),
    proof: t("conversationCopy.report.proof", "It's a copy from your device, so it can't prove who wrote what"),
    you: t("conversationCopy.report.you", "You"),
    someone: t("conversationCopy.report.someone", "Someone"),
    idsDirect: t("conversationCopy.report.idsDirect", "Includes their name and OM ID"),
    idsGroup: t("conversationCopy.report.idsGroup", "Includes the group's name, and writers' names and OM IDs"),
    files: (n) => (n === 1 ? t("conversationCopy.report.files", "Include the file") : t("conversationCopy.report.files.2", "Include the {n} files", { n: String(n) })),
    filesHint: t("conversationCopy.report.filesHint", "Getting a file can show the sender when you did"),
    getting: t("conversationCopy.report.getting", "Getting files…"),
    filesFailed: (n) => (n === 1 ? t("conversationCopy.report.filesFailed", "Couldn't get 1 file, so only its name is in the report") : t("conversationCopy.report.filesFailed.2", "Couldn't get {n} files, so only their names are in the report", { n: String(n) })),
    disappearing: (n) => (n === 1 ? t("conversationCopy.report.disappearing", "Include 1 disappearing message") : t("conversationCopy.report.disappearing.2", "Include {n} disappearing messages", { n: String(n) })),
    disappearingHint: t("conversationCopy.report.disappearingHint", "The saved copy won't disappear"),
    viewOnce: t("conversationCopy.report.viewOnce", "View-once messages are never included"),
    unclassified: (n) => t("conversationCopy.report.unclassified", "{n} restored {value} left out. OM can't tell if {value2} set to disappear", { n: String(n), value: n === 1 ? t("conversationCopy.report.unclassified.2", "message") : t("conversationCopy.report.unclassified.3", "messages"), value2: n === 1 ? t("conversationCopy.report.unclassified.4", "it was") : t("conversationCopy.report.unclassified.5", "they were") }),
    unavailable: (n) => (n === 1 ? t("conversationCopy.report.unavailable", "1 message can't be reported") : t("conversationCopy.report.unavailable.2", "{n} messages can't be reported", { n: String(n) })),
    nothing: t("conversationCopy.report.nothing", "None of these can go in a report"),
    statement: t("conversationCopy.report.statement", "What happened (optional)"),
    save: t("conversationCopy.report.save", "Save report"),
    share: t("conversationCopy.report.share", "Share"),
    cancel: t("conversationCopy.report.cancel", "Cancel"),
    saved: t("conversationCopy.report.saved", "Report saved"),
    failed: t("conversationCopy.report.failed", "Couldn't make the report"),
    file: {
      title: t("conversationCopy.report.file.title", "OM report"),
      made: (at) => t("conversationCopy.report.file.made", "Made {at}", { at }),
      chat: (name) => t("conversationCopy.report.file.chat", "Chat with {name}", { name }),
      group: (name) => t("conversationCopy.report.file.group", "Group: {name}", { name }),
      account: (id) => t("conversationCopy.report.file.account", "Their OM ID: {id}", { id }),
      happened: t("conversationCopy.report.file.happened", "What happened"),
      messages: t("conversationCopy.report.file.messages", "Messages"),
      me: t("conversationCopy.report.file.me", "Me"),
      someone: t("conversationCopy.report.file.someone", "Someone"),
      writer: (name, id) => t("conversationCopy.report.file.writer", "{name} (OM ID {id})", { name, id }),
      voice: t("conversationCopy.report.file.voice", "Voice note"),
      video: t("conversationCopy.report.file.video", "Video note"),
      location: (place) => t("conversationCopy.report.file.location", "Location: {place}", { place }),
      contact: (name) => t("conversationCopy.report.file.contact", "Shared contact: {name}", { name }),
      link: (url) => t("conversationCopy.report.file.link", "Link: {url}", { url }),
      poll: (options) => t("conversationCopy.report.file.poll", "Poll: {options}", { options }),
      attached: (name, bytes) => t("conversationCopy.report.file.attached", "File: {name}, {bytes} bytes", { name, bytes: String(bytes) }),
      edited: t("conversationCopy.report.file.edited", "Edited"),
      agent: t("conversationCopy.report.file.agent", "Sent by their agent"),
      notSent: t("conversationCopy.report.file.notSent", "Not sent"),
      savedWith: (names) => t("conversationCopy.report.file.savedWith", "Files saved with this report: {names}", { names }),
      fallback: t("conversationCopy.report.file.fallback", "file"),
      privacy: t("conversationCopy.report.file.privacy", "This is a copy from the reporter's own device. Nothing in it is signed, so it can't prove who wrote a message or that nothing was changed. It holds only the messages they picked."),
      software: t("conversationCopy.report.file.software", "--- The same report, for software ---"),
    },
  },
  select: {
    action: t("conversationCopy.select.action", "Select"),
    open: t("conversationCopy.select.open", "Select messages"),
    message: (gist) => t("conversationCopy.select.message", "Select: {gist}", { gist }),
    count: (n) => t("conversationCopy.select.count", "{n} selected", { n: String(n) }),
    forward: t("conversationCopy.select.forward", "Forward"),
    delete: t("conversationCopy.select.delete", "Delete for me"),
    cancel: t("conversationCopy.select.cancel", "Cancel"),
    confirm: (n) => (n === 1 ? t("conversationCopy.select.confirm", "Delete this message from this device?") : t("conversationCopy.select.confirm.2", "Delete {n} messages from this device?", { n: String(n) })),
    failed: t("conversationCopy.select.failed", "Couldn't delete the messages"),
  },
  forward: {
    action: t("conversationCopy.forward.action", "Forward"),
    title: t("conversationCopy.forward.title", "Forward to"),
    to: (n) => t("conversationCopy.forward.to", "Forward to {n}", { n }),
    none: t("conversationCopy.forward.none", "No other chat to forward to"),
    cancel: t("conversationCopy.forward.cancel", "Cancel"),
    preparing: t("conversationCopy.forward.preparing", "Getting the files ready…"),
    mark: t("conversationCopy.forward.mark", "Show “Forwarded from”"),
    done: (n) => t("conversationCopy.forward.done", "Forwarded to {n}", { n }),
    failed: t("conversationCopy.forward.failed", "Couldn't forward the message"),
  },
  folders: { label: t("conversationCopy.folders.label", "Folders"), all: t("conversationCopy.folders.all", "All"), edit: t("conversationCopy.folders.edit", "Edit folders"), title: t("conversationCopy.folders.title", "Folders"), chatTitle: (chat) => t("conversationCopy.folders.chatTitle", "Folders for {chat}", { chat }), newName: t("conversationCopy.folders.newName", "New folder name"), create: t("conversationCopy.folders.create", "Create"), rename: t("conversationCopy.folders.rename", "Rename"), nameOf: (f) => t("conversationCopy.folders.nameOf", "Name of {f}", { f }), remove: (f) => t("conversationCopy.folders.remove", "Delete {f}", { f }), removeAsk: (f) => t("conversationCopy.folders.removeAsk", "Delete {f}? Its chats stay.", { f }), removeConfirm: t("conversationCopy.folders.removeConfirm", "Delete folder"), keep: t("conversationCopy.folders.keep", "Keep"), close: t("conversationCopy.folders.close", "Close"), empty: t("conversationCopy.folders.empty", "No chats in this folder"), line: t("conversationCopy.folders.line", "On this device only"), more: [t("conversationCopy.folders.more.0", "A chat can be in several folders."), t("conversationCopy.folders.more.1", "Deleting a folder keeps its chats."), t("conversationCopy.folders.more.2", "Nobody is told. Each device has its own.")], moreLabel: t("conversationCopy.folders.moreLabel", "About folders") },
  info: { from: t("conversationCopy.info.from", "From"), you: t("conversationCopy.info.you", "You"), edited: t("conversationCopy.info.edited", "Edited"), disappears: t("conversationCopy.info.disappears", "Disappears"), action: t("conversationCopy.info.action", "Info"), title: t("conversationCopy.info.title", "Message info"), close: t("conversationCopy.info.close", "Close"), sent: t("conversationCopy.info.sent", "Sent"), delivered: t("conversationCopy.info.delivered", "Delivery receipt received"), read: t("conversationCopy.info.read", "Read receipt received"), notKept: t("conversationCopy.info.notKept", "Time not recorded"), note: t("conversationCopy.info.note", "Times show when this device got the receipt") },
  notes: {
    title: t("conversationCopy.notes.title", "Notes to self"), back: t("conversationCopy.notes.back", "Back to chats"), onlyHere: t("conversationCopy.notes.onlyHere", "This device only. Not sent, synced or backed up."), input: t("conversationCopy.notes.input", "Write a note"), add: t("conversationCopy.notes.add", "Add"),
    copy: (start) => t("conversationCopy.notes.copy", "Copy note: {start}", { start }), copied: t("conversationCopy.notes.copied", "Copied"), copyFailed: t("conversationCopy.notes.copyFailed", "Couldn't copy the note"),
    remove: (start) => t("conversationCopy.notes.remove", "Delete note: {start}", { start }), deleteConfirm: t("conversationCopy.notes.deleteConfirm", "Delete"), keep: t("conversationCopy.notes.keep", "Keep"), full: t("conversationCopy.notes.full", "Notes are full. Delete one to add more."),
  },
  star: { star: t("conversationCopy.star.star", "Star"), unstar: t("conversationCopy.star.unstar", "Unstar"), marked: t("conversationCopy.star.marked", "Starred"), title: t("conversationCopy.star.title", "Starred messages"), back: t("conversationCopy.star.back", "Back to chats"), empty: t("conversationCopy.star.empty", "No starred messages") },
  messageActions: { title: t("conversationCopy.messageActions.title", "Message options"), close: t("conversationCopy.messageActions.close", "Close"), copyText: t("conversationCopy.messageActions.copyText", "Copy text"), copySelected: t("conversationCopy.messageActions.copySelected", "Copy selected"), selectAll: t("conversationCopy.messageActions.selectAll", "Select all"), copied: t("conversationCopy.messageActions.copied", "Copied"), copyFailed: t("conversationCopy.messageActions.copyFailed", "Couldn't copy the message"), keep: t("conversationCopy.messageActions.keep", "Keep in my storage"), kept: t("conversationCopy.messageActions.kept", "Kept in your storage"), keepFailed: t("conversationCopy.messageActions.keepFailed", "This file couldn't be kept") },
  react: {
    any: {
      more: t("conversationCopy.react.any.more", "More emoji"), title: t("conversationCopy.react.any.title", "Pick an emoji"), close: t("conversationCopy.react.any.close", "Close"), input: t("conversationCopy.react.any.input", "Type any emoji"), recent: t("conversationCopy.react.any.recent", "Recent"), clear: t("conversationCopy.react.any.clear", "Clear recent emoji"),
      groups: [t("conversationCopy.react.any.groups.0", "Smileys"), t("conversationCopy.react.any.groups.1", "Hands and people"), t("conversationCopy.react.any.groups.2", "Hearts"), t("conversationCopy.react.any.groups.3", "Animals and nature"), t("conversationCopy.react.any.groups.4", "Food and drink"), t("conversationCopy.react.any.groups.5", "Activities"), t("conversationCopy.react.any.groups.6", "Travel and places"), t("conversationCopy.react.any.groups.7", "Objects"), t("conversationCopy.react.any.groups.8", "Symbols")],
    },
    action: t("conversationCopy.react.action", "React"),
    picker: t("conversationCopy.react.picker", "Choose a reaction"),
    list: t("conversationCopy.react.list", "Reactions"),
    set: (key) => t("conversationCopy.react.set", "React with {key}", { key }),
    chip: (key, count, mine) => (mine ? t("conversationCopy.react.chip", "{key} {count}, including you. Remove your reaction", { key, count: String(count) }) : t("conversationCopy.react.chip.2", "{key} {count}. Add yours", { key, count: String(count) })),
    failed: t("conversationCopy.react.failed", "Couldn't send the reaction"),
  },
  joinedByInvite: (name) => t("conversationCopy.joinedByInvite", "{name} joined with your invite. They chose that name", { name }),
  lost: { line: (name) => t("conversationCopy.lost.line", "This chat can’t reach {name} anymore. Send them a new invite to continue here.", { name }), invite: t("conversationCopy.lost.invite", "New invite") },
  closed: (name) => t("conversationCopy.closed", "{name} closed this profile. New messages can’t reach them.", { name }),
  contact: {
    report: t("conversationCopy.contact.report", "Report this person"),
    reportHint: t("conversationCopy.contact.reportHint", "A private form on GitHub. Sends nothing from the chat and doesn't block them."),
    open: (name) => t("conversationCopy.contact.open", "About {name}", { name }),
    title: (name) => t("conversationCopy.contact.title", "About {name}", { name }),
    close: t("conversationCopy.contact.close", "Close"),
    theirName: t("conversationCopy.contact.theirName", "Their name"),
    nicknameLabel: t("conversationCopy.contact.nicknameLabel", "Your name for them"),
    allowCalls: t("conversationCopy.contact.allowCalls", "Allow calls"),
    allowCallsFailed: t("conversationCopy.contact.allowCallsFailed", "Couldn’t change this setting."),
    nearby: {
      label: t("conversationCopy.contact.nearby.label", "Find each other on the same Wi-Fi"),
      hint: t("conversationCopy.contact.nearby.hint", "Send straight to each other, even offline. They can tell when you’re nearby."),
      on: t("conversationCopy.contact.nearby.on", "On for this person."),
      off: t("conversationCopy.contact.nearby.off", "Off."),
      notNow: t("conversationCopy.contact.nearby.notNow", "Needs an active chat and Recommended protection"),
      platformUnavailable: t("conversationCopy.contact.nearby.platformUnavailable", "This device can’t do this."),
      partial: t("conversationCopy.contact.nearby.partial", "May not find them every time"),
      failed: t("conversationCopy.contact.nearby.failed", "Couldn’t change this setting."),
      connect: {
        open: t("conversationCopy.contact.nearby.connect.open", "Connect now"),
        intro: t("conversationCopy.contact.nearby.connect.intro", "Side by side: one shows a code, the other scans, then swap"),
        showFirst: t("conversationCopy.contact.nearby.connect.showFirst", "Show my code"),
        scanFirst: t("conversationCopy.contact.nearby.connect.scanFirst", "Scan their code"),
        showHint: t("conversationCopy.contact.nearby.connect.showHint", "They tap “Scan their code” and point at this"),
        showBack: t("conversationCopy.contact.nearby.connect.showBack", "Now they scan this"),
        codeLabel: t("conversationCopy.contact.nearby.connect.codeLabel", "Your code"),
        copyCode: t("conversationCopy.contact.nearby.connect.copyCode", "Copy my code"),
        copied: t("conversationCopy.contact.nearby.connect.copied", "Copied."),
        noCamera: t("conversationCopy.contact.nearby.connect.noCamera", "No camera? Send your code another way and paste theirs."),
        readTheirs: t("conversationCopy.contact.nearby.connect.readTheirs", "Then scan their code"),
        part: (n, total) => t("conversationCopy.contact.nearby.connect.part", "Code {n} of {total}. Let them scan each one.", { n: String(n), total: String(total) }),
        nextPart: t("conversationCopy.contact.nearby.connect.nextPart", "Show the next code"),
        gotPart: (have, total) => t("conversationCopy.contact.nearby.connect.gotPart", "Got {have} of {total}. Now scan the next code on their screen.", { have: String(have), total: String(total) }),
        scan: t("conversationCopy.contact.nearby.connect.scan", "Scan their code"),
        pasteLabel: t("conversationCopy.contact.nearby.connect.pasteLabel", "Or paste their code"),
        pasteUse: t("conversationCopy.contact.nearby.connect.pasteUse", "Use this code"),
        notACode: t("conversationCopy.contact.nearby.connect.notACode", "Not an OM code. Copy all of it."),
        waiting: t("conversationCopy.contact.nearby.connect.waiting", "Connecting…"),
        connected: t("conversationCopy.contact.nearby.connect.connected", "You’re connected! Messages go straight across on this Wi-Fi"),
        wrongCode: t("conversationCopy.contact.nearby.connect.wrongCode", "Wrong or old code. Start again with theirs."),
        connection: t("conversationCopy.contact.nearby.connect.connection", "Couldn’t connect. Check you’re on the same Wi-Fi."),
        notAllowed: t("conversationCopy.contact.nearby.connect.notAllowed", "Turn on “Find each other on the same Wi-Fi” first."),
        tryAgain: t("conversationCopy.contact.nearby.connect.tryAgain", "Try again"),
        cancel: t("conversationCopy.contact.nearby.connect.cancel", "Cancel"),
        close: t("conversationCopy.contact.nearby.connect.close", "Done"),
      },
    },
    mute: {
      heading: t("conversationCopy.contact.mute.heading", "Mute this chat"),
      hint: t("conversationCopy.contact.mute.hint", "This device only. Messages still arrive"),
      hours: t("conversationCopy.contact.mute.hours", "For 8 hours"),
      week: t("conversationCopy.contact.mute.week", "For a week"),
      always: t("conversationCopy.contact.mute.always", "Until I turn it back on"),
      mutedUntil: (until) => t("conversationCopy.contact.mute.mutedUntil", "Muted until {value}.", { value: new Date(until).toLocaleString(intlLocale(), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }),
      mutedAlways: t("conversationCopy.contact.mute.mutedAlways", "Muted until you turn it back on."),
      unmute: t("conversationCopy.contact.mute.unmute", "Unmute"),
    },
    agents: {
      theirs: (name: string) => t("conversationCopy.contact.agents.theirs", "{name} uses an AI agent that can read this chat.", { name }),
      theirsWrites: (name: string) => t("conversationCopy.contact.agents.theirsWrites", "{name} uses an AI agent that can read this chat and help write replies.", { name }),
      theirsSends: (name: string) => t("conversationCopy.contact.agents.theirsSends", "{name} uses an AI agent that can read this chat and send messages in it on its own.", { name }),
      yoursSends: t("conversationCopy.contact.agents.yoursSends", "Your AI agent can read this chat and send messages in it on its own."),
      yours: t("conversationCopy.contact.agents.yours", "Your AI agent can read this chat."),
      yoursWrites: t("conversationCopy.contact.agents.yoursWrites", "Your AI agent can read this chat and help write replies."),
    },
    disappearing: {
      heading: t("conversationCopy.contact.disappearing.heading", "Disappearing messages"),
      hint: t("conversationCopy.contact.disappearing.hint", "Deleted for both, never backed up. They can still copy or photograph."),
      label: t("conversationCopy.contact.disappearing.label", "Delete new messages after"),
      off: t("conversationCopy.contact.disappearing.off", "Off"),
      after: (s: number) => DISAPPEAR_NAMES[s] ?? t("conversationCopy.contact.disappearing.after", "{value} minutes", { value: String(Math.round(s / 60)) }),
      on: (s: number) => t("conversationCopy.contact.disappearing.on", "Messages disappear after {value}.", { value: DISAPPEAR_NAMES[s] ?? t("conversationCopy.contact.disappearing.on.2", "{value} minutes", { value: String(Math.round(s / 60)) }) }),
      changed: (s: number) => (s === 0 ? t("conversationCopy.contact.disappearing.changed", "From here, messages no longer disappear.") : t("conversationCopy.contact.disappearing.changed.2", "From here, messages disappear after {value}.", { value: DISAPPEAR_NAMES[s] ?? t("conversationCopy.contact.disappearing.changed.3", "{value} minutes", { value: String(Math.round(s / 60)) }) })),
      failed: t("conversationCopy.contact.disappearing.failed", "Couldn’t change the timer."),
    },
    remove: {
      button: t("conversationCopy.contact.remove.button", "Delete contact"),
      prompt: t("conversationCopy.contact.remove.prompt", "Delete this contact?"),
      removes: t("conversationCopy.contact.remove.removes", "They and this chat are removed from your devices, with its messages, files and drafts. Messages still waiting to send are not sent."),
      theirs: t("conversationCopy.contact.remove.theirs", "They aren’t told, and they keep their copy. Groups you are both in stay. Backup files you saved still hold the chat."),
      notBlock: t("conversationCopy.contact.remove.notBlock", "This is not a block. If they write again, it arrives as a new message request. After some months this old chat stops receiving."),
      confirm: t("conversationCopy.contact.remove.confirm", "Delete contact"),
      cancel: t("conversationCopy.contact.remove.cancel", "Keep contact"),
      failed: t("conversationCopy.contact.remove.failed", "Couldn't delete the contact"),
    },
    block: {
      heading: t("conversationCopy.contact.block.heading", "Block"),
      hint: t("conversationCopy.contact.block.hint", "They aren’t told. Their messages are dropped."),
      block: t("conversationCopy.contact.block.block", "Block"),
      prompt: t("conversationCopy.contact.block.prompt", "Block them? Messages sent while blocked are lost."),
      confirm: t("conversationCopy.contact.block.confirm", "Block"),
      cancel: t("conversationCopy.contact.block.cancel", "Keep talking"),
      blockedNow: t("conversationCopy.contact.block.blockedNow", "Blocked. You won’t see or send messages."),
      unblock: t("conversationCopy.contact.block.unblock", "Unblock"),
      unblockHint: t("conversationCopy.contact.block.unblockHint", "Messages sent while blocked don’t come back"),
      failed: t("conversationCopy.contact.block.failed", "That didn’t go through. Try again."),
    },
    organize: {
      heading: t("conversationCopy.contact.organize.heading", "Pin and unread"),
      hint: t("conversationCopy.contact.organize.hint", "Stays at the top of your list, on this device only"),
      pin: t("conversationCopy.contact.organize.pin", "Pin to top"),
      unpin: t("conversationCopy.contact.organize.unpin", "Unpin"),
      markUnread: t("conversationCopy.contact.organize.markUnread", "Mark as unread"), folders: t("conversationCopy.contact.organize.folders", "Folders")
    },
    archive: {
      heading: t("conversationCopy.contact.archive.heading", "Archive this chat"),
      hint: t("conversationCopy.contact.archive.hint", "A new message brings it back unless muted"),
      archive: t("conversationCopy.contact.archive.archive", "Archive"),
      unarchive: t("conversationCopy.contact.archive.unarchive", "Move back to chats"),
      archivedNow: t("conversationCopy.contact.archive.archivedNow", "This chat is archived on this device."),
    },
    typing: {
      heading: t("conversationCopy.contact.typing.heading", "Typing"),
      scope: t("conversationCopy.contact.typing.scope", "All chats on this device. Shows only on a direct connection, so rarely."),
      sendLabel: t("conversationCopy.contact.typing.sendLabel", "Let people see when I’m typing"),
      sendHint: t("conversationCopy.contact.typing.sendHint", "They see you writing, even if you don't send"),
      showLabel: t("conversationCopy.contact.typing.showLabel", "Show when someone is typing"),
      showHint: t("conversationCopy.contact.typing.showHint", "A short line while they write"),
      maximumWarning: t("conversationCopy.contact.typing.maximumWarning", "You use Maximum Privacy. This shows them when you're active."),
      maximumConfirm: t("conversationCopy.contact.typing.maximumConfirm", "Turn on anyway"),
      keepOff: t("conversationCopy.contact.typing.keepOff", "Keep it off"),
      failed: t("conversationCopy.contact.typing.failed", "Couldn’t change this setting."),
    },
    nicknamePlaceholder: t("conversationCopy.contact.nicknamePlaceholder", "A nickname only you see"),
    nicknameHint: t("conversationCopy.contact.nicknameHint", "Only you see this"),
    save: t("conversationCopy.contact.save", "Save"),
    clear: t("conversationCopy.contact.clear", "Remove nickname"),
    saved: t("conversationCopy.contact.saved", "All saved"),
    cleared: t("conversationCopy.contact.cleared", "Removed."),
    invalid: t("conversationCopy.contact.invalid", "Use 64 letters or fewer, no hidden characters"),
    failed: t("conversationCopy.contact.failed", "Not saved. Try again."),
    verification: {
      open: t("conversationCopy.contact.verification.open", "Verify account"),
      hint: t("conversationCopy.contact.verification.hint", "In person, ask them to open Verify account"),
      theirAccount: t("conversationCopy.contact.verification.theirAccount", "Their account ID"),
      ownAccount: t("conversationCopy.contact.verification.ownAccount", "Your account ID"),
      input: t("conversationCopy.contact.verification.input", "Account ID they give you"),
      check: t("conversationCopy.contact.verification.check", "Check account ID"),
      invalid: t("conversationCopy.contact.verification.invalid", "Enter the full account ID."),
      match: t("conversationCopy.contact.verification.match", "The account IDs match."),
      mismatch: t("conversationCopy.contact.verification.mismatch", "IDs differ. Check with them before trusting this chat."),
    },
  },
  delivery: {
    pending: t("conversationCopy.delivery.pending", "Sending"),
    pendingNetwork: t("conversationCopy.delivery.pendingNetwork", "Waiting for a connection"),
    pendingReconciliation: t("conversationCopy.delivery.pendingReconciliation", "Checking whether it arrived"),
    waitingForPeerRecovery: t("conversationCopy.delivery.waitingForPeerRecovery", "Waiting until their new device is confirmed"),
    sent: t("conversationCopy.delivery.sent", "Sent"),
    delivered: t("conversationCopy.delivery.delivered", "Delivered"),
    read: t("conversationCopy.delivery.read", "Read"),
    rejected: withPrefix(t("conversationCopy.delivery.rejected", "Not sent.")),
  },
  contactCard: {
    title: t("conversationCopy.contactCard.title", "Shared contact"),
    heading: (n) => t("conversationCopy.contactCard.heading", "Shared contact: {n}", { n }),
    unchecked: t("conversationCopy.contactCard.unchecked", "They chose this name. Check with the sender."),
    sameName: t("conversationCopy.contactCard.sameName", "A contact already has a similar name"),
    connect: t("conversationCopy.contactCard.connect", "Connect"),
    requested: t("conversationCopy.contactCard.requested", "Request on its way"),
    contact: t("conversationCopy.contactCard.contact", "Already in your contacts"),
    own: t("conversationCopy.contactCard.own", "This is your card"),
    expired: t("conversationCopy.contactCard.expired", "This card has expired. Ask for it again."),
    failed: t("conversationCopy.contactCard.failed", "Couldn't connect. They may have turned sharing off."),
    share: t("conversationCopy.contactCard.share", "Share contact"),
    shareTo: t("conversationCopy.contactCard.shareTo", "Share with"),
    introduce: (n) => t("conversationCopy.contactCard.introduce", "Tell {n} it's from you", { n }),
    introduces: (n) => t("conversationCopy.contactCard.introduces", "{n} will see who shared this", { n }),
    to: (n) => t("conversationCopy.contactCard.to", "Share with {n}", { n }),
    none: t("conversationCopy.contactCard.none", "No other chat to share with"),
    sent: (n) => t("conversationCopy.contactCard.sent", "Shared with {n}", { n }),
    shareFailed: t("conversationCopy.contactCard.shareFailed", "Couldn't share the contact"),
    setting: { heading: t("conversationCopy.contactCard.setting.heading", "Contact sharing"), label: t("conversationCopy.contactCard.setting.label", "Let contacts share my contact"), hint: t("conversationCopy.contactCard.setting.hint", "Contacts can pass your card on"), moreLabel: t("conversationCopy.contactCard.setting.moreLabel", "About contact sharing"), more: [t("conversationCopy.contactCard.setting.more.0", "Only your name is on the card. Turning this off stops every card already shared.")], failed: t("conversationCopy.contactCard.setting.failed", "Could not change this.") },
  },
  forwardSettings: {
    showSender: {
      heading: t("conversationCopy.forwardSettings.showSender.heading", "Forwarding"),
      label: t("conversationCopy.forwardSettings.showSender.label", "Show “Forwarded from” on my forwards"),
      hint: t("conversationCopy.forwardSettings.showSender.hint", "You can change it for each forward"),
      moreLabel: t("conversationCopy.forwardSettings.showSender.moreLabel", "About forwarding"),
      more: [t("conversationCopy.forwardSettings.showSender.more.0", "The name is the one the first writer gave themselves, never your name for them."), t("conversationCopy.forwardSettings.showSender.more.1", "In a group, only people in your contacts are named.")],
      failed: t("conversationCopy.forwardSettings.showSender.failed", "OM could not change this. Try again."),
    },
    allowMyName: {
      heading: t("conversationCopy.forwardSettings.allowMyName.heading", "Your name on forwards"),
      label: t("conversationCopy.forwardSettings.allowMyName.label", "Let forwards of my messages show my name"),
      hint: t("conversationCopy.forwardSettings.allowMyName.hint", "Off asks others to leave your name out"),
      moreLabel: t("conversationCopy.forwardSettings.allowMyName.moreLabel", "About your name on forwards"),
      more: [t("conversationCopy.forwardSettings.allowMyName.more.0", "It is a request. An app that is not OM can ignore it."), t("conversationCopy.forwardSettings.allowMyName.more.1", "A name on a forward cannot be checked."), t("conversationCopy.forwardSettings.allowMyName.more.2", "Older messages are covered once you write in that chat again.")],
      failed: t("conversationCopy.forwardSettings.allowMyName.failed", "OM could not change this. Try again."),
    },
  },
  readReceipts: {
    heading: t("conversationCopy.readReceipts.heading", "Read receipts"),
    label: t("conversationCopy.readReceipts.label", "Send and see read receipts"),
    hint: t("conversationCopy.readReceipts.hint", "Both ways, or not at all"),
    moreLabel: t("conversationCopy.readReceipts.moreLabel", "About read receipts"),
    more: [t("conversationCopy.readReceipts.more.0", "One-to-one chats only, when you both turn it on."), t("conversationCopy.readReceipts.more.1", "Starts with new messages. This device only.")],
    unavailable: t("conversationCopy.readReceipts.unavailable", "Off at your protection level. Choose Recommended."),
    failed: t("conversationCopy.readReceipts.failed", "OM could not change this. Try again."),
  },
  presence: {
    online: t("conversationCopy.presence.online", "Online"),
    lastSeen: (at) => t("conversationCopy.presence.lastSeen", "Last seen {at}", { at: lastSeenWhen(at) }),
    setting: {
      heading: t("conversationCopy.presence.setting.heading", "Online and last seen"),
      label: t("conversationCopy.presence.setting.label", "Show when I'm online, and see others"),
      hint: t("conversationCopy.presence.setting.hint", "Both ways, or not at all"),
      moreLabel: t("conversationCopy.presence.setting.moreLabel", "About online and last seen"),
      more: [t("conversationCopy.presence.setting.more.0", "One-to-one chats only, when you both turn it on."), t("conversationCopy.presence.setting.more.1", "Your Beacon keeps your last seen time, and theirs can tell when you look."), t("conversationCopy.presence.setting.more.2", "Older Beacons show nothing. This device only.")],
      unavailable: t("conversationCopy.presence.setting.unavailable", "Off at your protection level. Choose Recommended."),
      failed: t("conversationCopy.presence.setting.failed", "OM could not change this. Try again."),
    },
  },
  typingNow: (name) => t("conversationCopy.typingNow", "{name} is typing", { name }),
  composer: {
    label: t("conversationCopy.composer.label", "Message"),
    placeholder: t("conversationCopy.composer.placeholder", "Write a message"),
    send: t("conversationCopy.composer.send", "Send"),
    more: t("conversationCopy.composer.more", "More"),
    moreClose: t("conversationCopy.composer.moreClose", "Close"),
    sendFailed: t("conversationCopy.composer.sendFailed", "Not sent. Your text is still here."),
    rejected: withPrefix(t("conversationCopy.composer.rejected", "Not sent.")),
    peerRecovering: (name) => t("conversationCopy.composer.peerRecovering", "Not sent. {name} is recovering their account; you can message them once it finishes.", { name }),
    needsAction: NEEDS_ACTION,
  },
  relationship: {
    awaiting_acceptance: t("conversationCopy.relationship.awaiting_acceptance", "Waiting for them to accept"),
    accepted_unbound: t("conversationCopy.relationship.accepted_unbound", "Setting up. Not verified yet; you can send once it's done."),
    establishing: t("conversationCopy.relationship.establishing", "Almost ready"),
    restored: t("conversationCopy.relationship.restored", "Restored copy: read-only, not verified. Ask for a new invite to chat."),
  },
  pressure: {
    notice: t("conversationCopy.pressure.notice", "Many strangers are asking. People you invited can still reach you."),
  },
  request: {
    heading: t("conversationCopy.request.heading", "Message request"),
    unknownSender: t("conversationCopy.request.unknownSender", "Not in your contacts"),
    cardHint: t("conversationCopy.request.cardHint", "From a shared contact card. Accept only if you know them."),
    introducedBy: (n) => t("conversationCopy.request.introducedBy", "Introduced by {n}", { n }),
    hint: t("conversationCopy.request.hint", "They opened your invite. Accept only if you know them."),
    unverified: t("conversationCopy.request.unverified", "Unverified"),
    accept: t("conversationCopy.request.accept", "Accept"),
    ignore: t("conversationCopy.request.ignore", "Ignore for now"),
    block: t("conversationCopy.request.block", "Block"),
    added: t("conversationCopy.request.added", "Added"),
    undo: t("conversationCopy.request.undo", "Undo"),
    addressHint: t("conversationCopy.request.addressHint", "From your public address. Accept only if you know them."),
    blockCancel: t("conversationCopy.request.blockCancel", "Cancel"),
    report: t("conversationCopy.request.report", "Report"),
    reportPrompt: t("conversationCopy.request.reportPrompt", "Report them? OM blocks them, then opens a private GitHub form with nothing from your chat."),
    reportConfirm: t("conversationCopy.request.reportConfirm", "Block and report"),
    reportDone: t("conversationCopy.request.reportDone", "Blocked. You can now describe what happened."),
    reportLink: t("conversationCopy.request.reportLink", "Open the private report form"),
    pending: t("conversationCopy.request.pending", "Working on it"),
    done: t("conversationCopy.request.done", "Done"),
    rejected: withPrefix(t("conversationCopy.request.rejected", "Could not finish.")),
    failed: t("conversationCopy.request.failed", "Something went wrong. Try again."),
  },
  notices: NOTICE_LABELS,
  attachments: {
    attach: t("conversationCopy.attachments.attach", "Attach a file"),
    recordVoice: t("conversationCopy.attachments.recordVoice", "Record a voice note"),
    recordVideo: t("conversationCopy.attachments.recordVideo", "Record a video message"),
    shareLocation: t("conversationCopy.attachments.shareLocation", "Share your location"),
    live: liveEn,
    removeStaged: (name) => t("conversationCopy.attachments.removeStaged", "Remove {name}", { name }),
    tray: t("conversationCopy.attachments.tray", "Ready to send"),
    waiting: t("conversationCopy.attachments.waiting", "Waiting to send the files"),
    size: fileSize,
    fullQuality: t("conversationCopy.attachments.fullQuality", "Send in full quality"),
    fullQualityNote: t("conversationCopy.attachments.fullQualityNote", "Includes hidden details, like where the photo was taken"),
    heicAsFile: t("conversationCopy.attachments.heicAsFile", "HEIC goes as is, with hidden details like location"),
    tooBig: (max) => (max === null ? t("conversationCopy.attachments.tooBig", "This file is too big to send") : t("conversationCopy.attachments.tooBig.2", "Too big. Send files up to {max}.", { max: fileSize(max) })),
    tooMany: (max) => t("conversationCopy.attachments.tooMany", "Up to {max} files at a time. Send these first", { max: String(max) }),
    refusal: (r) => {
      switch (r.error) {
        case "too_large": return r.max > 0 ? t("conversationCopy.attachments.refusal", "Too big. Send files up to {max}.", { max: fileSize(r.max) }) : t("conversationCopy.attachments.refusal.2", "This file is too big to send");
        case "storage_full": return t("conversationCopy.attachments.refusal.3", "No room for files right now. Try later.");
        case "no_blob_store": return t("conversationCopy.attachments.refusal.4", "Files cannot be sent from here yet.");
        case "empty": return t("conversationCopy.attachments.refusal.5", "That file is empty.");
        case "invalid": return t("conversationCopy.attachments.refusal.6", "That file cannot be sent.");
        case "unsupported": return t("conversationCopy.attachments.refusal.7", "This version of OM cannot send files here yet.");
        case "not_found": return t("conversationCopy.attachments.refusal.8", "No longer available. Ask them to resend.");
        case "integrity_failure": return t("conversationCopy.attachments.refusal.9", "Arrived damaged. Ask them to resend.");
        case "unavailable": return t("conversationCopy.attachments.refusal.10", "Couldn't get the file. Check your connection.");
        case "asked_own_device": return t("conversationCopy.attachments.refusal.11", "Asked your other device. Open OM there, then try again.");
      }
    },
    file: t("conversationCopy.attachments.file", "File"),
    uploading: t("conversationCopy.attachments.uploading", "Uploading"),
    keptUntil: (when) => t("conversationCopy.attachments.keptUntil", "Kept for them until {when}", { when }),
    download: (name) => t("conversationCopy.attachments.download", "Download {name}", { name }),
    downloading: t("conversationCopy.attachments.downloading", "Downloading"),
    photo: { open: t("conversationCopy.attachments.photo.open", "View"), tile: t("conversationCopy.attachments.photo.tile", "Photo"), tap: t("conversationCopy.attachments.photo.tap", "Tap to see"), view: (name) => t("conversationCopy.attachments.photo.view", "View {name}", { name }), title: (n, total) => t("conversationCopy.attachments.photo.title", "Photo {n} of {total}", { n: String(n), total: String(total) }), previous: t("conversationCopy.attachments.photo.previous", "Previous"), next: t("conversationCopy.attachments.photo.next", "Next"), zoom: t("conversationCopy.attachments.photo.zoom", "Zoom"), save: t("conversationCopy.attachments.photo.save", "Save"), close: t("conversationCopy.attachments.photo.close", "Close") },
    downloaded: t("conversationCopy.attachments.downloaded", "Download started"),
    saved: t("conversationCopy.attachments.saved", "Saved"),
    notSaved: t("conversationCopy.attachments.notSaved", "Not saved. Try again"),
    formatDay: (ms) => shortDay.format(new Date(ms)),
    direct: {
      tooBigNotSent: (limit) => (limit === null || limit <= 0 ? t("conversationCopy.attachments.direct.tooBigNotSent", "Not sent: too big") : t("conversationCopy.attachments.direct.tooBigNotSent.2", "Not sent: too big. The limit is {limit}.", { limit: fileSize(limit) })),
      offer: t("conversationCopy.attachments.direct.offer", "Send it straight to them while they're online. Nothing is kept."),
      send: t("conversationCopy.attachments.direct.send", "Send it straight to them"),
      unavailable: t("conversationCopy.attachments.direct.unavailable", "Direct sending isn't on this device yet"),
      alone: t("conversationCopy.attachments.direct.alone", "Send it on its own. Remove the other files."),
      keepOpen: t("conversationCopy.attachments.direct.keepOpen", "Keep OM open on both phones, on the same Wi-Fi, until it arrives."),
      tooBigDirect: (limit) => t("conversationCopy.attachments.direct.tooBigDirect", "Not sent: too big. Straight to them, a file can be up to {limit}.", { limit: fileSize(limit) }),
      busy: t("conversationCopy.attachments.direct.busy", "Not sent. Wait for the files you're already sending, or take them back."),
      needNearby: t("conversationCopy.attachments.direct.needNearby", "To send it straight to them, turn on same Wi-Fi for this contact."),
      waiting: t("conversationCopy.attachments.direct.waiting", "Waiting for them to be online"),
      waitingNoWay: t("conversationCopy.attachments.direct.waitingNoWay", "Not sent. Direct sending isn't on this device yet."),
      sending: t("conversationCopy.attachments.direct.sending", "Sending to them now"),
      peerSaysReceived: t("conversationCopy.attachments.direct.peerSaysReceived", "They say they have it. Waiting for their device to confirm."),
      delivered: t("conversationCopy.attachments.direct.delivered", "Their device has it. Nothing is kept."),
      notConfirmed: t("conversationCopy.attachments.direct.notConfirmed", "They say they got it, but OM couldn't check. Resend if needed."),
      sendAgain: t("conversationCopy.attachments.direct.sendAgain", "Send again"),
      notOffered: t("conversationCopy.attachments.direct.notOffered", "No longer offered"),
      withdraw: t("conversationCopy.attachments.direct.withdraw", "Take it back"),
      withdrawing: t("conversationCopy.attachments.direct.withdrawing", "Taking it back"),
      availableWhileOnline: t("conversationCopy.attachments.direct.availableWhileOnline", "Available while they are online"),
      cannotGet: t("conversationCopy.attachments.direct.cannotGet", "This device can't receive direct files yet"),
    },
    viewOnce: { toggle: t("conversationCopy.attachments.viewOnce.toggle", "View once"), hint: t("conversationCopy.attachments.viewOnce.hint", "Opens once. A screenshot can still keep it"), groupHint: t("conversationCopy.attachments.viewOnce.groupHint", "Opens once each. A screenshot can still keep it"), photo: t("conversationCopy.attachments.viewOnce.photo", "View once photo"), video: t("conversationCopy.attachments.viewOnce.video", "View once video"), voice: t("conversationCopy.attachments.viewOnce.voice", "View once voice note"), open: t("conversationCopy.attachments.viewOnce.open", "Open once"), opened: t("conversationCopy.attachments.viewOnce.opened", "Opened"), closing: t("conversationCopy.attachments.viewOnce.closing", "You cannot open it again after you close this"), noWords: t("conversationCopy.attachments.viewOnce.noWords", "A view once message goes without words or a reply"), failed: t("conversationCopy.attachments.viewOnce.failed", "It could not be opened. Try again") },
    gif: { play: t("conversationCopy.attachments.gif.play", "Play"), stop: t("conversationCopy.attachments.gif.stop", "Stop"), playName: (name) => t("conversationCopy.attachments.gif.playName", "Play {name}", { name }), stopName: (name) => t("conversationCopy.attachments.gif.stopName", "Stop {name}", { name }) },
    voice: {
      recording: t("conversationCopy.attachments.voice.recording", "Recording"),
      elapsed: clock,
      stop: t("conversationCopy.attachments.voice.stop", "Stop recording"),
      discard: t("conversationCopy.attachments.voice.discard", "Discard"),
      note: t("conversationCopy.attachments.voice.note", "Voice note"),
      review: t("conversationCopy.attachments.voice.review", "Listen before you send"),
      play: t("conversationCopy.attachments.voice.play", "Play voice note"),
      loading: t("conversationCopy.attachments.voice.loading", "Opening voice note"),
      denied: t("conversationCopy.attachments.voice.denied", "Allow the microphone in your browser settings to record"),
      failed: t("conversationCopy.attachments.voice.failed", "Recording did not start. Try again."),
      nothing: t("conversationCopy.attachments.voice.nothing", "Nothing was recorded."),
      duration: clock,
    },
    videoNote: { recording: t("conversationCopy.attachments.videoNote.recording", "Recording video"), note: t("conversationCopy.attachments.videoNote.note", "Video message"), review: t("conversationCopy.attachments.videoNote.review", "Watch before you send"), play: t("conversationCopy.attachments.videoNote.play", "Play video message"), loading: t("conversationCopy.attachments.videoNote.loading", "Opening video message"), denied: t("conversationCopy.attachments.videoNote.denied", "Allow camera and microphone in your browser settings to record"), failed: t("conversationCopy.attachments.videoNote.failed", "Recording did not start. Try again.") },
    linkPreview: { card: (host: string) => t("conversationCopy.attachments.linkPreview.card", "Link preview from {host}", { host }), offer: t("conversationCopy.attachments.linkPreview.offer", "Add link preview"), titleLabel: t("conversationCopy.attachments.linkPreview.titleLabel", "Preview title"), remove: t("conversationCopy.attachments.linkPreview.remove", "Remove preview"), setting: { heading: t("conversationCopy.attachments.linkPreview.setting.heading", "Link previews"), label: t("conversationCopy.attachments.linkPreview.setting.label", "Offer a preview for links I send"), hint: t("conversationCopy.attachments.linkPreview.setting.hint", "OM never opens the link. Off in disappearing chats.") } },
    location: {
      heading: t("conversationCopy.attachments.location.heading", "Share your location?"),
      asking: t("conversationCopy.attachments.location.asking", "Finding where you are"),
      confirm: t("conversationCopy.attachments.location.confirm", "Sends where you are now, once"),
      send: t("conversationCopy.attachments.location.send", "Send location"),
      cancel: t("conversationCopy.attachments.location.cancel", "Cancel"),
      denied: t("conversationCopy.attachments.location.denied", "Allow location in your browser settings"),
      unavailable: t("conversationCopy.attachments.location.unavailable", "Couldn't find your location. Try again."),
      openInMaps: t("conversationCopy.attachments.location.openInMaps", "Open in maps"),
      card: t("conversationCopy.attachments.location.card", "Location"),
      accuracy: (m) => t("conversationCopy.attachments.location.accuracy", "About {m}", { m: plural(m, t("conversationCopy.attachments.location.accuracy.2", "metre"), t("conversationCopy.attachments.location.accuracy.3", "metres")) }),
      point: (lat, lon) => `${lat}, ${lon}`,
    },
  },
  richText: {
    opensExternally: t("conversationCopy.richText.opensExternally", "(opens a website outside OM)"),
    unsupported: t("conversationCopy.richText.unsupported", "[content this version cannot show]"),
    truncated: t("conversationCopy.richText.truncated", "[message shortened]"),
    attachment: t("conversationCopy.richText.attachment", "[attachment]"),
    unsafeLink: t("conversationCopy.richText.unsafeLink", "[link turned off]"),
    showHidden: t("conversationCopy.richText.showHidden", "Show hidden text"),
    mentionsYou: t("conversationCopy.richText.mentionsYou", "(mentions you)"),
  },
  status: statusEn,
  schedule: {
    action: t("conversationCopy.schedule.action", "Schedule for later"), title: t("conversationCopy.schedule.title", "Schedule this message"), when: t("conversationCopy.schedule.when", "Send at"), confirm: t("conversationCopy.schedule.confirm", "Schedule"), cancel: t("conversationCopy.schedule.cancel", "Cancel"),
    deviceNote: t("conversationCopy.schedule.deviceNote", "Sends while OM is open here, or next time you open it"),
    pastTime: t("conversationCopy.schedule.pastTime", "Choose a time at least a minute from now."), tooMany: t("conversationCopy.schedule.tooMany", "You have too many scheduled messages. Cancel one first."), tooLong: t("conversationCopy.schedule.tooLong", "This message is too long to schedule."), listLabel: t("conversationCopy.schedule.listLabel", "Scheduled messages"),
    item: (when) => t("conversationCopy.schedule.item", "scheduled for {when}", { when }), cancelItem: (excerpt) => t("conversationCopy.schedule.cancelItem", "Cancel scheduled message: {excerpt}", { excerpt }), editItem: (excerpt) => t("conversationCopy.schedule.editItem", "Edit scheduled message: {excerpt}", { excerpt }),
    late: (excerpt) => t("conversationCopy.schedule.late", "Sent late: {excerpt}. This device was not open at the time.", { excerpt }), dropped: (excerpt) => t("conversationCopy.schedule.dropped", "Not sent: {excerpt}. The chat can no longer receive it.", { excerpt }), reply: t("conversationCopy.schedule.reply", "Reply"), dismiss: t("conversationCopy.schedule.dismiss", "Dismiss"),
    filesTooBig: t("conversationCopy.schedule.filesTooBig", "Too many files are waiting. Cancel one first."), filesWaiting: t("conversationCopy.schedule.filesWaiting", "Send or remove the files in the box first."), notHeld: t("conversationCopy.schedule.notHeld", "The files could not be kept on this device."),
  },
  mentions: {
    listLabel: t("conversationCopy.mentions.listLabel", "People you can mention"),
    matches: (count) => (count === 1 ? t("conversationCopy.mentions.matches", "1 person matches") : t("conversationCopy.mentions.matches.2", "{count} people match", { count: String(count) })),
    none: t("conversationCopy.mentions.none", "No one matches"),
    sameName: (name, index, of) => t("conversationCopy.mentions.sameName", "{name} ({index} of {of})", { name, index: String(index), of: String(of) }),
    everyone: t("conversationCopy.mentions.everyone", "Everyone in this group"),
    you: t("conversationCopy.mentions.you", "(mentions you)"),
  },
};

const METHOD: Readonly<Record<WrappingMethod, string>> = {
  "webauthn-prf": t("METHOD.webauthn-prf", "Protected by a passkey: fingerprint, face, code or password manager."),
  "device-key": t("METHOD.device-key", "Your chats open here without a fingerprint or code"),
};
const WRAPPING_REASON: Readonly<Record<WrappingReason, string>> = {
  prf_verified: t("WRAPPING_REASON.prf_verified", "Your passkey works for locking data."),
  device_key_requested: t("WRAPPING_REASON.device_key_requested", "A browser-held key was chosen."),
  webauthn_absent: t("WRAPPING_REASON.webauthn_absent", "No passkeys here, so the browser holds the key."),
  prf_not_enabled: t("WRAPPING_REASON.prf_not_enabled", "Your passkey can't lock data, so the browser holds the key."),
  prf_no_output: t("WRAPPING_REASON.prf_no_output", "Your passkey couldn't lock data, so the browser holds the key."),
  webauthn_create_failed: t("WRAPPING_REASON.webauthn_create_failed", "Couldn't make a passkey, so the browser holds the key."),
  webauthn_get_failed: t("WRAPPING_REASON.webauthn_get_failed", "Couldn't check your passkey, so the browser holds the key."),
};
const LIMITS: Readonly<Record<LimitCode, string>> = {
  secure_surface_unavailable: t("LIMITS.secure_surface_unavailable", "Screenshots and recording can't be blocked here."),
  backup_exclusion_unavailable: t("LIMITS.backup_exclusion_unavailable", "OM data may be in device backups."),
  clipboard_sensitive_unsupported: t("LIMITS.clipboard_sensitive_unsupported", "Other apps can read what you copy."),
  clipboard_unavailable: t("LIMITS.clipboard_unavailable", "Copying is not available here."),
  notification_removal_unavailable: t("LIMITS.notification_removal_unavailable", "OM cannot remove notifications after they appear."),
  notification_removal_partial: t("LIMITS.notification_removal_partial", "OM can only sometimes remove notifications after they appear."),
  input_privacy_partial: t("LIMITS.input_privacy_partial", "This browser may learn from what you type."),
  input_privacy_unavailable: t("LIMITS.input_privacy_unavailable", "This browser's suggestions can see your typing."),
  background_push_none: t("LIMITS.background_push_none", "OM cannot alert you while it is closed."),
  local_discovery_not_automatic: t("LIMITS.local_discovery_not_automatic", "Nearby devices are not found automatically."),
  local_discovery_unavailable: t("LIMITS.local_discovery_unavailable", "Finding nearby devices is not available here."),
  call_system_integration_unavailable: t("LIMITS.call_system_integration_unavailable", "Calls will not show in your phone's call screen."),
};
const STAGE: Readonly<Record<VaultStage, string>> = {
  enroll_create: t("STAGE.enroll_create", "Confirm once more to create your passkey."),
  enroll_verify: t("STAGE.enroll_verify", "Confirm once more to check your passkey."),
  unlock: t("STAGE.unlock", "Confirm once more to unlock."),
  rotate_unwrap: t("STAGE.rotate_unwrap", "Confirm once more to change the lock."),
};
const VAULT_ERROR: Readonly<Record<VaultErrorReason, string>> = {
  invalid_profile_id: t("VAULT_ERROR.invalid_profile_id", "That identity is not valid."),
  invalid_purpose: t("VAULT_ERROR.invalid_purpose", "That use of the lock is not valid."),
  invalid_key: t("VAULT_ERROR.invalid_key", "That key is not valid."),
  not_found: t("VAULT_ERROR.not_found", "No locked data was found for this identity."),
  corrupt: t("VAULT_ERROR.corrupt", "Your chats on this device are damaged."),
  locked: t("VAULT_ERROR.locked", "Your chats are locked. Open them first."),
  already_exists: t("VAULT_ERROR.already_exists", "This browser already has chats saved for this person."),
  conflict: t("VAULT_ERROR.conflict", "Another OM window is doing this. Close it and try again."),
  needs_user_gesture: t("VAULT_ERROR.needs_user_gesture", "Press the button again to continue."),
  ceremony_failed: t("VAULT_ERROR.ceremony_failed", "The passkey prompt didn't finish."),
  prf_unavailable: t("VAULT_ERROR.prf_unavailable", "Your passkey could not protect your chats."),
  unwrap_failed: t("VAULT_ERROR.unwrap_failed", "Your chats could not be opened."),
  unsupported_factor: t("VAULT_ERROR.unsupported_factor", "That way of opening your chats is not supported here."),
  passphrase_required: t("VAULT_ERROR.passphrase_required", "Enter your password to open your chats."),
  wrong_passphrase: t("VAULT_ERROR.wrong_passphrase", "That password is not right. Try again."),
  unsupported_platform: t("VAULT_ERROR.unsupported_platform", "This browser can't protect your chats. Try another one."),
  malformed: t("VAULT_ERROR.malformed", "Your protected chats could not be read."),
  unsupported_version: t("VAULT_ERROR.unsupported_version", "Your chats were saved by a newer version of OM. Update OM to open them."),
  wrong_purpose: t("VAULT_ERROR.wrong_purpose", "The locked data was used in the wrong place."),
  integrity_failure: t("VAULT_ERROR.integrity_failure", "A safety check failed, so OM didn't open your chats."),
  crypto_failed: t("VAULT_ERROR.crypto_failed", "This browser could not finish protecting your chats."),
  storage_failed: t("VAULT_ERROR.storage_failed", "This browser could not save your chats."),
  delete_unverified: t("VAULT_ERROR.delete_unverified", "OM could not confirm the data was removed."),
};
/** What a probe of a typed address can say, shared by Settings > Message delivery and the first-run setup page. */
const HOME_INVALID: HomeCopy["invalid"] = {
  malformed: t("HOME_INVALID.malformed", "Not a web address. Start with https://."),
  not_https: t("HOME_INVALID.not_https", "Start the address with https://."),
  credentials: t("HOME_INVALID.credentials", "The address cannot contain a username or password."),
  query_or_fragment: t("HOME_INVALID.query_or_fragment", "Remove the ? or # and what follows."),
};

const HOME_RESULT: HomeCopy["result"] = {
  ok: (id) => t("HOME_RESULT.ok", "This address answered and calls itself “{id}”.", { id }),
  health: {
    healthy: t("HOME_RESULT.health.healthy", "It reports that it is working normally."),
    degraded: t("HOME_RESULT.health.degraded", "Reduced service: messages may be late."),
    unhealthy: t("HOME_RESULT.health.unhealthy", "It says it isn't working. Try later."),
    unknown: t("HOME_RESULT.health.unknown", "It doesn't say whether it's working."),
  },
  unreachable: t("HOME_RESULT.unreachable", "Couldn't reach it. Check the address and your connection."),
  failing: (status) => t("HOME_RESULT.failing", "Server error ({status}). Try again later.", { status: String(status) }),
  notAHome: t("HOME_RESULT.notAHome", "This address answered, but it is not an OM Beacon."),
  wrongVersion: (offered) => t("HOME_RESULT.wrongVersion", "OM doesn't understand this Beacon's version{value}. Update OM or pick another.", { value: offered === "" ? "" : t("HOME_RESULT.wrongVersion.2", " (it offers: {offered})", { offered }) }),
  noMailbox: t("HOME_RESULT.noMailbox", "This Beacon does not deliver messages, so it cannot be used here."),
};

const https = (hostAndPath: string): string => ["https", hostAndPath].join("://");
const OBSERVER: Readonly<Record<HomeObserverCode, string>> = {
  sponsor_sees_metadata: t("OBSERVER.sponsor_sees_metadata", "Whoever runs your Beacon can see who talks to whom and when, never what is said"),
  host_sees_metadata: t("OBSERVER.host_sees_metadata", "Your Beacon can see who talks to whom and when, never what is said"),
  host_sees_ciphertext: t("OBSERVER.host_sees_ciphertext", "Your Beacon only ever holds your messages locked"),
  no_third_party: t("OBSERVER.no_third_party", "Nobody else sits between you and your Beacon"),
};
const ORIGIN: Readonly<Record<ClientOriginChoiceCode, string>> = {
  default_origin: t("ORIGIN.default_origin", "You use OM from its usual web address"),
  independent_origin_available: t("ORIGIN.independent_origin_available", "You can also run OM from your own web address"),
  independent_origin_active: t("ORIGIN.independent_origin_active", "You run OM from your own web address"),
};

/** The optional photo circle (ADR-0357), on the setup name screen and in Settings > Profile. */
const PHOTO_PICKER = {
  add: t("PHOTO_PICKER.add", "Add a photo"),
  change: t("PHOTO_PICKER.change", "Change your photo"),
  remove: t("PHOTO_PICKER.remove", "Remove photo"),
  notAPicture: t("PHOTO_PICKER.notAPicture", "OM can\u2019t open that file. Choose a JPG, PNG or WebP"),
  heicUnsupported: t("PHOTO_PICKER.heicUnsupported", "HEIC photos don\u2019t open here. Use a JPG, PNG or screenshot"),
  tooLarge: t("PHOTO_PICKER.tooLarge", "Too big. Choose a picture under 60 MB"),
  crop: { title: t("PHOTO_PICKER.crop.title", "Move and zoom"), area: t("PHOTO_PICKER.crop.area", "Your picture. Drag it or use the arrow keys, and plus or minus to zoom"), zoom: t("PHOTO_PICKER.crop.zoom", "Zoom"), use: t("PHOTO_PICKER.crop.use", "Use photo"), cancel: t("PHOTO_PICKER.crop.cancel", "Cancel") },
} as const;

const onboardingBase: OnboardingCopy = {
  frame: { brand: t("onboardingBase.frame.brand", "OM"), beta: t("onboardingBase.frame.beta", "Beta"), step: (n, total) => t("onboardingBase.frame.step", "Step {n} of {total}", { n: String(n), total: String(total) }) },
  welcome: {
    heading: t("onboardingBase.welcome.heading", "Welcome to OM"),
    body: t("onboardingBase.welcome.body", "Private chats, ready in seconds"),
    start: t("onboardingBase.welcome.start", "Get started"),
  },
  protect: {
    heading: t("onboardingBase.protect.heading", "What should we call you?"),
    action: t("onboardingBase.protect.action", "Let's chat"),
    actionHint: t("onboardingBase.protect.actionHint", "You may be asked to confirm next, to lock your chats"),
    working: t("onboardingBase.protect.working", "Setting things up"),
    passkeyUser: { name: t("onboardingBase.protect.passkeyUser.name", "OM"), displayName: t("onboardingBase.protect.passkeyUser.displayName", "OM") },
    defaultProfileLabel: t("onboardingBase.protect.defaultProfileLabel", "Me"),
    name: {
      label: t("onboardingBase.protect.name.label", "Your name"),
      missing: t("onboardingBase.protect.name.missing", "Type your name first."),
      tooLong: (max) => t("onboardingBase.protect.name.tooLong", "Use {max} letters or fewer.", { max: String(max) }),
    },
    photo: PHOTO_PICKER,
    resultHeading: t("onboardingBase.protect.resultHeading", "How your chats are protected"),
    moreOptions: t("onboardingBase.protect.moreOptions", "More options"),
    method: METHOD,
    reason: WRAPPING_REASON,
    reducedAtRest: t("onboardingBase.protect.reducedAtRest", "Weaker here: whoever gets into your passkey\u2019s sync account could open your chats"),
    deviceKeyLimit: t("onboardingBase.protect.deviceKeyLimit", "No fingerprint or code here, so a copy of this browser's data could open your chats"),
    nativeRecommended: t("onboardingBase.protect.nativeRecommended", "The OM app, when it\u2019s out, protects more"),
    limitsHeading: t("onboardingBase.protect.limitsHeading", "What this browser cannot do"),
    limits: LIMITS,
    needsGesture: STAGE,
    continueCeremony: t("onboardingBase.protect.continueCeremony", "Continue"),
    waiting: {
      body: t("onboardingBase.protect.waiting.body", "Confirm on this device"),
      slow: t("onboardingBase.protect.waiting.slow", "No prompt? Skip it"),
      skip: t("onboardingBase.protect.waiting.skip", "Skip the prompt"),
    },
    errors: VAULT_ERROR,
    retry: t("onboardingBase.protect.retry", "Try again"),
    existing: {
      already_exists: t("onboardingBase.protect.existing.already_exists", "This browser already has OM chats. Open them with your safety code."),
      corrupt: t("onboardingBase.protect.existing.corrupt", "The OM chats here are damaged. Try your safety code."),
    },
    openRecovery: t("onboardingBase.protect.openRecovery", "Use my safety code"),
    profileFailed: t("onboardingBase.protect.profileFailed", "Your OM account could not be set up."),
    retryProfile: t("onboardingBase.protect.retryProfile", "Try again"),
    passphrase: {
      toggle: t("onboardingBase.protect.passphrase.toggle", "Also add a password of my own"),
      hint: t("onboardingBase.protect.passphrase.hint", "A second lock, typed each time you open OM"),
      warning: t("onboardingBase.protect.passphrase.warning", "Forget it and these chats can't be opened. Your safety code still gets your account back."),
      label: t("onboardingBase.protect.passphrase.label", "Password"),
      confirmLabel: t("onboardingBase.protect.passphrase.confirmLabel", "Type it again"),
      tooShort: (min) => t("onboardingBase.protect.passphrase.tooShort", "At least {min} characters. A few random words work well.", { min: String(min) }),
      mismatch: t("onboardingBase.protect.passphrase.mismatch", "The passwords don\u2019t match"),
      slowNote: t("onboardingBase.protect.passphrase.slowNote", "Opens a bit slower, and copied browser data stays locked"),
    },
  },
  recovery: {
    heading: t("onboardingBase.recovery.heading", "Your safety code"),
    body: t("onboardingBase.recovery.body", "Gets your account back if you lose this device. Write it on paper; it shows only once."),
    shownAnnouncement: t("onboardingBase.recovery.shownAnnouncement", "Your safety code is now on screen."),
    keyLabel: t("onboardingBase.recovery.keyLabel", "Safety code"),
    group: (n, total) => t("onboardingBase.recovery.group", "Group {n} of {total}", { n: String(n), total: String(total) }),
    loading: t("onboardingBase.recovery.loading", "Preparing your code"),
    unavailable: t("onboardingBase.recovery.unavailable", "The code is no longer available. Go back and start again."),
    copy: t("onboardingBase.recovery.copy", "Copy code"),
    copied: t("onboardingBase.recovery.copied", "Copied. Save it, then clear your clipboard."),
    copyUnavailable: t("onboardingBase.recovery.copyUnavailable", "This browser can't copy. Write the code down."),
    copiedOpen: t("onboardingBase.recovery.copiedOpen", "Copied. Save it, then clear your clipboard: other apps can read it."),
    copyFailed: t("onboardingBase.recovery.copyFailed", "Couldn't copy. Write the code down."),
    toVerify: t("onboardingBase.recovery.toVerify", "I wrote it down"),
    verifyHeading: t("onboardingBase.recovery.verifyHeading", "Check what you wrote"),
    second: {
      step: (n) => t("onboardingBase.recovery.second.step", "Code {n} of 2", { n: String(n) }),
      heading: t("onboardingBase.recovery.second.heading", "Relationship code (contacts only)"),
      body: t("onboardingBase.recovery.second.body", "Brings your contacts back. Write it on a second paper and keep it apart; it shows only once."),
      shownAnnouncement: t("onboardingBase.recovery.second.shownAnnouncement", "Your Relationship code is now on screen."),
      keyLabel: t("onboardingBase.recovery.second.keyLabel", "Relationship code (contacts only)"),
    },
    verifyBody: t("onboardingBase.recovery.verifyBody", "Type these groups from your written copy"),
    verifyField: (n) => t("onboardingBase.recovery.verifyField", "Group {n}", { n: String(n) }),
    showAgain: t("onboardingBase.recovery.showAgain", "Show the code again"),
    saved: t("onboardingBase.recovery.saved", "Confirm"),
    confirming: t("onboardingBase.recovery.confirming", "Checking"),
    confirmFailed: t("onboardingBase.recovery.confirmFailed", "That didn't match. Check your copy and try again."),
  },
  invite: {
    heading: t("onboardingBase.invite.heading", "Invite someone to chat"),
    share: t("onboardingBase.invite.share", "Share invite link"),
    shareTitle: t("onboardingBase.invite.shareTitle", "Chat with me on OM"),
    shareText: t("onboardingBase.invite.shareText", "Open this to chat with me privately"),
    shareFailed: t("onboardingBase.invite.shareFailed", "Couldn't share. Copy the link instead."),
    copyLink: t("onboardingBase.invite.copyLink", "Copy link"),
    copied: t("onboardingBase.invite.copied", "Link copied, go share it"),
    copyFailed: t("onboardingBase.invite.copyFailed", "Couldn't copy. Select the link and copy it."),
    sharedByCopy: t("onboardingBase.invite.sharedByCopy", "Link copied, go share it"),
    linkLabel: t("onboardingBase.invite.linkLabel", "Your invite link"),
    autoAdd: t("onboardingBase.invite.autoAdd", "Add them without asking"),
    autoAddHint: t("onboardingBase.invite.autoAddHint", "First to open it, within a day. Turn off if others might see it"),
    expires: (ms) => t("onboardingBase.invite.expires", "Expires {ms}", { ms: timeFormat.format(ms) }),
    showQr: t("onboardingBase.invite.showQr", "Show my QR"),
    qrLabel: t("onboardingBase.invite.qrLabel", "QR code for your invite"),
    qrScreen: {
      title: t("onboardingBase.invite.qrScreen.title", "My QR code"), making: t("onboardingBase.invite.qrScreen.making", "Making your code"), share: t("onboardingBase.invite.qrScreen.share", "Share image"), save: t("onboardingBase.invite.qrScreen.save", "Save image"),
      askFirst: t("onboardingBase.invite.qrScreen.askFirst", "Pictures get shared, so OM asks before adding whoever scans this"), imageFailed: t("onboardingBase.invite.qrScreen.imageFailed", "That did not work. Try again"), retry: t("onboardingBase.invite.qrScreen.retry", "Try again"),
    },
    scan: t("onboardingBase.invite.scan", "Scan QR code"),
    scanDenied: t("onboardingBase.invite.scanDenied", "Camera not allowed. Paste a link instead."),
    scanNothing: t("onboardingBase.invite.scanNothing", "No code found. Try again or paste a link."),
    acceptHeading: t("onboardingBase.invite.acceptHeading", "Accept an invitation"),
    acceptLabel: t("onboardingBase.invite.acceptLabel", "Invitation link"),
    haveInvite: t("onboardingBase.invite.haveInvite", "Have an invite?"),
    accept: t("onboardingBase.invite.accept", "Accept invitation"),
    parseError: {
      empty: t("onboardingBase.invite.parseError.empty", "Paste a link first."),
      too_long: t("onboardingBase.invite.parseError.too_long", "Too long to be an OM invitation"),
      malformed: t("onboardingBase.invite.parseError.malformed", "That isn't an OM invitation"),
    },
    rejected: withPrefix(t("onboardingBase.invite.rejected", "Invitation not accepted.")),
    failed: t("onboardingBase.invite.failed", "Something went wrong. Try again."),
    queued: t("onboardingBase.invite.queued", "Saved here, not sent yet. It goes out when OM reconnects."),
    skip: t("onboardingBase.invite.skip", "Skip for now"),
  },
  incoming: {
    heading: t("onboardingBase.incoming.heading", "Accept this invite?"),
    body: t("onboardingBase.incoming.body", "Accept only if you know who sent it"),
    accept: t("onboardingBase.incoming.accept", "Accept invite"),
    decline: t("onboardingBase.incoming.decline", "Not now"),
    accepting: t("onboardingBase.incoming.accepting", "Sending your answer"),
    parseError: t("onboardingBase.incoming.parseError", "This link doesn't work. Ask for a new one."),
    rejected: {
      invalid: t("onboardingBase.incoming.rejected.invalid", "This link doesn't work. If it isn't your own invite, ask for a new one."),
      unsupported: t("onboardingBase.incoming.rejected.unsupported", "This version of OM can't use that invite"),
      unauthorized: t("onboardingBase.incoming.rejected.unauthorized", "This invite isn't for you. Ask for a new one."),
      revoked: t("onboardingBase.incoming.rejected.revoked", "They cancelled this invite. Ask for a new one."),
      expired: t("onboardingBase.incoming.rejected.expired", "This invite expired. Ask for a new one."),
      stale_state: t("onboardingBase.incoming.rejected.stale_state", "Something changed. Try again."),
      conflict: t("onboardingBase.incoming.rejected.conflict", "Already accepted. The chat appears once they approve."),
      policy_denied: t("onboardingBase.incoming.rejected.policy_denied", "This invite can't be used here. Ask for a new one."),
      quota: t("onboardingBase.incoming.rejected.quota", "Busy right now. Try again soon."),
      rate_limited: t("onboardingBase.incoming.rejected.rate_limited", "Too many tries. Wait a minute and try again."),
      integrity_failure: t("onboardingBase.incoming.rejected.integrity_failure", "This link is damaged. Ask them to send it again."),
      unavailable: t("onboardingBase.incoming.rejected.unavailable", "Can't reach the service. Check your connection."),
      not_found: t("onboardingBase.incoming.rejected.not_found", "Invite not found. It may be used or cancelled. Ask for a new one."),
      too_large: t("onboardingBase.incoming.rejected.too_large", "This invite is too big. Ask for a new one."),
      peer_recovering: t("onboardingBase.incoming.rejected.peer_recovering", "They're recovering their account. Try again later."),
      beacon_too_old: t("onboardingBase.incoming.rejected.beacon_too_old", "Update your Beacon first: open Settings, then Your Beacon."),
      not_beacon_owner: t("onboardingBase.incoming.rejected.not_beacon_owner", "Only the device you set your Beacon up on can do this."),
    },
    failed: t("onboardingBase.incoming.failed", "Something went wrong. Try again."),
    queued: t("onboardingBase.incoming.queued", "Still sending. Keep this open."),
  },
  home: {
    toggle: t("onboardingBase.home.toggle", "What is a Beacon?"),
    heading: t("onboardingBase.home.heading", "About your Beacon"),
    loading: t("onboardingBase.home.loading", "Loading"),
    loadFailed: t("onboardingBase.home.loadFailed", "Couldn't load these facts"),
    intro: t("onboardingBase.home.intro", "A Beacon passes your locked messages along. It can't read them."),
    tier: (tier) => (tier === "none" ? t("onboardingBase.home.tier", "No Beacon yet, so OM can't send anything") : t("onboardingBase.home.tier.2", "A Beacon is set up")),
    observers: OBSERVER,
    migrationAvailable: t("onboardingBase.home.migrationAvailable", "You can move to a different Beacon later"),
    migrationUnavailable: t("onboardingBase.home.migrationUnavailable", "Moving to a different Beacon isn't available yet"),
    origin: ORIGIN,
  },
  relay: {
    // Operator, 2026-12-19: "the onboarding should be clean": a title and big choices, explanations only behind each choice's info button.
    heading: t("onboardingBase.relay.heading", "Let\u2019s set up your Beacon"),
    otherWays: t("onboardingBase.relay.otherWays", "Other ways"),
    useExisting: {
      choice: t("onboardingBase.relay.useExisting.choice", "I already use OM"),
      line: t("onboardingBase.relay.useExisting.line", "Add this device to your account"),
      checking: t("onboardingBase.relay.useExisting.checking", "Looking for your Beacon\u2026"),
      failed: {
        not_a_link: t("onboardingBase.relay.useExisting.failed.not_a_link", "This link doesn't work here. Show a new code on your other device."),
        unreachable: t("onboardingBase.relay.useExisting.failed.unreachable", "Your Beacon didn't answer. Check your connection."),
        too_old: t("onboardingBase.relay.useExisting.failed.too_old", "On your other device, update your Beacon in Settings, then try again"),
        failed: t("onboardingBase.relay.useExisting.failed.failed", "Couldn't save your Beacon. Try again."),
      },
    },
    learnMore: t("onboardingBase.relay.learnMore", "Learn more"),
    advancedIntro: t("onboardingBase.relay.advancedIntro", "Coming later"),
    later: { items: [t("onboardingBase.relay.later.items.0", "Install on your own server")] },
    // ADR-0186 decision 2: the only place a vendor is named. The copy test (en.test.ts) allows provider names in this group and nowhere else.
    cloudflare: {
      steps: [
        t("onboardingBase.relay.cloudflare.steps.0", "Copy your setup value."),
        t("onboardingBase.relay.cloudflare.steps.1", "Open Cloudflare setup and sign in. Connect GitHub or GitLab if it asks."),
        t("onboardingBase.relay.cloudflare.steps.2", "Paste your OM setup value in the OM_ADMISSION box, then deploy."),
        t("onboardingBase.relay.cloudflare.steps.3", "Copy the address that ends in workers.dev and paste it below."),
      ],
      addressExample: t("onboardingBase.relay.cloudflare.addressExample", "The address looks like https://om-relay.your-name.workers.dev"),
      protect: t("onboardingBase.relay.cloudflare.protect", "Add a passkey to that Cloudflare account: whoever gets in can change your Beacon."),
      open: t("onboardingBase.relay.cloudflare.open", "Open Cloudflare setup"),
      opensNewTab: t("onboardingBase.relay.cloudflare.opensNewTab", "(opens in a new tab)"),
      openAgain: t("onboardingBase.relay.cloudflare.openAgain", "Stuck? Open Cloudflare setup again. Check what the new tab asks you to do. Your setup value stays the same."),
      help: {
        heading: t("onboardingBase.relay.cloudflare.help.heading", "If setup stops"),
        repositoryAccess: t("onboardingBase.relay.cloudflare.help.repositoryAccess", "Stopped after picking repositories? Check the access, or use a separate GitHub account."),
        gitLabUnavailable: t("onboardingBase.relay.cloudflare.help.gitLabUnavailable", "No GitLab choice? See Before you start."),
        quota: t("onboardingBase.relay.cloudflare.help.quota", "Free plan limit? Check Cloudflare, wait for the reset and try again."),
        failed: t("onboardingBase.relay.cloudflare.help.failed", "Deploy failed? Fix Cloudflare's last error and try again."),
        wrongValue: t("onboardingBase.relay.cloudflare.help.wrongValue", "Value rejected? Copy it again from OM."),
      },
      accounts: {
        heading: t("onboardingBase.relay.cloudflare.accounts.heading", "Before you start"),
        intro: t("onboardingBase.relay.cloudflare.accounts.intro", "You need two free accounts."),
        cloudflare: {
          heading: t("onboardingBase.relay.cloudflare.accounts.cloudflare.heading", "1. A Cloudflare account"),
          body: t("onboardingBase.relay.cloudflare.accounts.cloudflare.body", "Make a free one at cloudflare.com, or sign in. Stop if it asks for payment details."),
        },
        git: {
          heading: t("onboardingBase.relay.cloudflare.accounts.git.heading", "2. A GitHub or GitLab account"),
          body: t("onboardingBase.relay.cloudflare.accounts.git.body", "Sign in to GitHub, or GitLab if Cloudflare offers it."),
          shareAdvice: t("onboardingBase.relay.cloudflare.accounts.git.shareAdvice", "To keep your other projects separate, use a new free GitHub account just for this. If you grant access to all repositories, do it on that separate account. GitLab has not been tested yet."),
        },
        unverified: t("onboardingBase.relay.cloudflare.accounts.unverified", "Other companies run these pages; we have not yet walked through every screen."),
        confirm: t("onboardingBase.relay.cloudflare.accounts.confirm", "I have it"),
        confirmed: t("onboardingBase.relay.cloudflare.accounts.confirmed", "Confirmed"),
        next: t("onboardingBase.relay.cloudflare.accounts.next", "Continue"),
        nextWaiting: t("onboardingBase.relay.cloudflare.accounts.nextWaiting", "Press I have it for both."),
        back: t("onboardingBase.relay.cloudflare.accounts.back", "Back"),
      },
      // ADR-0349: setup with a Cloudflare sign-in and no GitHub or GitLab account. ADR-0130 rule 2: the permission is described as
      // covering every Worker in the account; operator 2026-12-20: that goes behind the info button, the card stays short.
      signIn: {
        heading: t("onboardingBase.relay.cloudflare.signIn.heading", "Continue to Cloudflare"),
        line: t("onboardingBase.relay.cloudflare.signIn.line", "Free. You can sign in there with Google or Apple"),
        intro: t("onboardingBase.relay.cloudflare.signIn.intro", "OM sets up your Beacon in your free Cloudflare account. No GitHub needed."),
        permission: t("onboardingBase.relay.cloudflare.signIn.permission", "During setup, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. OM changes nothing you have, then gives the permission back. The steps pass through OM's website, which keeps nothing."),
        account: t("onboardingBase.relay.cloudflare.signIn.account", "No account? Make a free one there. Stop if Cloudflare asks for payment details."),
        calls: t("onboardingBase.relay.cloudflare.signIn.calls", "OM also turns on help for calls, so big group calls work on more networks. 1,000 GB a month is free; OM stops at 900. In direct calls, Cloudflare sees your internet address and when you call. The keys pass through OM's website, which keeps nothing. The permission covers all your Cloudflare Realtime; OM changes only what it makes."),
        callsOff: t("onboardingBase.relay.cloudflare.signIn.callsOff", "Help for calls stayed off, so some calls may fail. Try again under Your Beacon in Settings."),
        storage: t("onboardingBase.relay.cloudflare.signIn.storage", "OM also makes space for your files, if your account has Cloudflare's R2 storage. You can switch that off on Cloudflare's screen. The permission covers all your storage buckets; OM touches only its own."),
        learnMore: t("onboardingBase.relay.cloudflare.signIn.learnMore", "More about this sign-in"),
        start: t("onboardingBase.relay.cloudflare.signIn.start", "Continue to Cloudflare"),
        // Shown on the loading screen while it works (operator, 2026-12-20): light wording, one line per real step, no jargon.
        opening: t("onboardingBase.relay.cloudflare.signIn.opening", "Taking you to the sign-in page"),
        steps: {
          signing_in: t("onboardingBase.relay.cloudflare.signIn.steps.signing_in", "Signing you in"),
          release: t("onboardingBase.relay.cloudflare.signIn.steps.release", "Making sure it's the real deal"),
          deploying: t("onboardingBase.relay.cloudflare.signIn.steps.deploying", "Setting up your spot. This takes a minute"),
          checking: t("onboardingBase.relay.cloudflare.signIn.steps.checking", "Checking that it works"),
          saving: t("onboardingBase.relay.cloudflare.signIn.steps.saving", "Locking it in. Almost done"),
        },
        chooseHeading: t("onboardingBase.relay.cloudflare.signIn.chooseHeading", "Your accounts"),
        chooseIntro: t("onboardingBase.relay.cloudflare.signIn.chooseIntro", "Choose the account to use"),
        use: (name: string) => t("onboardingBase.relay.cloudflare.signIn.use", "Use {name}", { name }),
        notAnswering: t("onboardingBase.relay.cloudflare.signIn.notAnswering", "Almost done. Your Beacon is waking up, and OM keeps checking."),
        address: (baseUrl: string) => t("onboardingBase.relay.cloudflare.signIn.address", "Its address: {baseUrl}", { baseUrl }),
        checkAgain: t("onboardingBase.relay.cloudflare.signIn.checkAgain", "Check now"),
        failed: {
          declined: t("onboardingBase.relay.cloudflare.signIn.failed.declined", "You didn't allow it, so nothing was set up. Try again or use Other ways."),
          refused: t("onboardingBase.relay.cloudflare.signIn.failed.refused", "The sign-in turned OM down. That's on us, not yours. Use Other ways."),
          expired: t("onboardingBase.relay.cloudflare.signIn.failed.expired", "Sign-in didn't finish. Sign in again."),
          sign_in: t("onboardingBase.relay.cloudflare.signIn.failed.sign_in", "Sign-in didn't finish. Try again soon, or use Other ways."),
          blocked: t("onboardingBase.relay.cloudflare.signIn.failed.blocked", "This browser couldn't finish, so nothing changed. Use Other ways."),
          release: t("onboardingBase.relay.cloudflare.signIn.failed.release", "OM couldn't check its files are signed, so nothing was set up. Try later."),
          no_account: t("onboardingBase.relay.cloudflare.signIn.failed.no_account", "No account found. Sign in at cloudflare.com once, then try again."),
          no_free_name: t("onboardingBase.relay.cloudflare.signIn.failed.no_free_name", "Too many OM Beacons. Remove one at cloudflare.com, then try again."),
          not_confirmed: t("onboardingBase.relay.cloudflare.signIn.failed.not_confirmed", "Nothing changed. Sign in with the account you want."),
          wrong_account: t("onboardingBase.relay.cloudflare.signIn.failed.wrong_account", "Wrong account. Sign in with the one your Beacon is in."),
          cannot_update: t("onboardingBase.relay.cloudflare.signIn.failed.cannot_update", "Can't update from here. Nothing changed."),
          same_account: t("onboardingBase.relay.cloudflare.signIn.failed.same_account", "Your main Beacon is in this account, so use another for a backup."),
          calls_refused: t("onboardingBase.relay.cloudflare.signIn.failed.calls_refused", "Cloudflare kept call help off, so nothing changed. It may want payment details; OM never adds them."),
          storage_refused: t("onboardingBase.relay.cloudflare.signIn.failed.storage_refused", "Cloudflare gave no storage, so nothing changed."),
          maybe_changed: t("onboardingBase.relay.cloudflare.signIn.failed.maybe_changed", "Lost the answer; your Beacon may have changed. Sign in again to finish."),
          deleted_not_made: t("onboardingBase.relay.cloudflare.signIn.failed.deleted_not_made", "Old Beacon deleted, new one unfinished. Sign in again."),
          deploy: t("onboardingBase.relay.cloudflare.signIn.failed.deploy", "Setup didn't finish. Nothing you had changed. Try again soon."),
          save: t("onboardingBase.relay.cloudflare.signIn.failed.save", "Set up, but not saved on this device. Try again."),
          start: t("onboardingBase.relay.cloudflare.signIn.failed.start", "Couldn't open the sign-in page. Try again."),
        },
        revokeFailed: t("onboardingBase.relay.cloudflare.signIn.revokeFailed", "OM couldn't give the permission back. Remove OM from your Cloudflare connected apps."),
        ready: t("onboardingBase.relay.cloudflare.signIn.ready", "Your Beacon is all set"),
        continue: t("onboardingBase.relay.cloudflare.signIn.continue", "Continue"),
        again: t("onboardingBase.relay.cloudflare.signIn.again", "Try signing in again"),
        back: t("onboardingBase.relay.cloudflare.signIn.back", "Back"),
        details: t("onboardingBase.relay.cloudflare.signIn.details", "Details"),
        // ADR-0376: the account already has an OM Beacon this device did not make.
        existing: {
          heading: t("onboardingBase.relay.cloudflare.signIn.existing.heading", "You already use OM"),
          body: t("onboardingBase.relay.cloudflare.signIn.existing.body", "Nothing new was made. Add this device to your OM instead."),
          addHint: t("onboardingBase.relay.cloudflare.signIn.existing.addHint", "On your other device: Settings, Devices, Add a device"),
          add: t("onboardingBase.relay.cloudflare.signIn.existing.add", "Add this device"),
          lost: t("onboardingBase.relay.cloudflare.signIn.existing.lost", "I lost my other device"),
          startOver: t("onboardingBase.relay.cloudflare.signIn.existing.startOver", "Start over on this Beacon"),
          separate: t("onboardingBase.relay.cloudflare.signIn.existing.separate", "Someone else uses this Cloudflare account"),
          guestBody: t("onboardingBase.relay.cloudflare.signIn.existing.guestBody", "Your Cloudflare account already has an OM Beacon. This new OM can\u2019t join it as it is. Use the old one, or keep this one separate."),
          guestFinish: t("onboardingBase.relay.cloudflare.signIn.existing.guestFinish", "Finish this one separately"),
          guestUseExisting: t("onboardingBase.relay.cloudflare.signIn.existing.guestUseExisting", "Use my existing OM instead"),
          confirm: {
            recover: {
              heading: t("onboardingBase.relay.cloudflare.signIn.existing.confirm.recover.heading", "Get back into your Beacon"),
              body: t("onboardingBase.relay.cloudflare.signIn.existing.confirm.recover.body", "This device takes over, and your other devices lose control. Data stays."),
              yes: t("onboardingBase.relay.cloudflare.signIn.existing.confirm.recover.yes", "Take over this Beacon"),
              no: t("onboardingBase.relay.cloudflare.signIn.existing.confirm.recover.no", "Back"),
            },
            start_over: {
              heading: t("onboardingBase.relay.cloudflare.signIn.existing.confirm.start_over.heading", "Delete this Beacon and start over"),
              body: t("onboardingBase.relay.cloudflare.signIn.existing.confirm.start_over.body", "Everything on it is lost: undelivered messages, guests' mailboxes, channel pages and your recovery record. Other devices stop working with it. No undo."),
              yes: t("onboardingBase.relay.cloudflare.signIn.existing.confirm.start_over.yes", "Delete and start over"),
              no: t("onboardingBase.relay.cloudflare.signIn.existing.confirm.start_over.no", "Keep it"),
            },
          },
          choose: {
            heading: t("onboardingBase.relay.cloudflare.signIn.existing.choose.heading", "Which Beacon?"),
            body: { recover: t("onboardingBase.relay.cloudflare.signIn.existing.choose.body.recover", "Your account has more than one. Pick the one to take over."), start_over: t("onboardingBase.relay.cloudflare.signIn.existing.choose.body.start_over", "Your account has more than one. Pick the one to delete.") },
            changed: (at: number) => t("onboardingBase.relay.cloudflare.signIn.existing.choose.changed", "Last changed {at}", { at: dayFormat.format(at) }),
            nth: (n: number) => t("onboardingBase.relay.cloudflare.signIn.existing.choose.nth", "Beacon {n}", { n: String(n) }),
            pick: { recover: t("onboardingBase.relay.cloudflare.signIn.existing.choose.pick.recover", "Take over this one"), start_over: t("onboardingBase.relay.cloudflare.signIn.existing.choose.pick.start_over", "Delete and start over") },
            back: t("onboardingBase.relay.cloudflare.signIn.existing.choose.back", "Back, change nothing"),
            all: {
              button: t("onboardingBase.relay.cloudflare.signIn.existing.choose.all.button", "Delete all and start new"),
              heading: t("onboardingBase.relay.cloudflare.signIn.existing.choose.all.heading", "Delete all of these?"),
              body: t("onboardingBase.relay.cloudflare.signIn.existing.choose.all.body", "Everything on them is lost: undelivered messages, guests' mailboxes, channel pages and your recovery records. Devices that use them stop working. No undo."),
              yes: t("onboardingBase.relay.cloudflare.signIn.existing.choose.all.yes", "Delete all and start new"),
              no: t("onboardingBase.relay.cloudflare.signIn.existing.choose.all.no", "Keep them"),
            },
          },
          act: { recover: (script: string) => t("onboardingBase.relay.cloudflare.signIn.existing.act.recover", "Take over {script}", { script }), start_over: (script: string) => t("onboardingBase.relay.cloudflare.signIn.existing.act.start_over", "Delete {script} and start over", { script }) },
          // The second sign-in is for another account or Beacon than the one confirmed: both are named, and nothing happened yet.
          other: {
            heading: t("onboardingBase.relay.cloudflare.signIn.existing.other.heading", "This is a different Beacon"),
            body: (here: { readonly account: string; readonly script: string }, before?: { readonly account: string; readonly script?: string }) =>
              t("onboardingBase.relay.cloudflare.signIn.existing.other.body", "You are now signed in to {account}, and the Beacon there is {script}. {value} Nothing was changed.", { account: here.account, script: here.script, value: before === undefined ? t("onboardingBase.relay.cloudflare.signIn.existing.other.body.2", "OM can\u2019t tell which one you chose before.") : t("onboardingBase.relay.cloudflare.signIn.existing.other.body.3", "Before, you chose {value} in {account}.", { value: before.script === undefined ? t("onboardingBase.relay.cloudflare.signIn.existing.other.body.4", "a Beacon") : before.script, account: before.account }) }),
            no: t("onboardingBase.relay.cloudflare.signIn.existing.other.no", "Stop, change nothing"),
          },
        },
      },
      otherWay: t("onboardingBase.relay.cloudflare.otherWay", "Set up with Cloudflare and GitHub"),
      otherWayLine: t("onboardingBase.relay.cloudflare.otherWayLine", "Free. Needs a free GitHub account too."),
      otherWayInfo: [
        t("onboardingBase.relay.cloudflare.otherWayInfo.0", "Cloudflare copies OM's Beacon to your GitHub and runs it. You paste one value."),
        t("onboardingBase.relay.cloudflare.otherWayInfo.1", "GitLab may work too, but we have not tried it yet."),
      ],
      otherWayMore: t("onboardingBase.relay.cloudflare.otherWayMore", "More about setting up with GitHub"),
      notReady: t("onboardingBase.relay.cloudflare.notReady", "Not ready yet. Have a Beacon? Type its address below."),
      fixValue: t("onboardingBase.relay.cloudflare.fixValue", "Fix in Cloudflare: Workers & Pages, your Beacon, Settings, Variables and Secrets. Set OM_ADMISSION to your OM setup value above, save, wait a minute and check again."),
    },
    setup: {
      heading: t("onboardingBase.relay.setup.heading", "Set up your Beacon"),
      valueLabel: t("onboardingBase.relay.setup.valueLabel", "Your setup value"),
      valueNote: t("onboardingBase.relay.setup.valueNote", "Not a secret. It lets only you add to your Beacon."),
      preparing: t("onboardingBase.relay.setup.preparing", "Making your setup value"),
      prepareFailed: t("onboardingBase.relay.setup.prepareFailed", "Couldn't make your setup value. Go back and try again."),
      copy: t("onboardingBase.relay.setup.copy", "Copy setup value"),
      copied: t("onboardingBase.relay.setup.copied", "Setup value copied"),
      copyFailed: t("onboardingBase.relay.setup.copyFailed", "Couldn't copy. Select the value and copy it."),
      addressLabel: t("onboardingBase.relay.setup.addressLabel", "Address of your Beacon"),
      addressHint: t("onboardingBase.relay.setup.addressHint", "OM checks it first"),
      setupValueInAddress: t("onboardingBase.relay.setup.setupValueInAddress", "That's your setup value. Paste the workers.dev address."),
      check: t("onboardingBase.relay.setup.check", "Check and continue"),
      checking: t("onboardingBase.relay.setup.checking", "Checking the address"),
      saveFailed: t("onboardingBase.relay.setup.saveFailed", "Couldn't save this address. Nothing changed."),
      notLocked: t("onboardingBase.relay.setup.notLocked", "This Beacon doesn't check your setup value, so anyone with its address could use it"),
      justDeployed: t("onboardingBase.relay.setup.justDeployed", "Just deployed? Give it a minute, then check again."),
      wrongPageInAddress: t("onboardingBase.relay.setup.wrongPageInAddress", "That's a setup page. Paste your Beacon's address, ending in workers.dev."),
      welcomeBack: t("onboardingBase.relay.setup.welcomeBack", "Welcome back. Same setup value. Once deployed, paste its address below."),
      back: t("onboardingBase.relay.setup.back", "Back"),
    },
    invalid: HOME_INVALID,
    result: HOME_RESULT,
  },
};

export const shellLabels: ShellLabels = {
  navigation: t("shellLabels.navigation", "Main navigation"),
  list: t("shellLabels.list", "Conversations"),
  detail: t("shellLabels.detail", "Open conversation"),
  skipToContent: t("shellLabels.skipToContent", "Skip to content"),
};

export const switcherLabels: ProfileSwitcherLabels = { group: t("switcherLabels.group", "Identities"), current: t("switcherLabels.current", "current") };

/** Strings for the composed app that no component owns. */
export interface AppStrings {
  /** The landing page's note for a visit that came from someone's invitation link. */
  readonly chats: string;
  readonly back: string;
  readonly omnibar: string;
  readonly profile: string;
  readonly loading: string;
  readonly loadFailed: string;
  readonly requestsHeading: string;
  readonly conversationOpened: string;
  readonly notConnected: { readonly heading: string; readonly body: string };
  readonly vaultUnavailable: { readonly heading: string; readonly body: string };
  readonly requests: (n: number) => string;
  readonly settings: string;
  readonly addProfile: string;
  readonly providerStatus: {
    readonly none: string;
    readonly loopback: string;
  };
  readonly coreLoading: string;
  readonly toastDismiss: string;
  readonly coreFailed: { readonly heading: string; readonly body: string };
  /** Another window or tab of this browser runs OM; pressing `here` moves it to this one. */
  readonly otherWindow: { readonly heading: string; readonly here: string };
  readonly appName: string;
  readonly settingsHeading: string;
  readonly settingsSearch: { readonly label: string; readonly none: (query: string) => string };
  readonly settingsRows: { readonly devices: string; readonly recovery: string; readonly protection: string; readonly backup: string; readonly alerts: string; readonly delivery: string; readonly lock: string; readonly display: string; readonly help: string; readonly addProfile: string; readonly deleteIdentity: string; readonly plugins: string; readonly history: string };
  /** Words a person might type for a row that its title does not contain. */
  readonly settingsKeywords: { readonly devices: string; readonly recovery: string; readonly protection: string; readonly backup: string; readonly alerts: string; readonly delivery: string; readonly lock: string; readonly display: string; readonly help: string; readonly addProfile: string; readonly deleteIdentity: string; readonly plugins: string; readonly history: string; readonly diagnostics: string; readonly rawEditor: string; readonly about: string; readonly madeOf: string; readonly support: string; readonly beaconSees: string; readonly storageUsed: string; readonly pool: string; readonly agent: string; readonly bots: string };
  /** The Settings pages of ADR-UIUX-0019: title (no full stop), one-line hint, and search words that keep the old names. */
  readonly settingsPages: Readonly<Record<SettingsPageId, { readonly title: string; readonly hint: string; readonly words: string }>>;
  /** Search words for each registered setting or action (`core/settingsRegistry.ts`). */
  readonly settingsWords: Readonly<Record<SettingKey, string>>;
  /** The optional profile photo (ADR-0357). */
  readonly photo: { readonly picker: PhotoPickerCopy; readonly card: (inviter: string | undefined) => string; readonly cardLabel: string; readonly cardAdd: string; readonly cardLater: string; readonly failed: string };
  /** What each registered setting or action is called on its own: in the Omnibar and in "Edit all settings" (no full stop). */
  readonly settingsNames: Readonly<Record<SettingKey, string>>;
  /** Each page's second screen (Tier 2): the row that opens it and that screen's title, named by what is on it. */
  readonly settingsMoreTitles: Readonly<Record<SettingsPageId, string>>;
  /** Help and about (ADR-UIUX-0019 job 2): version and build, the site that serves the app, install, what's new, licences. */
  readonly settingsAbout: {
    readonly heading: string;
    readonly version: (version: string, build: string) => string;
    readonly copyVersion: string;
    readonly copied: string;
    readonly copyFailed: string;
    readonly servedBy: (host: string) => string;
    readonly install: { readonly title: string; readonly hint: string; readonly iosTitle: string; readonly iosHint: string };
    readonly whatsNew: { readonly title: string; readonly hint: string; readonly heading: (version: string) => string; readonly none: string };
    readonly licenses: { readonly title: string; readonly hint: string; readonly close: string; readonly retry: string; readonly loading: string; readonly failed: string; readonly label: string };
    readonly privacy: { readonly title: string; readonly hint: string };
  };
  /** Settings > Your Beacon > What your Beacon can see. Plain facts from the metadata design; no security claims. */
  readonly beaconSees: { readonly heading: string; readonly cannot: string; readonly sees: readonly string[]; readonly runner: string; readonly beta: string };
  /** Settings > Chats and storage > Space used. */
  readonly storageUsed: { readonly heading: string; readonly used: (amount: string) => string; readonly unknown: string; readonly kept: string; readonly mayClear: string; readonly where: string };
  readonly settingsAdvanced: {
    readonly diagnostics: { readonly heading: string; readonly intro: string; readonly copy: string; readonly copied: string; readonly copyFailed: string; readonly lines: { readonly version: string; readonly build: string; readonly platform: string; readonly installed: string; readonly online: string; readonly offlineReady: string; readonly storage: string; readonly theme: string }; readonly yes: string; readonly no: string; readonly unknown: string };
    readonly editAll: { readonly heading: string; readonly warning: string; readonly accept: string; readonly search: string; readonly none: (query: string) => string; readonly current: string; readonly default: string; readonly noValue: string; readonly actionKind: string; readonly reset: string; readonly isDefault: string; readonly open: string; readonly tier: (n: number) => string; readonly onPage: (page: string) => string };
  };
  readonly settingsProfile: { readonly open: (name: string, detail: string) => string; readonly noAddress: string; readonly addAnother: string; readonly addAnotherHint: string; readonly danger: string };
  readonly settingsLock: string;
  readonly settingsNeedsAttention: string;
  readonly settingsDevices: string;
  readonly settingsRecovery: string;
  readonly settingsProtection: string;
  readonly settingsBackup: string;
  readonly settingsAlerts: string;
  readonly settingsHome: string;
  readonly settingsHelp: string;
  readonly settingsDisplay: string;
  readonly settingsDeleteIdentity: string;
  readonly settingsPlugins: string;
  readonly settingsHistory: string;
  readonly backToChats: string;
  /** Another app shared something to OM (ADR-0364); the person picks the chat. */
  readonly shareIn: { readonly title: string; readonly what: (files: number, text: boolean) => string; readonly skipped: (n: number) => string; readonly cancel: string };
  readonly backToSettings: string;
  readonly backTo: (place: string) => string;
  readonly safetyCode: { readonly reminder: string; readonly action: string };
  /** The new-conversation action beside the chat list (NAVIGATION_AND_OMNIBAR.md, default shell). */
  readonly newConversation: { readonly action: string; readonly title: string; readonly close: string };
  readonly switchProfile: { readonly title: string; readonly close: string };
  readonly omniNameCue: { readonly same: string; readonly alike: string };
  /** Omnibar results that are actions, not places. */
  /** The optional destinations (ADR-0159). */
  readonly tabs: { readonly calls: string; readonly people: string; readonly files: string };
  readonly omniActions: { readonly invite: string; readonly scan: string; readonly showQr: string; readonly useLink: string; readonly chats: string; readonly settings: string };
  /** Words that also find an Omnibar action (not shown). */
  readonly omniKeywords: { readonly invite: string; readonly scan: string; readonly showQr: string; readonly useLink: string; readonly chats: string; readonly settings: string; readonly calls: string; readonly people: string; readonly files: string };
}

/**
 * Ordinary groups. Plain words: people, not members of a cryptographic group; nothing about keys, epochs or devices. Every claim is one the
 * design makes: nobody is added without saying yes; a later joiner sees only what is said after they join (history policy "since join");
 * group messages can be shown to others as proof of who wrote them (MLS gives no deniability, GROUP_CHAT_ARCHITECTURE, ADR-0138);
 * leaving or removing never erases what people already hold (GROUPS_AND_SPACES_UX 13). Nothing here says anything about quantum safety.
 */
const GROUP_REFUSED: Readonly<Record<string, string>> = {
  community_senior_admin: t("GROUP_REFUSED.community_senior_admin", "Only an admin made before them can do that."),
  community_on_hold: t("GROUP_REFUSED.community_on_hold", "This community is on hold until an admin picks a version."),
  community_last_admin: t("GROUP_REFUSED.community_last_admin", "A community needs at least one admin."),
  not_authorized: t("GROUP_REFUSED.not_authorized", "You are not allowed to do that in this group."),
  group_full: t("GROUP_REFUSED.group_full", "This group is full."),
  bot_link_invalid: t("GROUP_REFUSED.bot_link_invalid", "That is not a bot link OM can read."),
  bot_link_expired: t("GROUP_REFUSED.bot_link_expired", "That bot link has ended. Ask for a new one."),
  bot_link_unavailable: t("GROUP_REFUSED.bot_link_unavailable", "OM can't reach the bot's link now. Try again in a moment."),
  bot_needs_main_device: t("GROUP_REFUSED.bot_needs_main_device", "Add or withdraw bots from your main device."),
  bot_changed: t("GROUP_REFUSED.bot_changed", "This bot's keys differ from the ones this group knows, so OM did not add it."),
  room_uses_queue: t("GROUP_REFUSED.room_uses_queue", "Turn off Beacon delivery before adding a bot."),
  no_beacon: t("GROUP_REFUSED.no_beacon", "This needs your own Beacon."),
  beacon_too_old: t("GROUP_REFUSED.beacon_too_old", "Update your Beacon first."),
  beacon_full: t("GROUP_REFUSED.beacon_full", "Your Beacon has no room for another group."),
  unavailable: t("GROUP_REFUSED.unavailable", "Your Beacon didn’t answer. Try again in a moment."),
  large_rooms_off: t("GROUP_REFUSED.large_rooms_off", "This version can’t do this yet."),
  group_profile_small: t("GROUP_REFUSED.group_profile_small", "This group is too old for this."),
  bad_title: t("GROUP_REFUSED.bad_title", "Choose a different title."),
  no_rights_chosen: t("GROUP_REFUSED.no_rights_chosen", "Choose at least one thing they can do."),
  relationship_not_active: t("GROUP_REFUSED.relationship_not_active", "Add people you already chat with."),
  already_member: t("GROUP_REFUSED.already_member", "Already in the group or invited."),
  unknown_group: t("GROUP_REFUSED.unknown_group", "This group is not here anymore."),
  unknown_invite: t("GROUP_REFUSED.unknown_invite", "That invitation is not here anymore."),
  unknown_relationship: t("GROUP_REFUSED.unknown_relationship", "Add people you already chat with."),
  not_a_member: t("GROUP_REFUSED.not_a_member", "That person is not in this group."),
  last_admin: t("GROUP_REFUSED.last_admin", "A group needs at least one admin."),
  role_exceeds_ceiling: t("GROUP_REFUSED.role_exceeds_ceiling", "Only an owner can do that."),
  target_in_charge: t("GROUP_REFUSED.target_in_charge", "Only an owner can do that to an owner."),
  target_is_self: t("GROUP_REFUSED.target_is_self", "You cannot do that to yourself."),
  bad_time: t("GROUP_REFUSED.bad_time", "Choose a later time, at most a year from now."),
  bad_timer: t("GROUP_REFUSED.bad_timer", "That time is not available."),
  governance_all_timed_out: t("GROUP_REFUSED.governance_all_timed_out", "End the pause of another owner first."),
  banned: t("GROUP_REFUSED.banned", "They are blocked from this group. Unblock them first."),
  links_not_allowed: t("GROUP_REFUSED.links_not_allowed", "You cannot send links in this group right now."),
  slow_mode: t("GROUP_REFUSED.slow_mode", "People wait between messages here. Try again in a moment."),
  invite_expired: t("GROUP_REFUSED.invite_expired", "That invitation ran out. Invite them again."),
  inviter_not_authorized: t("GROUP_REFUSED.inviter_not_authorized", "Whoever invited them can no longer add people."),
  removed_since_consent: t("GROUP_REFUSED.removed_since_consent", "They were removed after they said yes. Invite them again."),
  key_package_expired: t("GROUP_REFUSED.key_package_expired", "Their answer is too old to use. Invite them again."),
  governance_would_empty: t("GROUP_REFUSED.governance_would_empty", "Choose who takes over before you leave."),
  invalid_name: t("GROUP_REFUSED.invalid_name", "Give the group a different name."),
  empty_message: t("GROUP_REFUSED.empty_message", "Write something to send."),
  commit_in_flight: t("GROUP_REFUSED.commit_in_flight", "The group is being updated. Try again in a moment."),
  group_leaving: t("GROUP_REFUSED.group_leaving", "You are leaving this group, so you cannot send to it."),
  journal_busy: t("GROUP_REFUSED.journal_busy", "The group is being updated. Try again in a moment."),
  groups_unavailable: t("GROUP_REFUSED.groups_unavailable", "Groups are not available on this device yet."),
  loosening_needs_confirmation: t("GROUP_REFUSED.loosening_needs_confirmation", "Confirm first: it makes the group less strict. Nothing changed."),
  quorum_not_supported: t("GROUP_REFUSED.quorum_not_supported", "Needs several admins to agree, which OM can't collect yet. Nothing changed."),
  room_too_large: t("GROUP_REFUSED.room_too_large", "This group is full. Nothing changed."),
  setting_not_reachable: t("GROUP_REFUSED.setting_not_reachable", "That setting cannot be changed here. Nothing changed."),
  security_profile_reserved: t("GROUP_REFUSED.security_profile_reserved", "That protection level is not available."),
  unsupported: t("GROUP_REFUSED.unsupported", "That is not available on this device yet."),
  // Group links (ADR-0373).
  bad_name: t("GROUP_REFUSED.bad_name", "Give the link a shorter, plain name."),
  bad_limit: t("GROUP_REFUSED.bad_limit", "Enter a whole number of people, or leave it empty."),
  no_home: t("GROUP_REFUSED.no_home", "Finish setting up OM on this device first, then try again."),
  too_many_links: t("GROUP_REFUSED.too_many_links", "Too many links here. End one first."),
  // Communities (ADR-0415).
  in_another_community: t("GROUP_REFUSED.in_another_community", "Already in another community. Take it out first."),
  maker_not_here: t("GROUP_REFUSED.maker_not_here", "Its admin is not in this group, so you cannot ask from here"),
  already_joined: t("GROUP_REFUSED.already_joined", "You are already in it"),
  too_many: t("GROUP_REFUSED.too_many", "That is as many as this community can hold."),
  room_has_service_member: t("GROUP_REFUSED.room_has_service_member", "Not possible while the group has a bot or a bridge."),
  no_controller_head: t("GROUP_REFUSED.no_controller_head", "Open OM on your main device first."),
  link_unknown: t("GROUP_REFUSED.link_unknown", "That link has ended."),
  already_answering: t("GROUP_REFUSED.already_answering", "You already answer this link."),
  bad_link: t("GROUP_REFUSED.bad_link", "This is not a group link that OM can read. Ask for a new one."),
  link_expired: t("GROUP_REFUSED.link_expired", "This link has ended."),
  already_asked: t("GROUP_REFUSED.already_asked", "You already asked to join. Waiting for an admin."),
  too_many_waiting: t("GROUP_REFUSED.too_many_waiting", "Too many pending requests. Withdraw one first."),
  profile_unsupported: t("GROUP_REFUSED.profile_unsupported", "Update OM to join this group, then open the link again."),
};
/** "about 6 PM", or "about Tue 6:30 PM" on another day: an end is never promised to the minute it says (ADR-0371). */
const aboutWhen = (ms: number): string => {
  const at = new Date(ms);
  const sameDay = at.toDateString() === new Date().toDateString();
  return t("aboutWhen", "about {at}", { at: new Intl.DateTimeFormat("en", { ...(sameDay ? {} : { month: "short", day: "numeric" }), hour: "numeric", ...(at.getMinutes() === 0 ? {} : { minute: "2-digit" }) }).format(at) });
};
const listAnd = (list: readonly string[]): string => (list.length < 2 ? list.join("") : t("listAnd", "{value} and {value2}", { value: list.slice(0, -1).join(", "), value2: String(list.at(-1)) }));
const listOr = (list: readonly string[]): string => { const items = [list].flat(); return items.length < 2 ? items.join("") : t("listOr", "{value} or {value2}", { value: items.slice(0, -1).join(", "), value2: String(items.at(-1)) }); };
const duration = (seconds: number): string => {
  const [n, unit]: readonly [number, readonly string[]] = seconds % 604800 === 0 ? [seconds / 604800, [t("duration.1.0", "week"), t("duration.1.1", "weeks")]] : seconds % 86400 === 0 ? [seconds / 86400, [t("duration.1.0.2", "day"), t("duration.1.1.2", "days")]] : seconds % 3600 === 0 ? [seconds / 3600, [t("duration.1.0.3", "hour"), t("duration.1.1.3", "hours")]] : [Math.max(1, Math.round(seconds / 60)), [t("duration.1.0.4", "minute"), t("duration.1.1.4", "minutes")]];
  return plural(n, unit[0] ?? "", unit[1] ?? "");
};
/** The wait and the failure when groups are loaded for the first time on a device (the module is fetched on demand, ADR-0187). */
/** Settings > Chats and storage > Your own storage (ADR-0419). */
export const storagePoolCopy = {
  heading: t("storagePoolCopy.heading", "Your own storage"),
  intro: t("storagePoolCopy.intro", "Keep files from your chats in storage you own. It only ever holds them sealed"),
  recoveryKey: t("storagePoolCopy.recoveryKey", "Recovery key"),
  turnOn: t("storagePoolCopy.turnOn", "Turn on"),
  working: t("storagePoolCopy.working", "Copying…"),
  back: { summary: t("storagePoolCopy.back.summary", "Get my files back"), secret: t("storagePoolCopy.back.secret", "Recovery key or files code"), beacon: t("storagePoolCopy.back.beacon", "From my Beacon"), action: t("storagePoolCopy.back.action", "Get files back") },
  code: { heading: t("storagePoolCopy.code.heading", "Write this code down. Without it your files cannot be got back"), done: t("storagePoolCopy.code.done", "I wrote it down") },
  places: {
    heading: t("storagePoolCopy.places.heading", "Where files are kept"),
    beacon: t("storagePoolCopy.places.beacon", "My Beacon"),
    useBeacon: t("storagePoolCopy.places.useBeacon", "Use my Beacon"),
    beaconNote: t("storagePoolCopy.places.beaconNote", "Needs R2 turned on in your Cloudflare account. Cloudflare may ask for a payment card"),
    needTwo: t("storagePoolCopy.places.needTwo", "Add two places so every file has two copies"),
    unreachable: t("storagePoolCopy.places.unreachable", "Can't reach it"),
    full: t("storagePoolCopy.places.full", "Full"),
    remove: t("storagePoolCopy.places.remove", "Remove"),
    removeNamed: (name: string): string => t("storagePoolCopy.places.removeNamed", "Remove {name}", { name }),
  },
  s3: {
    summary: t("storagePoolCopy.s3.summary", "Add S3 storage or a NAS"),
    address: t("storagePoolCopy.s3.address", "Address, like https://host/bucket"),
    accessKey: t("storagePoolCopy.s3.accessKey", "Access key"),
    secretKey: t("storagePoolCopy.s3.secretKey", "Secret key"),
    region: t("storagePoolCopy.s3.region", "Region (if it has one)"),
    note: t("storagePoolCopy.s3.note", "The keys stay on this device. The storage must allow this app to reach it (CORS)"),
    add: t("storagePoolCopy.s3.add", "Add"),
  },
  cap: t("storagePoolCopy.cap", "Use at most (GB)"),
  drive: {
    use: t("storagePoolCopy.drive.use", "Use Google Drive"),
    note: t("storagePoolCopy.drive.note", "Google gets only sealed files, and OM sees only the files it makes there"),
    back: t("storagePoolCopy.drive.back", "From Google Drive"),
    signedOut: t("storagePoolCopy.drive.signedOut", "Signed out"),
    signIn: t("storagePoolCopy.drive.signIn", "Sign in"),
    signInNamed: t("storagePoolCopy.drive.signInNamed", "Sign in to Google Drive"),
    elsewhere: t("storagePoolCopy.drive.elsewhere", "Can't be used in this app"),
    returned: t("storagePoolCopy.drive.returned", "Done. You can close this window"),
  },
  files: {
    heading: t("storagePoolCopy.files.heading", "Kept files"),
    none: t("storagePoolCopy.files.none", "Open a chat, hold a message with a file and choose Keep in my storage"),
    unnamed: t("storagePoolCopy.files.unnamed", "File"),
    copies: (n: number): string => (n >= 2 ? t("storagePoolCopy.files.copies", "{n} copies", { n: String(n) }) : n === 1 ? t("storagePoolCopy.files.copies.2", "Only 1 copy") : t("storagePoolCopy.files.copies.3", "Not copied yet")),
    removeNamed: (name: string): string => t("storagePoolCopy.files.removeNamed", "Remove {name} from my storage", { name }),
    save: t("storagePoolCopy.files.save", "Save"),
    saveNamed: (name: string): string => t("storagePoolCopy.files.saveNamed", "Save {name}", { name }),
  },
  direct: {
    note: t("storagePoolCopy.direct.note", "On the same Wi-Fi, your devices can pass files to each other. Open this on both"),
    linked: t("storagePoolCopy.direct.linked", "Another of your devices is connected"),
    connect: {
      ...conversationCopy.contact.nearby.connect,
      open: t("storagePoolCopy.direct.connect.open", "Connect my devices"),
      intro: t("storagePoolCopy.direct.connect.intro", "With both devices here: one shows a code, the other scans, then swap"),
      showFirst: t("storagePoolCopy.direct.connect.showFirst", "Show this device’s code"),
      scanFirst: t("storagePoolCopy.direct.connect.scanFirst", "Scan the other code"),
      showHint: t("storagePoolCopy.direct.connect.showHint", "On your other device, tap “Scan the other code” and point it here"),
      showBack: t("storagePoolCopy.direct.connect.showBack", "Now scan this with the other device"),
      codeLabel: t("storagePoolCopy.direct.connect.codeLabel", "This device’s code"),
      noCamera: t("storagePoolCopy.direct.connect.noCamera", "No camera? Send this code to your other device and paste its code here."),
      readTheirs: t("storagePoolCopy.direct.connect.readTheirs", "Then scan the code on the other device"),
      scan: t("storagePoolCopy.direct.connect.scan", "Scan the other code"),
      pasteLabel: t("storagePoolCopy.direct.connect.pasteLabel", "Or paste the other code"),
      connected: t("storagePoolCopy.direct.connect.connected", "Connected! Files go straight across"),
      wrongCode: t("storagePoolCopy.direct.connect.wrongCode", "Wrong or old code. Start again on both devices."),
      connection: t("storagePoolCopy.direct.connect.connection", "Couldn’t connect. Check both are on the same Wi-Fi."),
      notAllowed: t("storagePoolCopy.direct.connect.notAllowed", "Needs another linked device and Recommended protection"),
      part: (n: number, total: number): string => t("storagePoolCopy.direct.connect.part", "Code {n} of {total}. Scan each one with the other device.", { n: String(n), total: String(total) }),
      gotPart: (have: number, total: number): string => t("storagePoolCopy.direct.connect.gotPart", "Got {have} of {total}. Now scan the next code on the other device.", { have: String(have), total: String(total) }),
    },
  },
  device: {
    keep: t("storagePoolCopy.device.keep", "Keep files on this device"),
    note: t("storagePoolCopy.device.note", "A copy here opens without internet. It stays sealed"),
    here: t("storagePoolCopy.device.here", "This device"),
    other: (name: string): string => (name === "" ? t("storagePoolCopy.device.other", "Your other device") : t("storagePoolCopy.device.other.2", "Your other device ({name})", { name })),
    all: t("storagePoolCopy.device.all", "Everything"),
    chosen: t("storagePoolCopy.device.chosen", "Only files I choose"),
    keepOne: t("storagePoolCopy.device.keepOne", "On this device"),
    anyNetwork: t("storagePoolCopy.device.anyNetwork", "Use mobile data too"),
    cap: t("storagePoolCopy.device.cap", "Space on this device (GB)"),
    setCap: t("storagePoolCopy.device.setCap", "Change the limit"),
    stop: t("storagePoolCopy.device.stop", "Stop keeping files here"),
    waiting: t("storagePoolCopy.device.waiting", "New files wait for Wi-Fi"),
    clearable: t("storagePoolCopy.device.clearable", "Not counted as a copy: this browser may clear it"),
    notCounted: t("storagePoolCopy.device.notCounted", "Doesn't count as a copy"),
    ask: t("storagePoolCopy.device.ask", "Ask the browser to keep it"),
    elsewhere: t("storagePoolCopy.device.elsewhere", "Only on another device"),
    onlyThere: t("storagePoolCopy.device.onlyThere", "Some files are only there"),
    onlyHere: t("storagePoolCopy.device.onlyHere", "Some files are only on this device"),
    removeAnyway: t("storagePoolCopy.device.removeAnyway", "Remove anyway"),
  },
  off: { summary: t("storagePoolCopy.off.summary", "Turn off"), note: t("storagePoolCopy.off.note", "This device forgets your storage. What is stored there stays"), action: t("storagePoolCopy.off.action", "Turn off on this device") },
  problems: {
    unreachable: t("storagePoolCopy.problems.unreachable", "Can't reach that storage"),
    unauthorized: t("storagePoolCopy.problems.unauthorized", "The storage did not accept those keys"),
    invalid: t("storagePoolCopy.problems.invalid", "Check the address, keys and size"),
    declined: t("storagePoolCopy.problems.declined", "Google sign-in didn't finish"),
    other_account: t("storagePoolCopy.problems.other_account", "That is a different Google account"),
    wrong_key: t("storagePoolCopy.problems.wrong_key", "That key does not match"),
    not_found: t("storagePoolCopy.problems.not_found", "Nothing of yours was found there"),
    off: t("storagePoolCopy.problems.off", "Storage is off"),
    already_on: t("storagePoolCopy.problems.already_on", "Storage is already on"),
    no_recovery_key: t("storagePoolCopy.problems.no_recovery_key", "This account has no recovery key"),
    not_kept: t("storagePoolCopy.problems.not_kept", "This file can't be kept"),
    full: t("storagePoolCopy.problems.full", "That storage is full"),
  },
} as const;

export const groupsLoadCopy = {
  title: t("groupsLoadCopy.title", "Getting groups ready"),
  loading: t("groupsLoadCopy.loading", "Getting your groups ready"),
  loadingNote: t("groupsLoadCopy.loadingNote", "Once per device. Your chats stay."),
  failedHeading: t("groupsLoadCopy.failedHeading", "Groups could not start"),
  failed: {
    unavailable: t("groupsLoadCopy.failed.unavailable", "Couldn't download. Check your connection."),
    refused: t("groupsLoadCopy.failed.refused", "Wrong version. Reload and try again."),
  },
  retry: t("groupsLoadCopy.retry", "Try again"),
  close: t("groupsLoadCopy.close", "Close"),
} as const;
export const groupsCopy: GroupsCopy = {
  agents: {
    theirs: (name) => t("groupsCopy.agents.theirs", "{name} uses an AI agent that can read this group.", { name }),
    theirsWrites: (name) => t("groupsCopy.agents.theirsWrites", "{name} uses an AI agent that can read this group and help write replies.", { name }),
    theirsSends: (name) => t("groupsCopy.agents.theirsSends", "{name} uses an AI agent that can read this group and send messages in it on its own.", { name }),
    yours: t("groupsCopy.agents.yours", "Your AI agent can read this group."),
    yoursWrites: t("groupsCopy.agents.yoursWrites", "Your AI agent can read this group and help write replies."),
    yoursSends: t("groupsCopy.agents.yoursSends", "Your AI agent can read this group and send messages in it on its own."),
  },
  poll: {
    create: t("groupsCopy.poll.create", "Create a poll"), title: t("groupsCopy.poll.title", "New poll"), question: t("groupsCopy.poll.question", "Question"), questionPlaceholder: t("groupsCopy.poll.questionPlaceholder", "Ask the group"), option: (n) => t("groupsCopy.poll.option", "Option {n}", { n: String(n) }), addOption: t("groupsCopy.poll.addOption", "Add an option"), removeOption: (n) => t("groupsCopy.poll.removeOption", "Remove option {n}", { n: String(n) }),
    duplicate: t("groupsCopy.poll.duplicate", "Each option must be different."), multiple: t("groupsCopy.poll.multiple", "People can choose more than one answer"), visibilityLabel: t("groupsCopy.poll.visibilityLabel", "Show the results"),
    visibility: { immediate: t("groupsCopy.poll.visibility.immediate", "At once"), after_vote: t("groupsCopy.poll.visibility.after_vote", "After a person has voted"), after_close: t("groupsCopy.poll.visibility.after_close", "When the poll is closed") },
    notSecret: t("groupsCopy.poll.notSecret", "Votes aren't secret: the group's devices can read them"), submit: t("groupsCopy.poll.submit", "Create poll"), cancel: t("groupsCopy.poll.cancel", "Cancel"), close: t("groupsCopy.poll.close", "Close poll"),
    chooseOne: t("groupsCopy.poll.chooseOne", "Choose one"), chooseMany: (n) => t("groupsCopy.poll.chooseMany", "Choose up to {n}", { n: String(n) }), vote: t("groupsCopy.poll.vote", "Vote"), changeVote: t("groupsCopy.poll.changeVote", "Change vote"), takeBack: t("groupsCopy.poll.takeBack", "Take back my vote"), votes: (n) => (n === 1 ? t("groupsCopy.poll.votes", "1 vote") : t("groupsCopy.poll.votes.2", "{n} votes", { n: String(n) })),
    voters: (n) => (n === 1 ? t("groupsCopy.poll.voters", "1 person has voted") : t("groupsCopy.poll.voters.2", "{n} people have voted", { n: String(n) })), hiddenUntilVote: t("groupsCopy.poll.hiddenUntilVote", "Results show after you vote."), hiddenUntilClose: t("groupsCopy.poll.hiddenUntilClose", "Results show when the poll is closed."),
    closed: t("groupsCopy.poll.closed", "Poll closed"), closeConfirm: t("groupsCopy.poll.closeConfirm", "Close this poll for everyone?"), closeNow: t("groupsCopy.poll.closeNow", "Close for everyone"), keepOpen: t("groupsCopy.poll.keepOpen", "Keep open"), yourChoice: t("groupsCopy.poll.yourChoice", "(your choice)"), failed: t("groupsCopy.poll.failed", "That didn't go through. Try again."),
  },
  mentions: conversationCopy.mentions,
  richText: conversationCopy.richText,
  list: { mark: (n) => t("groupsCopy.list.mark", "Group, {n} {value}", { n: String(n), value: n === 1 ? t("groupsCopy.list.mark.2", "person") : t("groupsCopy.list.mark.3", "people") }), noActivity: t("groupsCopy.list.noActivity", "Say the first hi") },
  newGroup: {
    action: t("groupsCopy.newGroup.action", "New group"), close: t("groupsCopy.newGroup.close", "Close"), nameLabel: t("groupsCopy.newGroup.nameLabel", "Group name (optional)"), namePlaceholder: t("groupsCopy.newGroup.namePlaceholder", "For example, Family"),
    unnamed: (names) => { const n = Array.from(names); return n.length === 0 ? t("groupsCopy.newGroup.unnamed", "New group") : n.length === 1 ? (n[0] ?? "") : t("groupsCopy.newGroup.unnamed.2", "{value} and {value2}", { value: n.slice(0, -1).join(", "), value2: n[n.length - 1] ?? "" }); },
    pick: t("groupsCopy.newGroup.pick", "Choose people"), nobody: t("groupsCopy.newGroup.nobody", "Invite someone to chat first"),
    selected: (n) => t("groupsCopy.newGroup.selected", "{n} chosen", { n: String(n) }), create: t("groupsCopy.newGroup.create", "Create group"), creating: t("groupsCopy.newGroup.creating", "Setting it up…"),
    consent: t("groupsCopy.newGroup.consent", "People are added only if they say yes"),
    adminsOnly: t("groupsCopy.newGroup.adminsOnly", "Only admins can send messages"),
  },
  protection: {
    legend: t("groupsCopy.protection.legend", "Protection"), summary: (level) => t("groupsCopy.protection.summary", "Protection: {level}", { level }),
    levels: {
      1: { label: t("groupsCopy.protection.levels.1.label", "Recommended"), line: t("groupsCopy.protection.levels.1.line", "Anyone can add people, who join right away") },
      2: { label: t("groupsCopy.protection.levels.2.label", "Hardened"), line: t("groupsCopy.protection.levels.2.line", "Only admins add people, and approve each one") },
      3: { label: t("groupsCopy.protection.levels.3.label", "Maximum Privacy"), line: t("groupsCopy.protection.levels.3.line", "Hardened, plus admins approve each member's new device") },
    },
    custom: t("groupsCopy.protection.custom", "Custom"),
    later: t("groupsCopy.protection.later", "Stricter any time. Less strict is asked first, and everyone is told."),
  },
  rejoin: {
    ask: t("groupsCopy.rejoin.ask", "Ask to rejoin"),
    contact: t("groupsCopy.rejoin.contact", "Who is in the group?"),
    choose: t("groupsCopy.rejoin.choose", "Choose a contact"),
    room: t("groupsCopy.rejoin.room", "Group name"),
    send: t("groupsCopy.rejoin.send", "Send request"),
    pending: (room) => t("groupsCopy.rejoin.pending", "Waiting for an invitation to {room}", { room }),
    review: (name) => t("groupsCopy.rejoin.review", "{name} wants to rejoin", { name }),
    invite: t("groupsCopy.rejoin.invite", "Invite again"),
    decline: t("groupsCopy.rejoin.decline", "Not now"),
    working: t("groupsCopy.rejoin.working", "Getting the invitation ready…"),
    sendFailed: t("groupsCopy.rejoin.sendFailed", "The request couldn’t be sent. Try again."),
    inviteFailed: t("groupsCopy.rejoin.inviteFailed", "The request is still here. Try again later."),
    policyPending: t("groupsCopy.rejoin.policyPending", "Needs someone who can invite"),
  },
  invites: {
    heading: t("groupsCopy.invites.heading", "Group invitations"),
    from: (who, group) => (who === "" ? t("groupsCopy.invites.from", "You are invited to {group}", { group }) : t("groupsCopy.invites.from.2", "{who} invited you to {group}", { who, group })),
    hint: t("groupsCopy.invites.hint", "Everyone will see you joined."),
    join: t("groupsCopy.invites.join", "Join"), decline: t("groupsCopy.invites.decline", "No thanks"), joining: t("groupsCopy.invites.joining", "Hopping in…"), declined: t("groupsCopy.invites.declined", "Declined. Nobody was told."), joined: t("groupsCopy.invites.joined", "You\u2019re in, welcome to the group"),
    waiting: {
      title: (g) => t("groupsCopy.invites.waiting.title", "Waiting to join {g}", { g }), body: t("groupsCopy.invites.waiting.body", "It pops up here once you’re let in"),
      remove: t("groupsCopy.invites.waiting.remove", "Remove"), removeLabel: (g) => t("groupsCopy.invites.waiting.removeLabel", "Remove the card for {g}", { g }), removeAsk: t("groupsCopy.invites.waiting.removeAsk", "Remove this card?"),
      removeNote: t("groupsCopy.invites.waiting.removeNote", "Clears it here only. If let in later, the group still appears."), keep: t("groupsCopy.invites.waiting.keep", "Keep"),
    },
  },
  held: {
    heading: t("groupsCopy.held.heading", "Group invitations waiting"),
    title: (n) => (n === 1 ? t("groupsCopy.held.title", "You have a group invitation") : t("groupsCopy.held.title.2", "You have {n} group invitations", { n: String(n) })),
    from: (who, group) => (who === "" ? t("groupsCopy.held.from", "You are invited to {group}", { group }) : t("groupsCopy.held.from.2", "{who} invited you to {group}", { who, group })),
    received: (ms) => t("groupsCopy.held.received", "Received {ms}", { ms: sentAt(ms) }),
    body: t("groupsCopy.held.body", "You're not in the group yet; nobody there has been told anything"),
    open: (n) => (n === 1 ? t("groupsCopy.held.open", "Open invitation") : t("groupsCopy.held.open.2", "Open invitations")),
    more: (n) => t("groupsCopy.held.more", "and {n} more", { n: String(n) }),
    overflow: {
      title: t("groupsCopy.held.overflow.title", "Some group invitations couldn't be kept"),
      invites: t("groupsCopy.held.overflow.invites", "Ask them to invite you again."),
      repliesTitle: t("groupsCopy.held.overflow.repliesTitle", "Some answers to group invitations couldn't be kept"),
      replies: t("groupsCopy.held.overflow.replies", "If someone hasn't joined, invite them again"),
      dismiss: t("groupsCopy.held.overflow.dismiss", "Got it"),
    },
  },
  chat: {
    byAgent: t("groupsCopy.chat.byAgent", "AI agent"),
    forwarded: t("groupsCopy.chat.forwarded", "Forwarded"),
    forwardedFrom: t("groupsCopy.chat.forwardedFrom", "Forwarded from"),
    label: t("groupsCopy.chat.label", "Group messages"), back: t("groupsCopy.chat.back", "Back to chats"), people: (n) => `${String(n)} ${n === 1 ? t("groupsCopy.chat.people", "person") : t("groupsCopy.chat.people.2", "people")}`, openPeople: (g, count) => t("groupsCopy.chat.openPeople", "People in {g}, {count}", { g, count }),
    empty: t("groupsCopy.chat.empty", "Quiet in here, say hi"), incoming: t("groupsCopy.chat.incoming", "From someone in the group"), outgoing: t("groupsCopy.chat.outgoing", "You said"), formatTime: (ms) => sentAt(ms),
    jump: { newest: t("groupsCopy.chat.jump.newest", "Go to newest message"), fresh: t("groupsCopy.chat.jump.fresh", "New messages") },
    day: (ms) => dayOf(ms),
    unread: t("groupsCopy.chat.unread", "Unread messages"),
    composerLabel: t("groupsCopy.chat.composerLabel", "Message the group"), placeholder: t("groupsCopy.chat.placeholder", "Message"), send: t("groupsCopy.chat.send", "Send"), more: t("groupsCopy.chat.more", "More"), moreClose: t("groupsCopy.chat.moreClose", "Close"), sendFailed: t("groupsCopy.chat.sendFailed", "That was not sent. Try again."),
    paused: t("groupsCopy.chat.paused", "Updating. You can write in a moment."), adminsOnly: t("groupsCopy.chat.adminsOnly", "Only admins can send messages"), notSent: t("groupsCopy.chat.notSent", "Not sent to everyone"),
    thread: {
      action: t("groupsCopy.chat.thread.action", "Reply in thread"),
      title: t("groupsCopy.chat.thread.title", "Thread"),
      placeholder: t("groupsCopy.chat.thread.placeholder", "Reply in thread"),
      replies: (n: number, fresh: number) => `${n === 1 ? t("groupsCopy.chat.thread.replies", "1 reply") : t("groupsCopy.chat.thread.replies.2", "{n} replies", { n: String(n) })}${fresh === 0 ? "" : t("groupsCopy.chat.thread.replies.3", ", {fresh} new", { fresh: String(fresh) })}`,
      fresh: t("groupsCopy.chat.thread.fresh", "New replies in a thread"),
      all: t("groupsCopy.chat.thread.all", "Threads"),
      followNote: t("groupsCopy.chat.thread.followNote", "While OM is open, Follow alerts you even in a muted group and Mute silences the thread"),
    },
    star: { star: t("groupsCopy.chat.star.star", "Star"), unstar: t("groupsCopy.chat.star.unstar", "Unstar"), marked: t("groupsCopy.chat.star.marked", "Starred") },
    pin: { pin: t("groupsCopy.chat.pin.pin", "Pin for everyone"), unpin: t("groupsCopy.chat.pin.unpin", "Unpin for everyone"), label: t("groupsCopy.chat.pin.label", "Pinned messages"), pinned: t("groupsCopy.chat.pin.pinned", "Pinned"), attachment: t("groupsCopy.chat.pin.attachment", "Attachment"), all: (n) => t("groupsCopy.chat.pin.all", "All pinned ({n})", { n: String(n) }), failed: t("groupsCopy.chat.pin.failed", "That pin did not change. Try again.") },
    removed: t("groupsCopy.chat.removed", "Removed by a moderator"),
    remove: { action: t("groupsCopy.chat.remove.action", "Remove for everyone"), ask: t("groupsCopy.chat.remove.ask", "Remove this message for everyone?"), note: t("groupsCopy.chat.remove.note", "Removed from the group. Someone may already have read or copied it."), confirm: t("groupsCopy.chat.remove.confirm", "Remove"), failed: t("groupsCopy.chat.remove.failed", "That message was not removed. Try again.") },
    notMember: t("groupsCopy.chat.notMember", "You are not in this group."), loadFailed: t("groupsCopy.chat.loadFailed", "This group could not be opened."),
    reply: conversationCopy.reply, react: conversationCopy.react, change: conversationCopy.change, select: conversationCopy.select, report: conversationCopy.report, messageActions: conversationCopy.messageActions, info: conversationCopy.info,
  },
  sameName: {
    of: (name, index, of) => t("groupsCopy.sameName.of", "{name} ({index} of {of})", { name, index: String(index), of: String(of) }),
    here: (name, count) => t("groupsCopy.sameName.here", "{count} people here are named {name}. A name does not show who someone is.", { count: String(count), name }),
    contacts: (name, count) => t("groupsCopy.sameName.contacts", "{count} of your contacts are named {name}.", { count: String(count), name }),
    alike: (name, count) => t("groupsCopy.sameName.alike", "{count} people here have names that look similar to {name}. A name does not show who someone is.", { count: String(count), name }),
  },
  members: {
    title: (g) => t("groupsCopy.members.title", "People in {g}", { g }), close: t("groupsCopy.members.close", "Close"), listLabel: t("groupsCopy.members.listLabel", "People in this group"), you: t("groupsCopy.members.you", "You"), someone: (n) => t("groupsCopy.members.someone", "Someone {n}", { n: String(n) }),
    invited: t("groupsCopy.members.invited", "Invited, no answer yet"), waiting: t("groupsCopy.members.waiting", "Waiting for an admin"),
    invitation: { waiting_for_admin: t("groupsCopy.members.invitation.waiting_for_admin", "Waiting for an admin"), needs_admin_invite: t("groupsCopy.members.invitation.needs_admin_invite", "Only an admin can invite them"), expired: t("groupsCopy.members.invitation.expired", "The invitation ran out") },
    remove: (n) => t("groupsCopy.members.remove", "Remove {n} from the group", { n }),
    removeAsk: (n, g) => t("groupsCopy.members.removeAsk", "Remove {n} from {g}?", { n, g }), removeConfirm: t("groupsCopy.members.removeConfirm", "Remove"), removeKeep: t("groupsCopy.members.removeKeep", "Keep them"),
    add: t("groupsCopy.members.add", "Add someone"), addNobody: t("groupsCopy.members.addNobody", "Everyone you chat with is here"), addLabel: (n) => t("groupsCopy.members.addLabel", "Invite {n}", { n }), adding: t("groupsCopy.members.adding", "Sending the invite…"),
    leave: t("groupsCopy.members.leave", "Leave group"), leaveAsk: (g) => t("groupsCopy.members.leaveAsk", "Leave {g}?", { g }), leaveConfirm: t("groupsCopy.members.leaveConfirm", "Leave"), leaveStay: t("groupsCopy.members.leaveStay", "Stay"),
    leaveNote: t("groupsCopy.members.leaveNote", "No more new messages. Others keep what they have, yours too."),
    takeOver: t("groupsCopy.members.takeOver", "Choose who takes over"),
    takeOverNote: t("groupsCopy.members.takeOverNote", "You're the only owner. Choose another before you leave."),
    takeOverAsk: (n) => t("groupsCopy.members.takeOverAsk", "Make {n} an owner?", { n }),
    takeOverAskNote: t("groupsCopy.members.takeOverAskNote", "They can do all you can. Everyone sees this."),
    takeOverConfirm: t("groupsCopy.members.takeOverConfirm", "Make owner"),
    removeNote: t("groupsCopy.members.removeNote", "No more new messages for them. They keep what they got."),
    historyNote: t("groupsCopy.members.historyNote", "New members see only new messages"),
    historyShownNote: t("groupsCopy.members.historyShownNote", "New members also get messages sent since the group allowed it"),
    earlier: { heading: (name: string) => (name === "" ? t("groupsCopy.members.earlier.heading", "Earlier messages you sent") : t("groupsCopy.members.earlier.heading.2", "Earlier messages from {name}", { name })), note: t("groupsCopy.members.earlier.note", "Not checked. Names and times are as they gave them."), someone: t("groupsCopy.members.earlier.someone", "Someone") },
    proofNote: t("groupsCopy.members.proofNote", "Members can prove who wrote a message"),
    makeAdminAsk: (n) => t("groupsCopy.members.makeAdminAsk", "Make {n} an admin?", { n }),
    makeAdminNote: t("groupsCopy.members.makeAdminNote", "Admins change settings and manage people, not other admins"), makeAdminConfirm: t("groupsCopy.members.makeAdminConfirm", "Make admin"),
    removeAdminShort: t("groupsCopy.members.removeAdminShort", "Remove as admin"), removeAdminAsk: (n) => t("groupsCopy.members.removeAdminAsk", "Remove {n} as admin?", { n }), removeAdminConfirm: t("groupsCopy.members.removeAdminConfirm", "Remove as admin"),
    cancel: t("groupsCopy.members.cancel", "Cancel"),
    membersSeeNote: t("groupsCopy.members.membersSeeNote", "Everyone here can see the members"),
    mute: {
      heading: t("groupsCopy.members.mute.heading", "Mute this group"),
      hint: t("groupsCopy.members.mute.hint", "This device only. Nobody is told"),
      hours: t("groupsCopy.members.mute.hours", "For 8 hours"),
      week: t("groupsCopy.members.mute.week", "For a week"),
      always: t("groupsCopy.members.mute.always", "Until I turn it back on"),
      mutedUntil: (until) => t("groupsCopy.members.mute.mutedUntil", "Muted until {value}.", { value: new Date(until).toLocaleString(intlLocale(), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }),
      mutedAlways: t("groupsCopy.members.mute.mutedAlways", "Muted until you turn it back on."),
      unmute: t("groupsCopy.members.mute.unmute", "Unmute"),
    },
    organize: {
      heading: t("groupsCopy.members.organize.heading", "Pin and unread"),
      hint: t("groupsCopy.members.organize.hint", "Stays at the top of your list, on this device only"),
      pin: t("groupsCopy.members.organize.pin", "Pin to top"),
      unpin: t("groupsCopy.members.organize.unpin", "Unpin"),
      markUnread: t("groupsCopy.members.organize.markUnread", "Mark as unread"), folders: t("groupsCopy.members.organize.folders", "Folders")
    },
    archive: {
      heading: t("groupsCopy.members.archive.heading", "Archive this group"),
      hint: t("groupsCopy.members.archive.hint", "You stay in. A new message brings it back unless muted"),
      archive: t("groupsCopy.members.archive.archive", "Archive"),
      unarchive: t("groupsCopy.members.archive.unarchive", "Move back to chats"),
      archivedNow: t("groupsCopy.members.archive.archivedNow", "This group is archived on this device."),
    },
  },
  moderation: {
    about: aboutWhen,
    until: (a) => t("groupsCopy.moderation.until", "Until {a}", { a }),
    pausedUntil: (a) => t("groupsCopy.moderation.pausedUntil", "Paused until {a}", { a }),
    limited: (w, a) => t("groupsCopy.moderation.limited", "Cannot {w}{value}", { w: listOr(w), value: a === null ? "" : t("groupsCopy.moderation.limited.2", " until {a}", { a }) }),
    youLimited: (w, a) => t("groupsCopy.moderation.youLimited", "An admin limited you: you cannot {w}{value}", { w: listOr(w), value: a === null ? "" : t("groupsCopy.moderation.youLimited.2", " until {a}", { a }) }),
    youPaused: (a) => t("groupsCopy.moderation.youPaused", "You are paused until {a}, so you cannot write here. You can still read and leave", { a }),
    limit: { post: t("groupsCopy.moderation.limit.post", "send messages"), upload: t("groupsCopy.moderation.limit.upload", "send photos and files"), react: t("groupsCopy.moderation.limit.react", "react"), links: t("groupsCopy.moderation.limit.links", "send links") },
    cannot: { post: t("groupsCopy.moderation.cannot.post", "Cannot send messages or polls"), upload: t("groupsCopy.moderation.cannot.upload", "Cannot send photos and files"), react: t("groupsCopy.moderation.cannot.react", "Cannot react or vote"), links: t("groupsCopy.moderation.cannot.links", "Cannot send links") },
    pause: t("groupsCopy.moderation.pause", "Pause"), endPause: t("groupsCopy.moderation.endPause", "End pause"), pauseAsk: (n) => t("groupsCopy.moderation.pauseAsk", "Pause {n}?", { n }),
    pauseNote: t("groupsCopy.moderation.pauseNote", "Paused people can read and leave, nothing else"),
    length: t("groupsCopy.moderation.length", "For how long"), span: duration, custom: t("groupsCopy.moderation.custom", "Until a time I choose"), customLabel: t("groupsCopy.moderation.customLabel", "Until"), untilLifted: t("groupsCopy.moderation.untilLifted", "Until an admin lifts it"),
    addLimits: t("groupsCopy.moderation.addLimits", "Limit what they can do"), changeLimits: t("groupsCopy.moderation.changeLimits", "Change limits"), limitsAsk: (n) => t("groupsCopy.moderation.limitsAsk", "Limit what {n} can do", { n }), limitsLegend: t("groupsCopy.moderation.limitsLegend", "What they cannot do"),
    linksNote: t("groupsCopy.moderation.linksNote", "Stops web addresses and linked words, not bare names like example.org"), saveLimits: t("groupsCopy.moderation.saveLimits", "Save limits"),
    block: t("groupsCopy.moderation.block", "Block from group"), blockAsk: (n, g) => t("groupsCopy.moderation.blockAsk", "Block {n} from {g}?", { n, g }),
    blockNote: t("groupsCopy.moderation.blockNote", "They're removed and can't be invited until unblocked. A new account is a new person."),
    everyoneSees: t("groupsCopy.moderation.everyoneSees", "Everyone sees who is blocked, paused or limited"),
    blockedHeading: t("groupsCopy.moderation.blockedHeading", "Blocked from this group"), unblock: t("groupsCopy.moderation.unblock", "Unblock"), unblockLabel: (n) => t("groupsCopy.moderation.unblockLabel", "Unblock {n}", { n }),
    slowTitle: t("groupsCopy.moderation.slowTitle", "Slow mode"), slowOff: t("groupsCopy.moderation.slowOff", "People can send messages one after another."), slowOn: (s) => t("groupsCopy.moderation.slowOn", "People wait {s} between messages", { s: duration(s) }), slowLabel: t("groupsCopy.moderation.slowLabel", "Wait between messages"), off: t("groupsCopy.moderation.off", "Off"),
    slowLeft: (s) => t("groupsCopy.moderation.slowLeft", "You can send again in {s} s", { s: String(s) }),
  },
  profile: { heading: t("groupsCopy.profile.heading", "Name and description"), nameLabel: t("groupsCopy.profile.nameLabel", "Group name"), descriptionLabel: t("groupsCopy.profile.descriptionLabel", "Description (optional)"), save: t("groupsCopy.profile.save", "Save"), saved: t("groupsCopy.profile.saved", "All saved"), photo: { ...PHOTO_PICKER, add: t("groupsCopy.profile.photo.add", "Add a group photo"), change: t("groupsCopy.profile.photo.change", "Change group photo") } },
  community: {
    title: t("groupsCopy.community.title", "Community"), list: t("groupsCopy.community.list", "Communities"), listNone: t("groupsCopy.community.listNone", "You’re not in a community yet"), intro: t("groupsCopy.community.intro", "Group related groups. Members see each group's name"),
    none: t("groupsCopy.community.none", "This group isn’t in a community yet"), name: t("groupsCopy.community.name", "Community name"), create: t("groupsCopy.community.create", "Create community"),
    addTo: (n) => t("groupsCopy.community.addTo", "Add to {n}", { n }), useForAnnouncements: t("groupsCopy.community.useForAnnouncements", "Show it as the announcements group"), announcements: t("groupsCopy.community.announcements", "Announcements"),
    joined: t("groupsCopy.community.joined", "You’re in!"), askToJoin: t("groupsCopy.community.askToJoin", "Ask to join"), askToJoinLabel: (n) => t("groupsCopy.community.askToJoinLabel", "Ask to join {n}", { n }), asked: t("groupsCopy.community.asked", "Asked! Waiting on an admin"),
    askAdmin: t("groupsCopy.community.askAdmin", "Ask an admin to add you"), addMore: t("groupsCopy.community.addMore", "To add a group: open it, More controls, Community"), rename: t("groupsCopy.community.rename", "Rename"), saveName: t("groupsCopy.community.saveName", "Save"),
    remove: t("groupsCopy.community.remove", "Remove"), removeLabel: (n) => t("groupsCopy.community.removeLabel", "Remove {n} from the community", { n }), removeAsk: (n) => t("groupsCopy.community.removeAsk", "Remove {n} from the community?", { n }),
    removeNote: t("groupsCopy.community.removeNote", "The group and its messages stay"), leave: t("groupsCopy.community.leave", "Leave community"), leaveAsk: t("groupsCopy.community.leaveAsk", "Leave this community?"), keep: t("groupsCopy.community.keep", "Keep it"),
    joinNote: t("groupsCopy.community.joinNote", "Join to see its other groups"), join: t("groupsCopy.community.join", "Join community"), joinAsked: t("groupsCopy.community.joinAsked", "Asked. You're in once its admin is online"),
    takeOut: t("groupsCopy.community.takeOut", "Take group out"), takeOutAsk: t("groupsCopy.community.takeOutAsk", "Take this group out of the community?"), quitNote: t("groupsCopy.community.quitNote", "Your groups and messages stay"),
    people: t("groupsCopy.community.people", "People"), unnamedPerson: (n) => t("groupsCopy.community.unnamedPerson", "Someone {n}", { n: String(n) }), removePersonNote: t("groupsCopy.community.removePersonNote", "They stay in its groups, and can't rejoin unless you add them back"), alsoRemove: (g) => t("groupsCopy.community.alsoRemove", "Also remove them from {g}", { g }), removePersonAllNote: t("groupsCopy.community.removePersonAllNote", "They can't rejoin unless you add them back"), stillIn: (g) => t("groupsCopy.community.stillIn", "They are still in {g}. Remove them on the group's page", { g }),
    removed: t("groupsCopy.community.removed", "Removed"), addBack: t("groupsCopy.community.addBack", "Add back"), addBackLabel: (n) => t("groupsCopy.community.addBackLabel", "Add {n} back", { n }),
    admin: t("groupsCopy.community.admin", "Admin"),
    you: t("groupsCopy.community.you", "You"),
    makeAdmin: t("groupsCopy.community.makeAdmin", "Make admin"),
    makeAdminLabel: (v) => t("groupsCopy.community.makeAdminLabel", "Make {n} an admin", { n: v }),
    makeAdminAsk: (v) => t("groupsCopy.community.makeAdminAsk", "Make {n} an admin?", { n: v }),
    makeAdminNote: t("groupsCopy.community.makeAdminNote", "They can change this community as you can, but can’t remove admins made before them. Not its groups"),
    dropAdmin: t("groupsCopy.community.dropAdmin", "Remove as admin"),
    dropAdminLabel: (v) => t("groupsCopy.community.dropAdminLabel", "Remove {n} as admin", { n: v }),
    dropAdminAsk: (v) => t("groupsCopy.community.dropAdminAsk", "Remove {n} as admin?", { n: v }),
    dropAdminNote: t("groupsCopy.community.dropAdminNote", "They stay in the community"),
    stepDown: t("groupsCopy.community.stepDown", "Step down"),
    stepDownAsk: t("groupsCopy.community.stepDownAsk", "Stop being an admin?"),
    stepDownNote: t("groupsCopy.community.stepDownNote", "You stay in the community. Another admin would have to make you one again"),
    onHold: t("groupsCopy.community.onHold", "On hold: two admins changed this community at once"),
    onHoldWait: t("groupsCopy.community.onHoldWait", "Nothing can be added until an admin picks a version"),
    onHoldPick: t("groupsCopy.community.onHoldPick", "Pick the version to keep. Until then you can only remove"),
    version: (v) => t("groupsCopy.community.version", "{n}’s version", { n: v }),
    versionAdmins: (v) => t("groupsCopy.community.versionAdmins", "Admins: {n}", { n: v }),
    versionGroups: (v) => t("groupsCopy.community.versionGroups", "Groups: {g}", { g: v }),
    noGroups: t("groupsCopy.community.noGroups", "No groups"),
    keepVersion: t("groupsCopy.community.keepVersion", "Keep this"),
    keepVersionLabel: (v) => t("groupsCopy.community.keepVersionLabel", "Keep {n}’s version", { n: v }),
    keepVersionAsk: (v) => t("groupsCopy.community.keepVersionAsk", "Keep {n}’s version?", { n: v }),
    keepVersionNote: t("groupsCopy.community.keepVersionNote", "What only the other version added is dropped. Removals from both stay"),
  },
  links: {
    title: t("groupsCopy.links.title", "Group links"), intro: t("groupsCopy.links.intro", "Anyone with a link can ask to join"),
    none: t("groupsCopy.links.none", "No link here yet"), make: t("groupsCopy.links.make", "Make a link"), makeTitle: t("groupsCopy.links.makeTitle", "Make a link"),
    name: t("groupsCopy.links.name", "Name shown to people who open it"), ends: t("groupsCopy.links.ends", "Works for"),
    lasting: (s) => (s === 31_536_000 ? t("groupsCopy.links.lasting", "1 year") : s === 604_800 ? t("groupsCopy.links.lasting.2", "1 week") : s === 2_592_000 ? t("groupsCopy.links.lasting.3", "30 days") : t("groupsCopy.links.lasting.4", "1 day")),
    custom: t("groupsCopy.links.custom", "Until a time I choose"), customLabel: t("groupsCopy.links.customLabel", "Works until"), maxUses: t("groupsCopy.links.maxUses", "How many people may join"), maxUsesHint: t("groupsCopy.links.maxUsesHint", "Leave empty for any number"), create: t("groupsCopy.links.create", "Make link"),
    olderNote: t("groupsCopy.links.olderNote", "People on an older OM lose this group until they update"),
    approvalNote: t("groupsCopy.links.approvalNote", "A link turns on admin approval"),
    openNote: t("groupsCopy.links.openNote", "Anyone with the link joins without approval"),
    by: (n) => (n === null ? t("groupsCopy.links.by", "Your link") : t("groupsCopy.links.by.2", "Link made by {n}", { n })),
    endsOn: (ms) => t("groupsCopy.links.endsOn", "Works until {value}", { value: new Intl.DateTimeFormat("en", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms)) }),
    used: (n, max) => (max === null ? (n === 1 ? t("groupsCopy.links.used", "1 person joined with it") : t("groupsCopy.links.used.2", "{n} people joined with it", { n: String(n) })) : t("groupsCopy.links.used.3", "{n} of {max} people joined with it", { n: String(n), max: String(max) })),
    answeredBy: (names) => t("groupsCopy.links.answeredBy", "Requests go to {value}", { value: [names].flat().join(", ") }), you: t("groupsCopy.links.you", "you"),
    beingMade: t("groupsCopy.links.beingMade", "Making the link"),
    notReady: t("groupsCopy.links.notReady", "Not ready here yet. If you made it elsewhere, share it from there"),
    notHere: t("groupsCopy.links.notHere", "Only the people who answer this link can share it"),
    copy: t("groupsCopy.links.copy", "Copy link"), copied: t("groupsCopy.links.copied", "Link copied"), copyFailed: t("groupsCopy.links.copyFailed", "That did not work. Try again"), share: t("groupsCopy.links.share", "Share"), showQr: t("groupsCopy.links.showQr", "Show QR code"), hideQr: t("groupsCopy.links.hideQr", "Hide QR code"), qr: t("groupsCopy.links.qr", "QR code for this group link"),
    help: t("groupsCopy.links.help", "Help answer"), helpAsk: t("groupsCopy.links.helpAsk", "Help answer this link?"),
    helpNote: t("groupsCopy.links.helpNote", "Adds your delivery address to the link, so people get in while the maker is offline. Older copies don't include you."),
    helpAsked: t("groupsCopy.links.helpAsked", "Hang tight, waiting for the maker’s device"),
    end: t("groupsCopy.links.end", "End link"), endAsk: t("groupsCopy.links.endAsk", "End this link?"), endNote: t("groupsCopy.links.endNote", "No one new can join with it. Members stay."), keep: t("groupsCopy.links.keep", "Keep link"),
    claimed: t("groupsCopy.links.claimed", "Asked via a link. Self-chosen name"), claimedSpoken: (n) => t("groupsCopy.links.claimedSpoken", "{n}, calls themselves this and asked through a group link", { n }),
    joinTitle: t("groupsCopy.links.joinTitle", "Join a group"), joinName: (n) => t("groupsCopy.links.joinName", "The link says this group is called {n}", { n }),
    joinUnchecked: t("groupsCopy.links.joinUnchecked", "Nobody has checked that name."),
    joinSeen: t("groupsCopy.links.joinSeen", "Admins will see your name, account and this device"),
    ask: t("groupsCopy.links.ask", "Ask to join"), notNow: t("groupsCopy.links.notNow", "Not now"), asked: t("groupsCopy.links.asked", "Waiting for an admin"),
    askedNote: t("groupsCopy.links.askedNote", "It appears in your chats once you're let in"),
    ended: t("groupsCopy.links.ended", "This link has ended"), member: t("groupsCopy.links.member", "You are already in this group"), open: t("groupsCopy.links.open", "Open group"),
    invalid: t("groupsCopy.links.invalid", "Not a group link OM can read. Ask for a new one"), close: t("groupsCopy.links.close", "Close"),
    waitingTitle: (n) => t("groupsCopy.links.waitingTitle", "Waiting to join {n}", { n }), waiting: t("groupsCopy.links.waiting", "Waiting for an admin"),
    unanswered: t("groupsCopy.links.unanswered", "Nobody answered in 14 days. Open the link to ask again"),
    withdraw: t("groupsCopy.links.withdraw", "Withdraw"), withdrawLabel: (n) => t("groupsCopy.links.withdrawLabel", "Withdraw your request to join {n}", { n }), clear: t("groupsCopy.links.clear", "Clear"), clearLabel: (n) => t("groupsCopy.links.clearLabel", "Clear the card for {n}", { n }),
  },
  page: {
    back: t("groupsCopy.page.back", "Back"), people: t("groupsCopy.page.people", "People"), more: t("groupsCopy.page.more", "More controls"), requests: t("groupsCopy.page.requests", "Waiting to join"),
    letIn: (n) => t("groupsCopy.page.letIn", "Let in {n}", { n }), letInShort: t("groupsCopy.page.letInShort", "Let in"), dontLetIn: (n) => t("groupsCopy.page.dontLetIn", "Decline {n}", { n }), dontLetInShort: t("groupsCopy.page.dontLetInShort", "Decline"), newPerson: t("groupsCopy.page.newPerson", "A new person"), invitedBy: (n) => t("groupsCopy.page.invitedBy", "Invited by {n}", { n }),
    deviceRequest: t("groupsCopy.page.deviceRequest", "Wants to use this group on another device"),
    ownDevice: {
      title: t("groupsCopy.page.ownDevice.title", "Your other device"),
      adding: t("groupsCopy.page.ownDevice.adding", "It'll appear on your other device. Open OM there to speed it up."),
      apps: (names, you) => {
        const all = [names].flat();
        const who = all.length > 3 ? [...all.slice(0, 2), t("groupsCopy.page.ownDevice.apps.who.1", "{value} others", { value: String(all.length - 2) })] : all;
        const people = who.length === 0 ? "" : t("groupsCopy.page.ownDevice.apps.people", " Ask {who} to update OM and open it.", { who: listAnd(who) });
        return t("groupsCopy.page.ownDevice.apps", "Not on your other device yet: not everyone has the newest OM.{people}{value}", { people, value: you ? t("groupsCopy.page.ownDevice.apps.2", " Update yours too.") : "" });
      },
      admin: t("groupsCopy.page.ownDevice.admin", "An admin must approve your other device first"),
      service: t("groupsCopy.page.ownDevice.service", "A connected service keeps this group off your other device"),
      device: t("groupsCopy.page.ownDevice.device", "Update and open OM on your other device"),
    },
    secondOwner: t("groupsCopy.page.secondOwner", "Add a second owner as a backup"),
    admins: t("groupsCopy.page.admins", "Admins"), membersCan: t("groupsCopy.page.membersCan", "What members can do"), joining: t("groupsCopy.page.joining", "Joining"), safety: t("groupsCopy.page.safety", "Safety"), recent: t("groupsCopy.page.recent", "Recent changes"), noRecent: t("groupsCopy.page.noRecent", "Nothing new here yet"), nameAndDescription: t("groupsCopy.page.nameAndDescription", "Name, photo and description"),
  },
  person: {
    owner: t("groupsCopy.person.owner", "Owner"), admin: t("groupsCopy.person.admin", "Admin"), member: t("groupsCopy.person.member", "Member"),
    right: { change_info: t("groupsCopy.person.right.change_info", "Change the name"), delete_messages: t("groupsCopy.person.right.delete_messages", "Remove messages"), remove_people: t("groupsCopy.person.right.remove_people", "Remove, block and pause people"), add_people: t("groupsCopy.person.right.add_people", "Add people"), pin: t("groupsCopy.person.right.pin", "Pin messages"), disappearing_messages: t("groupsCopy.person.right.disappearing_messages", "Set disappearing messages"), topics: t("groupsCopy.person.right.topics", "Manage topics"), add_admins: t("groupsCopy.person.right.add_admins", "Make admins") },
    canList: (r) => (r.length === 0 ? t("groupsCopy.person.canList", "Choose at least one thing they can do") : t("groupsCopy.person.canList.2", "Can {toLowerCase}", { toLowerCase: [r].flat().join("; ").toLowerCase() })),
    choose: t("groupsCopy.person.choose", "Choose what they can do"), titleLabel: t("groupsCopy.person.titleLabel", "Title (optional)"), changeRights: t("groupsCopy.person.changeRights", "Change what they can do"), changeAsk: (n) => t("groupsCopy.person.changeAsk", "What can {n} do?", { n }), makeAdmin: t("groupsCopy.person.makeAdmin", "Make admin"), save: t("groupsCopy.person.save", "Save"),
    makeOwner: t("groupsCopy.person.makeOwner", "Make owner"), makeOwnerAsk: (n) => t("groupsCopy.person.makeOwnerAsk", "Make {n} an owner?", { n }),
    makeOwnerNote: t("groupsCopy.person.makeOwnerNote", "Owners can do anything, even remove you"),
    removeOwner: t("groupsCopy.person.removeOwner", "Remove as owner"), removeOwnerAsk: (n) => (n === null ? t("groupsCopy.person.removeOwnerAsk", "Stop being an owner?") : t("groupsCopy.person.removeOwnerAsk.2", "Remove {n} as owner?", { n })), removeOwnerNote: t("groupsCopy.person.removeOwnerNote", "Everyone in the group will see this."),
    removeMessages: t("groupsCopy.person.removeMessages", "Remove recent messages"), removeMessagesAsk: (n) => t("groupsCopy.person.removeMessagesAsk", "Remove recent messages from {n}?", { n }), since: t("groupsCopy.person.since", "From"),
    window: (ms) => (ms === 0 ? t("groupsCopy.person.window", "Everything on this device") : ms === 3_600_000 ? t("groupsCopy.person.window.2", "The last hour") : ms === 86_400_000 ? t("groupsCopy.person.window.3", "The last 24 hours") : t("groupsCopy.person.window.4", "The last 7 days")),
    removeMessagesNote: t("groupsCopy.person.removeMessagesNote", "Removed for everyone. Some may have kept a copy."),
    messagesRemoved: t("groupsCopy.person.messagesRemoved", "Messages removed"), remove: t("groupsCopy.person.remove", "Remove from group"),
  },
  settings: {
    level: t("groupsCopy.settings.level", "Protection level"), current: t("groupsCopy.settings.current", "Current"), useLevel: (l) => t("groupsCopy.settings.useLevel", "Use {l}", { l }),
    rows: {
      send: {
        title: t("groupsCopy.settings.rows.send.title", "Who can send messages"), everyone: t("groupsCopy.settings.rows.send.everyone", "Everyone can send messages."), admins: t("groupsCopy.settings.rows.send.admins", "Only admins can send. Others can react."),
        restrict: t("groupsCopy.settings.rows.send.restrict", "Only admins can send messages"), restrictCost: t("groupsCopy.settings.rows.send.restrictCost", "Others can read and react, not write"),
        open: t("groupsCopy.settings.rows.send.open", "Let everyone send messages"),
      },
      add: {
        title: t("groupsCopy.settings.rows.add.title", "Who can add people"), anyone: t("groupsCopy.settings.rows.add.anyone", "Anyone can add people."), admins: t("groupsCopy.settings.rows.add.admins", "Only admins can add people."),
        tighten: t("groupsCopy.settings.rows.add.tighten", "Only admins can add people"), tightenCost: t("groupsCopy.settings.rows.add.tightenCost", "Adding people may take longer"),
        loosen: t("groupsCopy.settings.rows.add.loosen", "Let anyone in the group add people"),
      },
      join: {
        title: t("groupsCopy.settings.rows.join.title", "Do new people need an admin's OK?"), auto: t("groupsCopy.settings.rows.join.auto", "No. People join when they tap Join."), approval: t("groupsCopy.settings.rows.join.approval", "Yes. An admin approves each one."), open: t("groupsCopy.settings.rows.join.open", "No. Anyone who reaches the group joins."),
        tighten: t("groupsCopy.settings.rows.join.tighten", "An admin approves each new person"), tightenCost: t("groupsCopy.settings.rows.join.tightenCost", "Joining may take longer"),
        loosen: t("groupsCopy.settings.rows.join.loosen", "Joining is automatic once they tap Join"),
      },
      device: {
        title: t("groupsCopy.settings.rows.device.title", "A member's new device"), auto: t("groupsCopy.settings.rows.device.auto", "New devices join automatically."), approval: t("groupsCopy.settings.rows.device.approval", "An admin approves each new device."),
        tighten: t("groupsCopy.settings.rows.device.tighten", "An admin approves new devices"), tightenCost: t("groupsCopy.settings.rows.device.tightenCost", "New devices will need an admin's OK"),
        loosen: t("groupsCopy.settings.rows.device.loosen", "New devices join automatically"),
      },
      may: {
        upload: { title: t("groupsCopy.settings.rows.may.upload.title", "Who can send photos and files"), everyone: t("groupsCopy.settings.rows.may.upload.everyone", "Everyone in the group can send photos and files."), admins: t("groupsCopy.settings.rows.may.upload.admins", "Only admins can send photos and files."), allow: t("groupsCopy.settings.rows.may.upload.allow", "Let everyone send photos and files"), restrict: t("groupsCopy.settings.rows.may.upload.restrict", "Only admins can send photos and files") },
        react: { title: t("groupsCopy.settings.rows.may.react.title", "Who can react"), everyone: t("groupsCopy.settings.rows.may.react.everyone", "Everyone in the group can react."), admins: t("groupsCopy.settings.rows.may.react.admins", "Only admins can react."), allow: t("groupsCopy.settings.rows.may.react.allow", "Let everyone react"), restrict: t("groupsCopy.settings.rows.may.react.restrict", "Only admins can react") },
        pin: { title: t("groupsCopy.settings.rows.may.pin.title", "Who can pin messages"), everyone: t("groupsCopy.settings.rows.may.pin.everyone", "Everyone in the group can pin messages."), admins: t("groupsCopy.settings.rows.may.pin.admins", "Only admins can pin messages."), allow: t("groupsCopy.settings.rows.may.pin.allow", "Let everyone pin messages"), restrict: t("groupsCopy.settings.rows.may.pin.restrict", "Only admins can pin messages") },
        change_info: { title: t("groupsCopy.settings.rows.may.change_info.title", "Who can change the name"), everyone: t("groupsCopy.settings.rows.may.change_info.everyone", "Everyone in the group can change its name and description."), admins: t("groupsCopy.settings.rows.may.change_info.admins", "Only admins can change its name and description."), allow: t("groupsCopy.settings.rows.may.change_info.allow", "Let everyone change the name"), restrict: t("groupsCopy.settings.rows.may.change_info.restrict", "Only admins can change the name") },
      },
    },
    history: t("groupsCopy.settings.history", "New people see only new messages."),
    earlierRow: { title: t("groupsCopy.settings.earlierRow.title", "Earlier messages"), shared: t("groupsCopy.settings.earlierRow.shared", "New people also get messages sent since this was turned on."), share: t("groupsCopy.settings.earlierRow.share", "Show them to new people"), stop: t("groupsCopy.settings.earlierRow.stop", "Show only new messages") },
    timerOff: t("groupsCopy.settings.timerOff", "Messages stay until they are deleted."),
    timerOn: (s) => t("groupsCopy.settings.timerOn", "Messages disappear after {s}.", { s: duration(s) }),
    timer: {
      title: t("groupsCopy.settings.timer.title", "Disappearing messages"),
      hint: t("groupsCopy.settings.timer.hint", "Deletes new messages for everyone after this time. Anyone can still copy them first."),
      label: t("groupsCopy.settings.timer.label", "Delete new messages after"),
      off: t("groupsCopy.settings.timer.off", "Off"),
      after: (s) => DISAPPEAR_NAMES[s] ?? duration(s),
    },
    confirm: {
      heading: t("groupsCopy.settings.confirm.heading", "Make this group less strict?"), lead: t("groupsCopy.settings.confirm.lead", "This will change:"),
      lines: {
        add: t("groupsCopy.settings.confirm.lines.add", "Anyone in the group will be able to add people."),
        join: t("groupsCopy.settings.confirm.lines.join", "New people join without approval."),
        device: t("groupsCopy.settings.confirm.lines.device", "New devices of people in the group will join automatically."),
        history: t("groupsCopy.settings.confirm.lines.history", "People added later will get messages sent from now on."),
        timer: t("groupsCopy.settings.confirm.lines.timer", "New messages will stay longer, or stop disappearing."),
      },
      level: (l) => (l === "Custom" ? t("groupsCopy.settings.confirm.level", "The protection level goes down.") : t("groupsCopy.settings.confirm.level.2", "The protection level goes down to {l}.", { l })),
      generic: t("groupsCopy.settings.confirm.generic", "This makes the group less strict."),
      announce: t("groupsCopy.settings.confirm.announce", "Everyone in the group will see this change and who made it."),
      confirm: t("groupsCopy.settings.confirm.confirm", "Make less strict"), keep: t("groupsCopy.settings.confirm.keep", "Keep it as it is"),
    },
    applied: t("groupsCopy.settings.applied", "Changed. Everyone in the group will see a notice."), saving: t("groupsCopy.settings.saving", "Saving"),
  },
  notices: {
    label: t("groupsCopy.notices.label", "Group setting changed"),
    line: (who, field, value) => (value === null ? t("groupsCopy.notices.line", "{who} changed {field}.", { who, field }) : t("groupsCopy.notices.line.2", "{who} changed {field}: now {value}.", { who, field, value })),
    loosened: t("groupsCopy.notices.loosened", "Less strict"),
    field: {
      name: t("groupsCopy.notices.field.name", "the group name"), photo: t("groupsCopy.notices.field.photo", "the group photo"), description: t("groupsCopy.notices.field.description", "the description"), members_may_invite: t("groupsCopy.notices.field.members_may_invite", "who can add people"), members_may_send: t("groupsCopy.notices.field.members_may_send", "who can send messages"), join_rule: t("groupsCopy.notices.field.join_rule", "how new people join"), new_device_policy: t("groupsCopy.notices.field.new_device_policy", "how new devices of members join"),
      history_policy: t("groupsCopy.notices.field.history_policy", "earlier messages for new people"), members_may_upload: t("groupsCopy.notices.field.members_may_upload", "who can send photos and files"), members_may_react: t("groupsCopy.notices.field.members_may_react", "who can react"), members_may_pin: t("groupsCopy.notices.field.members_may_pin", "who can pin messages"), members_may_change_info: t("groupsCopy.notices.field.members_may_change_info", "who can change the name"), disappearing_timer: t("groupsCopy.notices.field.disappearing_timer", "disappearing messages"), security_profile: t("groupsCopy.notices.field.security_profile", "the protection level"), _: t("groupsCopy.notices.field._", "a group setting"),
    },
    value: (field, code) => {
      switch (field) {
        case "name": return code;
        case "members_may_send": case "members_may_upload": case "members_may_react": case "members_may_pin": case "members_may_change_info": return code === "everyone" ? t("groupsCopy.notices.value", "everyone") : code === "admins_only" ? t("groupsCopy.notices.value.2", "only admins") : null;
        case "members_may_invite": return code === "anyone" ? t("groupsCopy.notices.value.3", "anyone in the group") : code === "admins_only" ? t("groupsCopy.notices.value.4", "only admins") : null;
        case "join_rule": return code === "invite_only" ? t("groupsCopy.notices.value.5", "automatic once they tap Join") : code === "admin_approval" ? t("groupsCopy.notices.value.6", "an admin approves each person") : code === "open" ? t("groupsCopy.notices.value.7", "anyone can join") : null;
        case "new_device_policy": return code === "automatic" ? t("groupsCopy.notices.value.8", "automatic") : code === "admin_approval" ? t("groupsCopy.notices.value.9", "an admin approves each one") : null;
        case "history_policy": return code === "since_join" ? t("groupsCopy.notices.value.10", "new people see only what is said after they join") : code === "recent_window" ? t("groupsCopy.notices.value.11", "new people see recent messages") : code === "full_shared_history" ? t("groupsCopy.notices.value.12", "new people also get messages sent from now on") : null;
        case "disappearing_timer": return code === "off" ? t("groupsCopy.notices.value.13", "off") : /^\d+$/.test(code) ? t("groupsCopy.notices.value.14", "after {code}", { code: duration(Number(code)) }) : null;
        case "security_profile": return code === "recommended" ? t("groupsCopy.notices.value.15", "Recommended") : code === "hardened" ? t("groupsCopy.notices.value.16", "Hardened") : code === "maximum_privacy" ? t("groupsCopy.notices.value.17", "Maximum Privacy") : null;
        default: return null;
      }
    },
    memberAdded: (who, whom) => t("groupsCopy.notices.memberAdded", "{who} added {value}", { who, value: whom ?? t("groupsCopy.notices.memberAdded.2", "you") }),
    memberRemoved: (who, whom) => t("groupsCopy.notices.memberRemoved", "{who} removed {value} from the group", { who, value: whom ?? t("groupsCopy.notices.memberRemoved.2", "you") }),
    botAdded: (who) => t("groupsCopy.notices.botAdded", "{who} added a bot. It can read everything said here.", { who }),
    botRemoved: (who) => t("groupsCopy.notices.botRemoved", "{who} removed a bot", { who }),
    adminRights: (who, whom) => t("groupsCopy.notices.adminRights", "{who} changed what {value} can do as admin", { who, value: whom ?? t("groupsCopy.notices.adminRights.2", "you") }),
    person: {
      person_blocked: (who, whom) => t("groupsCopy.notices.person.person_blocked", "{who} blocked {value} from the group", { who, value: whom ?? t("groupsCopy.notices.person.person_blocked.2", "you") }),
      person_unblocked: (who, whom) => t("groupsCopy.notices.person.person_unblocked", "{who} unblocked {value}", { who, value: whom ?? t("groupsCopy.notices.person.person_unblocked.2", "you") }),
      person_paused: (who, whom) => t("groupsCopy.notices.person.person_paused", "{who} paused {value}", { who, value: whom ?? t("groupsCopy.notices.person.person_paused.2", "you") }),
      person_unpaused: (who, whom) => t("groupsCopy.notices.person.person_unpaused", "{who} ended {value} pause", { who, value: whom === null ? t("groupsCopy.notices.person.person_unpaused.2", "your") : t("groupsCopy.notices.person.person_unpaused.3", "{whom}’s", { whom }) }),
      person_limits: (who, whom) => t("groupsCopy.notices.person.person_limits", "{who} changed what {value} may do", { who, value: whom ?? t("groupsCopy.notices.person.person_limits.2", "you") }),
    },
    linkAdded: (who) => t("groupsCopy.notices.linkAdded", "{who} made a group link", { who }),
    linkEnded: (who) => t("groupsCopy.notices.linkEnded", "{who} ended a group link", { who }),
    slowMode: (who, s) => (s === null ? t("groupsCopy.notices.slowMode", "{who} turned off slow mode", { who }) : t("groupsCopy.notices.slowMode.2", "{who} set slow mode: people wait {s} between messages", { who, s: duration(s) })),
    inCharge: (who, whom) => t("groupsCopy.notices.inCharge", "{who} made {value} an owner", { who, value: whom ?? t("groupsCopy.notices.inCharge.2", "you") }),
    ownerRemoved: (who, whom) => t("groupsCopy.notices.ownerRemoved", "{who} removed {value} as owner", { who, value: whom ?? t("groupsCopy.notices.ownerRemoved.2", "you") }),
    notKept: t("groupsCopy.notices.notKept", "Your change was not kept, because the group changed at the same time"),
    admin: (who, whom, added) => (added ? t("groupsCopy.notices.admin", "{who} made {value} an admin", { who, value: whom ?? t("groupsCopy.notices.admin.2", "you") }) : t("groupsCopy.notices.admin.3", "{who} removed {value} as admin", { who, value: whom ?? t("groupsCopy.notices.admin.4", "you") })),
    youChanged: t("groupsCopy.notices.youChanged", "You"), someone: t("groupsCopy.notices.someone", "Someone"),
    timer: (who, s) => (s === null ? t("groupsCopy.notices.timer", "{who} turned off disappearing messages", { who }) : t("groupsCopy.notices.timer.2", "{who} set messages to disappear after {value}", { who, value: DISAPPEAR_NAMES[s] ?? duration(s) })),
  },
  states: {
    label: t("groupsCopy.states.label", "Group status"),
    held: { title: t("groupsCopy.states.held.title", "Waiting for a group update"), body: t("groupsCopy.states.held.body", "OM will try again on its own") },
    undeliverable: {
      title: (n) => t("groupsCopy.states.undeliverable.title", "{n} group {value} could not be delivered", { n: String(n), value: n === 1 ? t("groupsCopy.states.undeliverable.title.2", "message") : t("groupsCopy.states.undeliverable.title.3", "messages") }),
      body: t("groupsCopy.states.undeliverable.body", "OM stopped trying. Send them again."),
      dismiss: t("groupsCopy.states.undeliverable.dismiss", "OK"),
    },
    settingBlocked: { title: (g) => (g === "" ? t("groupsCopy.states.settingBlocked.title", "A settings change could not be made") : t("groupsCopy.states.settingBlocked.title.2", "A settings change in {g} could not be made", { g })), dismiss: t("groupsCopy.states.settingBlocked.dismiss", "OK") },
    deliveryDown: { title: (g) => (g === "" ? t("groupsCopy.states.deliveryDown.title", "A group’s Beacon isn’t responding") : t("groupsCopy.states.deliveryDown.title.2", "{g}’s Beacon isn’t responding", { g })), direct: t("groupsCopy.states.deliveryDown.direct", "Messages go to each person directly for now."), waiting: t("groupsCopy.states.deliveryDown.waiting", "Your messages wait for Wi-Fi."), sendAnyway: t("groupsCopy.states.deliveryDown.sendAnyway", "Send anyway") },
    admitBlocked: { title: (who) => t("groupsCopy.states.admitBlocked.title", "{value} said yes but is not in the group yet", { value: who === "" ? t("groupsCopy.states.admitBlocked.title.2", "Someone") : who }), dismiss: t("groupsCopy.states.admitBlocked.dismiss", "OK") },
    reason: (code, kind) => {
      if (code === "room_too_large") return t("groupsCopy.states.reason", "This group is full. Nothing changed.");
      if (code === "join_needs_approval") return t("groupsCopy.states.reason.2", "Waiting for an admin's yes.");
      const known = ["invite_expired", "inviter_not_authorized", "removed_since_consent", "key_package_expired", t("groupsCopy.states.reason.known.4", "banned")].includes(code) ? GROUP_REFUSED[code] : undefined;
      if (known !== undefined) return known;
      if (kind === "admit") return code === "not_authorized" ? t("groupsCopy.states.reason.3", "Waiting for an admin to be online.") : t("groupsCopy.states.reason.4", "They are not added yet. Their yes still counts.");
      return code === "not_authorized" ? t("groupsCopy.states.reason.5", "You can no longer change this group's settings. Nothing changed.") : t("groupsCopy.states.reason.6", "Nothing changed. You can try again from the group's settings.");
    },
  },
  topics: {
    label: t("groupsCopy.topics.label", "Topics"), all: t("groupsCopy.topics.all", "All"), create: t("groupsCopy.topics.create", "New topic"), createButton: t("groupsCopy.topics.createButton", "Create topic"), name: t("groupsCopy.topics.name", "Topic name"), tooLong: t("groupsCopy.topics.tooLong", "That name is too long. Use a shorter one."),
    options: (title) => t("groupsCopy.topics.options", "Change topic {t}", { t: title }), rename: t("groupsCopy.topics.rename", "Save name"), resolve: t("groupsCopy.topics.resolve", "Mark resolved"), reopen: t("groupsCopy.topics.reopen", "Reopen"), resolved: t("groupsCopy.topics.resolved", "Resolved:"), archive: t("groupsCopy.topics.archive", "Archive"),
    archiveNote: t("groupsCopy.topics.archiveNote", "Archiving hides the topic. Its messages stay in All."), close: t("groupsCopy.topics.close", "Close"), openTopic: (title) => t("groupsCopy.topics.openTopic", "Open topic {t}", { t: title }),
    view: (title) => t("groupsCopy.topics.view", "Topic {t}", { t: title }), follow: t("groupsCopy.topics.follow", "Follow"), mute: t("groupsCopy.topics.mute", "Mute"), followNote: t("groupsCopy.topics.followNote", "While OM is open, Follow alerts you even in a muted group and Mute silences the topic"), mutedMark: t("groupsCopy.topics.mutedMark", "Muted:"), moderators: t("groupsCopy.topics.moderators", "Moderators"), moderatorsNote: t("groupsCopy.topics.moderatorsNote", "They can rename this topic and remove its messages"), addModerator: t("groupsCopy.topics.addModerator", "Add moderator"), removeModerator: (n) => t("groupsCopy.topics.removeModerator", "Remove {n} as moderator", { n }),
    move: t("groupsCopy.topics.move", "Move to topic"), noTopic: t("groupsCopy.topics.noTopic", "No topic"), moveFailed: t("groupsCopy.topics.moveFailed", "The message was not moved. Try again."), empty: t("groupsCopy.topics.empty", "Nothing in this topic yet, start it off"),
    placeholder: (title) => t("groupsCopy.topics.placeholder", "Message in {t}", { t: title }),
  },
  scope: {
    title: t("groupsCopy.scope.title", "Bots"), titleWithBridges: t("groupsCopy.scope.titleWithBridges", "Bots and bridges"),
    noServices: t("groupsCopy.scope.noServices", "No bots in this group."), bridges: t("groupsCopy.scope.bridges", "Bridges"),
    version: (n) => t("groupsCopy.scope.version", "Version {n}", { n: String(n) }),
    frozen: t("groupsCopy.scope.frozen", "Paused. Two different updates arrived, so OM uses neither until its owner publishes a new one."),
    endpoints: (n) => (n === 1 ? t("groupsCopy.scope.endpoints", "1 address in use") : t("groupsCopy.scope.endpoints.2", "{n} addresses in use", { n: String(n) })),
    mappings: (n) => (n === 1 ? t("groupsCopy.scope.mappings", "1 linked chat") : t("groupsCopy.scope.mappings.2", "{n} linked chats", { n: String(n) })),
    bot: {
      mark: t("groupsCopy.scope.bot.mark", "Bot"), unnamed: t("groupsCopy.scope.bot.unnamed", "Unnamed bot"), listTitle: t("groupsCopy.scope.bot.listTitle", "Bots in your groups"), listEmpty: t("groupsCopy.scope.bot.listEmpty", "No bots in your groups."), inGroup: (g) => t("groupsCopy.scope.bot.inGroup", "In {g}", { g }), addedBy: (who, date) => t("groupsCopy.scope.bot.addedBy", "Added by {who} on {date}", { who, date }), here: (n) => (n === 1 ? t("groupsCopy.scope.bot.here", "A bot reads everything said here.") : t("groupsCopy.scope.bot.here.2", "{n} bots read everything said here.", { n: String(n) })), reads: t("groupsCopy.scope.bot.reads", "Reads everything said here."), posts: t("groupsCopy.scope.bot.posts", "Can post here."), silent: t("groupsCopy.scope.bot.silent", "Can't post here."), withdrawn: t("groupsCopy.scope.bot.withdrawn", "Its keys were withdrawn, so it reads and posts nothing."),
      paused: t("groupsCopy.scope.bot.paused", "Paused, because whoever answered for it left. It gets no messages until an admin approves it again."), herePaused: (n) => (n === 1 ? t("groupsCopy.scope.bot.herePaused", "A bot here is paused and gets no messages.") : t("groupsCopy.scope.bot.herePaused.2", "{n} bots here are paused and get no messages.", { n: String(n) })), approve: t("groupsCopy.scope.bot.approve", "Approve"), approveAsk: (name) => t("groupsCopy.scope.bot.approveAsk", "Approve {name} again?", { name }), approveNote: t("groupsCopy.scope.bot.approveNote", "Whoever runs it can read everything said here from now on, and it can post here. It never gets what was said while it was paused. If you leave, it is paused again."),
      withdraw: t("groupsCopy.scope.bot.withdraw", "Withdraw key"), withdrawAsk: (name) => t("groupsCopy.scope.bot.withdrawAsk", "Withdraw the key of {name}?", { name }), withdrawNote: t("groupsCopy.scope.bot.withdrawNote", "For a lost or unsafe bot. It stops reading and posting in this group. To use it again, remove it and add it with a new link."),
      add: t("groupsCopy.scope.bot.add", "Add a bot"), link: t("groupsCopy.scope.bot.link", "Bot link"), linkHint: t("groupsCopy.scope.bot.linkHint", "Whoever runs the bot gives you this link. It starts with om:bot/."), check: t("groupsCopy.scope.bot.check", "Check link"),
      chatStart: t("groupsCopy.scope.bot.chatStart", "Chat with a bot"), chatConfirm: (name) => t("groupsCopy.scope.bot.chatConfirm", "Chat with {name}?", { name }), chatWarning: t("groupsCopy.scope.bot.chatWarning", "Whoever runs this bot can read everything you write in this chat, and it can write to you. Only chat with a bot from someone you trust."), chatYes: t("groupsCopy.scope.bot.chatYes", "Start chat"), chatLine: t("groupsCopy.scope.bot.chatLine", "Bot. Whoever runs it reads what you write here."),
      confirm: (name) => t("groupsCopy.scope.bot.confirm", "Add {name}?", { name }),
      warning: t("groupsCopy.scope.bot.warning", "Whoever runs this bot can read everything said in this group from now on, and it can post here. Only add a bot from someone you trust."),
      yes: t("groupsCopy.scope.bot.yes", "Add bot"), added: t("groupsCopy.scope.bot.added", "Bot added."), remove: t("groupsCopy.scope.bot.remove", "Remove"), removeAsk: (name) => t("groupsCopy.scope.bot.removeAsk", "Remove {name}?", { name }), removeNote: t("groupsCopy.scope.bot.removeNote", "It can't read new messages after that."), cancel: t("groupsCopy.scope.bot.cancel", "Cancel"),
    },
  },
  delivery: {
    title: t("groupsCopy.delivery.title", "How messages are sent"), direct: t("groupsCopy.delivery.direct", "Directly"), beacon: t("groupsCopy.delivery.beacon", "Through a Beacon"),
    offer: t("groupsCopy.delivery.offer", "In a group this big, messages send faster through your Beacon. It can see how many devices are in the group and when they read, but not what anyone says or who they are."),
    use: t("groupsCopy.delivery.use", "Use your Beacon"),
    via: (host) => t("groupsCopy.delivery.via", "Messages in this group go through {host}. It can see how many devices are in the group and when they read, but not what anyone says or who they are.", { host }),
    stop: t("groupsCopy.delivery.stop", "Send directly instead"), stopCost: t("groupsCopy.delivery.stopCost", "Sending gets slower and uses more data."),
    alerts: t("groupsCopy.delivery.alerts", "Alerts when OM is closed"), alertsHint: t("groupsCopy.delivery.alertsHint", "The Beacon above learns your Beacon’s address."),
  },
  refused: (code) => GROUP_REFUSED[code] ?? t("groupsCopy.refused", "That did not work. Try again in a moment."),
  done: { created: (g) => t("groupsCopy.done.created", "{g} is ready, say hi", { g }), invited: t("groupsCopy.done.invited", "Invite on its way!"), removed: t("groupsCopy.done.removed", "Removed from the group."), left: t("groupsCopy.done.left", "You left the group.") },
};
export const groupsKeywords = t("groupsKeywords", "group chat gc room people team family friends create start");

/**
 * Waiting lines for the loading screen, one set per loader style (the theme picks the set; "calm" is the default, "fun" and "hitech" are
 * ready for when those styles get their own animation). Playful, original, never a claim about security and never a promise about timing.
 */
export const loadingLines = {
  // The first new ones also lead the setup wait's few playful lines (operator, 2026-12-28: more, warmer and some fun).
  calm: [
    t("loadingLines.calm.0", "Feeding the carrier pigeons"),
    t("loadingLines.calm.1", "Sharpening pencils for your love letters"),
    t("loadingLines.calm.2", "Tip: a thumbs up is not a love letter"),
    t("loadingLines.calm.3", "Saving a seat for grandma"),
    t("loadingLines.calm.4", "Dusting off the inside jokes"),
    t("loadingLines.calm.5", "Tip: your mom would like a call"),
    t("loadingLines.calm.6", "Rounding up stray hearts"),
    t("loadingLines.calm.7", "Looking under the sofa for the perfect GIF"),
    t("loadingLines.calm.8", "Ironing the speech bubbles"),
    t("loadingLines.calm.9", "Asking the cat to get off the keyboard"),
    t("loadingLines.calm.10", "Tip: send the photo of the dog"),
    t("loadingLines.calm.11", "Chasing a runaway emoji"),
    t("loadingLines.calm.12", "Putting the kettle on for a long chat"),
    t("loadingLines.calm.13", "Warming up your thumbs"),
    t("loadingLines.calm.14", "Tip: a voice note is a hug you can replay"),
    t("loadingLines.calm.15", "Polishing a very shiny hello"),
    t("loadingLines.calm.16", "Untangling the weekend plans"),
    t("loadingLines.calm.17", "Tip: someone is waiting to hear from you"),
    t("loadingLines.calm.18", "Warming up the circle"),
    t("loadingLines.calm.19", "Asking the ring to ripple politely"),
    t("loadingLines.calm.20", "Teaching your messages to whisper"),
    t("loadingLines.calm.21", "Folding very small envelopes"),
    t("loadingLines.calm.22", "Polishing the lock until it squeaks"),
    t("loadingLines.calm.23", "Tucking your chats in"),
    t("loadingLines.calm.24", "Letting the quiet settle"),
    t("loadingLines.calm.25", "Untangling the string between two cups"),
    t("loadingLines.calm.26", "Counting to one, carefully"),
    t("loadingLines.calm.27", "Brewing something warm"),
    t("loadingLines.calm.28", "Smoothing out the ripples"),
    t("loadingLines.calm.29", "No rush, we like it slow"),
  ],
  fun: [
    t("loadingLines.fun.0", "Herding the emoji"),
    t("loadingLines.fun.1", "Bribing the pixels with snacks"),
    t("loadingLines.fun.2", "Doing the thing with the other thing"),
    t("loadingLines.fun.3", "Waking up the group chat (gently)"),
    t("loadingLines.fun.4", "Practising our best typing dots"),
    t("loadingLines.fun.5", "Locating your good vibes"),
    t("loadingLines.fun.6", "Rehearsing the perfect reply"),
    t("loadingLines.fun.7", "Stretching before the big load"),
  ],
  hitech: [
    t("loadingLines.hitech.0", "Aligning the wavefront"),
    t("loadingLines.hitech.1", "Negotiating with the Fresnel zones"),
    t("loadingLines.hitech.2", "Spooling the silence"),
    t("loadingLines.hitech.3", "Tuning the ring to your frequency"),
    t("loadingLines.hitech.4", "Compiling a very small universe"),
    t("loadingLines.hitech.5", "Calibrating the quiet"),
    t("loadingLines.hitech.6", "Phasing in"),
    t("loadingLines.hitech.7", "Syncing with the circle"),
  ],
} as const;

/**
 * Short true lines about OM, for the waits (operator, 2026-12-21). No full stops, no security claims, no other app named. The emoji sit only on the
 * lines where they add something; the loader hides the whole line from screen readers. Setup is the long wait, so it leans on these.
 */
export const ownershipLines: readonly string[] = [
  t("ownershipLines.0", "Who owns OM? You \u{1FAF5}"),
  t("ownershipLines.1", "The messenger you own"),
  t("ownershipLines.2", "No company owns your chats"),
  t("ownershipLines.3", "Built so only you and them can read it"),
  t("ownershipLines.4", "Your space, your rules"),
  t("ownershipLines.5", "Your chats live on your devices"),
  t("ownershipLines.6", "Open source, so anyone can peek inside \u{1F440}"),
  t("ownershipLines.7", "Made by volunteers \u2764\uFE0F, owned by you \u{1F91D}"),
  t("ownershipLines.8", "Say hi to the people you love"),
  t("ownershipLines.9", "Your account, your chats"),
  t("ownershipLines.10", "No ads, nothing to sell you"),
  t("ownershipLines.11", "Groups, calls, photos and files"),
  t("ownershipLines.12", "No phone number needed"),
];

/** Interleaves two small arrays: `every - 1` lines of `main`, then one of `other`. Pure, so the mix is testable. */
export function mixLines(main: readonly string[], other: readonly string[], every: number): readonly string[] {
  const out: string[] = [];
  let o = 0;
  main.forEach((line, i) => {
    out.push(line);
    if (other.length > 0 && (i + 1) % Math.max(1, every - 1) === 0) { out.push(other[o % other.length] ?? ""); o++; }
  });
  return out;
}

export const appStrings: AppStrings = {
  chats: t("appStrings.chats", "Chats"),
  back: t("appStrings.back", "Back to chats"),
  omnibar: t("appStrings.omnibar", "Search"),
  profile: t("appStrings.profile", "Identity"),
  loading: t("appStrings.loading", "Loading"),
  loadFailed: t("appStrings.loadFailed", "Couldn't load. Try again soon."),
  requestsHeading: t("appStrings.requestsHeading", "People who want to reach you"),
  conversationOpened: t("appStrings.conversationOpened", "Conversation opened"),
  notConnected: {
    heading: t("appStrings.notConnected.heading", "Not connected yet"),
    body: t("appStrings.notConnected.body", "Messages can't move until OM connects"),
  },
  vaultUnavailable: {
    heading: t("appStrings.vaultUnavailable.heading", "This browser cannot protect your data"),
    body: t("appStrings.vaultUnavailable.body", "Use an up-to-date browser, not a private window"),
  },
  requests: (n) => plural(n, t("appStrings.requests", "request"), t("appStrings.requests.2", "requests")),
  settings: t("appStrings.settings", "Settings"),
  addProfile: t("appStrings.addProfile", "Add another profile"),
  providerStatus: {
    none: t("appStrings.providerStatus.none", "Not connected. Nothing leaves this device yet."),
    loopback: t("appStrings.providerStatus.loopback", "TEST LOOPBACK PROVIDER, NOT PRODUCTION. Messages never leave this page."),
  },
  coreLoading: t("appStrings.coreLoading", "Getting OM ready"),
  toastDismiss: t("appStrings.toastDismiss", "Dismiss"),
  coreFailed: {
    heading: t("appStrings.coreFailed.heading", "OM could not start"),
    body: t("appStrings.coreFailed.body", "Reload the page. Your data is safe."),
  },
  otherWindow: { heading: t("appStrings.otherWindow.heading", "OM is open in another window"), here: t("appStrings.otherWindow.here", "Use OM here") },
  appName: t("appStrings.appName", "OM"),
  settingsHeading: t("appStrings.settingsHeading", "Settings"),
  settingsSearch: { label: t("appStrings.settingsSearch.label", "Search settings"), none: (query) => t("appStrings.settingsSearch.none", "Nothing matches “{query}”.", { query }) },
  settingsRows: {
    devices: t("appStrings.settingsRows.devices", "Phones and computers with your chats"),
    recovery: t("appStrings.settingsRows.recovery", "If you lose this device"),
    protection: t("appStrings.settingsRows.protection", "When a contact recovers their account"),
    backup: t("appStrings.settingsRows.backup", "Save or restore a file"),
    alerts: t("appStrings.settingsRows.alerts", "New messages while OM is closed"),
    delivery: t("appStrings.settingsRows.delivery", "Carries your messages"),
    lock: t("appStrings.settingsRows.lock", "Ask before OM opens"),
    display: t("appStrings.settingsRows.display", "Theme, text size, spacing and motion"),
    help: t("appStrings.settingsRows.help", "Report a problem or idea"),
    addProfile: t("appStrings.settingsRows.addProfile", "A second identity on this device"),
    deleteIdentity: t("appStrings.settingsRows.deleteIdentity", "Close it for good and remove it"),
    plugins: t("appStrings.settingsRows.plugins", "Add-ons and what they may do"),
    history: t("appStrings.settingsRows.history", "Move history to or from other apps"),
  },
  settingsKeywords: {
    devices: t("appStrings.settingsKeywords.devices", "phone computer linked sessions"),
    recovery: t("appStrings.settingsKeywords.recovery", "safety code backup restore lost"),
    protection: t("appStrings.settingsKeywords.protection", "privacy level recommended hardened maximum privacy protection careful security"),
    backup: t("appStrings.settingsKeywords.backup", "backup restore export import download save file history chats copy move new phone drive usb password"),
    alerts: t("appStrings.settingsKeywords.alerts", "notifications push notice wake closed background badge sound"),
    delivery: t("appStrings.settingsKeywords.delivery", "relay server network connection messages"),
    lock: t("appStrings.settingsKeywords.lock", "password passcode pin passkey fingerprint face biometric privacy security"),
    display: t("appStrings.settingsKeywords.display", "dark mode light theme appearance text size font bigger larger zoom spacing compact density motion animation wallpaper chat background pattern accessibility tabs calls people files"),
    help: t("appStrings.settingsKeywords.help", "bug problem issue report feedback idea suggestion feature request support github version"),
    addProfile: t("appStrings.settingsKeywords.addProfile", "account second identity profile new"),
    deleteIdentity: t("appStrings.settingsKeywords.deleteIdentity", "delete remove close account identity erase leave deregister"),
    plugins: t("appStrings.settingsKeywords.plugins", "plugin plugins add-on addon extension mini app permissions"),
    history: t("appStrings.settingsKeywords.history", "export import archive move history transcript readable copy other app"),
    diagnostics: t("appStrings.settingsKeywords.diagnostics", "diagnostics debug logs version build troubleshoot technical"),
    rawEditor: t("appStrings.settingsKeywords.rawEditor", "edit all settings raw key value config about:config expert advanced reset default"),
    about: t("appStrings.settingsKeywords.about", "about version build install licenses what's new"),
    madeOf: t("appStrings.settingsKeywords.madeOf", "what is om made of how it works pieces parts app beacon keys explained"),
    support: t("appStrings.settingsKeywords.support", "support om help spread the word share tell friends invite post donate contribute heart"),
    beaconSees: t("appStrings.settingsKeywords.beaconSees", "what your beacon can see privacy metadata"),
    storageUsed: t("appStrings.settingsKeywords.storageUsed", "storage space used size"),
    pool: t("appStrings.settingsKeywords.pool", "storage own files keep copies nas s3 r2 cloud drive videos"),
    agent: t("appStrings.settingsKeywords.agent", "ai agent bot assistant mcp api connected services"),
    bots: t("appStrings.settingsKeywords.bots", "bot bots group connected services reads remove"),
  },
  settingsPages: {
    profile: { title: t("appStrings.settingsPages.profile.title", "Profile"), hint: t("appStrings.settingsPages.profile.hint", "Name, address and profiles"), words: t("appStrings.settingsPages.profile.words", "me my name address account identity profile photo picture avatar switch") },
    notifications: { title: t("appStrings.settingsPages.notifications.title", "Notifications"), hint: t("appStrings.settingsPages.notifications.hint", "Alerts for new messages"), words: t("appStrings.settingsPages.notifications.words", "alerts notice push sound badge closed background group chats") },
    privacy: { title: t("appStrings.settingsPages.privacy.title", "Privacy and safety"), hint: t("appStrings.settingsPages.privacy.hint", "Lock, recovery and protection"), words: t("appStrings.settingsPages.privacy.words", "lock recovery protection safety code security password passkey privacy") },
    storage: { title: t("appStrings.settingsPages.storage.title", "Chats and storage"), hint: t("appStrings.settingsPages.storage.hint", "Backups, import and export"), words: t("appStrings.settingsPages.storage.words", "backup file history import export archive save storage") },
    devices: { title: t("appStrings.settingsPages.devices.title", "Devices"), hint: t("appStrings.settingsPages.devices.hint", "Phones and computers"), words: t("appStrings.settingsPages.devices.words", "phone computer linked add device") },
    appearance: { title: t("appStrings.settingsPages.appearance.title", "Appearance"), hint: t("appStrings.settingsPages.appearance.hint", "Theme, text size and motion"), words: t("appStrings.settingsPages.appearance.words", "display theme dark light text size motion look tabs") },
    beacon: { title: t("appStrings.settingsPages.beacon.title", "Your Beacon"), hint: t("appStrings.settingsPages.beacon.hint", "Carries your locked messages"), words: t("appStrings.settingsPages.beacon.words", "beacon message delivery service relay server connection guests") },
    help: { title: t("appStrings.settingsPages.help.title", "Help and about"), hint: t("appStrings.settingsPages.help.hint", "Help, problems and version"), words: t("appStrings.settingsPages.help.words", "help feedback about version support bug diagnostic log made of share invite donate") },
    advanced: { title: t("appStrings.settingsPages.advanced.title", "Advanced"), hint: t("appStrings.settingsPages.advanced.hint", "Plugins and technical settings"), words: t("appStrings.settingsPages.advanced.words", "advanced plugins add-ons extensions technical expert") },
  },
  photo: {
    picker: PHOTO_PICKER,
    card: (inviter) => (inviter === undefined ? t("appStrings.photo.card", "Add a photo so they know you") : t("appStrings.photo.card.2", "Add a photo so {inviter} knows you", { inviter })),
    cardLabel: t("appStrings.photo.cardLabel", "Your photo"),
    cardAdd: t("appStrings.photo.cardAdd", "Add photo"),
    cardLater: t("appStrings.photo.cardLater", "Not now"),
    failed: t("appStrings.photo.failed", "Your photo did not save, try again"),
  },
  settingsWords: {
    "profile.photo": t("appStrings.settingsWords.profile.photo", "photo picture avatar face image profile change remove"),
    "profile.addProfile": t("appStrings.settingsWords.profile.addProfile", "add another profile identity account second new"),
    "profile.delete": t("appStrings.settingsWords.profile.delete", "delete remove close profile identity account erase leave"),
    "notifications.closedAppAlerts": t("appStrings.settingsWords.notifications.closedAppAlerts", "alerts notifications push notice when closed turn on off"),
    "notifications.sound": t("appStrings.settingsWords.notifications.sound", "notifications message sound chime tone ding silent quiet noise"),
    "notifications.callSpeaker": t("appStrings.settingsWords.notifications.callSpeaker", "calls speaker earpiece loudspeaker sound ear phone"),
    "notifications.chats": t("appStrings.settingsWords.notifications.chats", "notifications chats one to one people which"),
    "notifications.rooms": t("appStrings.settingsWords.notifications.rooms", "notifications group chats groups rooms which"),
    "notifications.followedChannels": t("appStrings.settingsWords.notifications.followedChannels", "notifications channels follow new posts alerts"),
    "notifications.ownChannels": t("appStrings.settingsWords.notifications.ownChannels", "notifications my channels posters alerts"),
    "privacy.lockMethod": t("appStrings.settingsWords.privacy.lockMethod", "lock password passkey fingerprint face pin how this device opens"),
    "privacy.idleLock": t("appStrings.settingsWords.privacy.idleLock", "lock when away idle minutes timeout auto lock"),
    "privacy.protectionLevel": t("appStrings.settingsWords.privacy.protectionLevel", "protection level recommended hardened maximum privacy careful"),
    "privacy.readReceipts": t("appStrings.settingsWords.privacy.readReceipts", "read receipts seen ticks check marks"),
    "privacy.presence": t("appStrings.settingsWords.privacy.presence", "online last seen presence active status"),
    "privacy.contactSharing": t("appStrings.settingsWords.privacy.contactSharing", "share my contact card introduce forward profile"),
    "privacy.forwardSender": t("appStrings.settingsWords.privacy.forwardSender", "forward forwarded from sender name"),
    "privacy.forwardMyName": t("appStrings.settingsWords.privacy.forwardMyName", "forward forwarded from my name hide link"),
    "privacy.channelName": t("appStrings.settingsWords.privacy.channelName", "channels follow show my name owner followers"),
    "privacy.linkPreviews": t("appStrings.settingsWords.privacy.linkPreviews", "link previews cards links title"),
    "privacy.recoveryKey": t("appStrings.settingsWords.privacy.recoveryKey", "recovery key get my chats back lost device help another device"),
    "privacy.safetyCode": t("appStrings.settingsWords.privacy.safetyCode", "safety code paper copy recovery"),
    "storage.backupFile": t("appStrings.settingsWords.storage.backupFile", "backup file save restore password chats"),
    "storage.importExport": t("appStrings.settingsWords.storage.importExport", "import export archive history move another app"),
    "devices.linked": t("appStrings.settingsWords.devices.linked", "devices add link remove suspend phone computer"),
    "devices.agent": t("appStrings.settingsWords.devices.agent", "ai agent assistant bot mcp api claude chatgpt connect connected services automation access"),
    "devices.bots": t("appStrings.settingsWords.devices.bots", "bot bots group connected services reads posts remove"),
    "devices.useExisting": t("appStrings.settingsWords.devices.useExisting", "already use om existing account other device switch connect"),
    "appearance.language": t("appStrings.settingsWords.appearance.language", "language idioma 语言 english español 中文 translation"),
    "appearance.theme": t("appStrings.settingsWords.appearance.theme", "theme dark light auto mode"),
    "appearance.textSize": t("appStrings.settingsWords.appearance.textSize", "text size font bigger larger"),
    "appearance.density": t("appStrings.settingsWords.appearance.density", "spacing density compact comfortable"),
    "appearance.motion": t("appStrings.settingsWords.appearance.motion", "motion animation reduce"),
    "appearance.feel": t("appStrings.settingsWords.appearance.feel", "feel focus balanced playful lively calm quiet effects animation stickers"),
    "appearance.wallpaper": t("appStrings.settingsWords.appearance.wallpaper", "wallpaper chat background colour color pattern"),
    "appearance.tabs": t("appStrings.settingsWords.appearance.tabs", "tabs bottom bar calls people contacts files media navigation reorder"),
    "beacon.service": t("appStrings.settingsWords.beacon.service", "beacon message delivery service address relay setup"),
    "beacon.moreServices": t("appStrings.settingsWords.beacon.moreServices", "backup beacon move another delivery service more than one"),
    "beacon.guests": t("appStrings.settingsWords.beacon.guests", "guests people using my beacon invited"),
    "beacon.repair": t("appStrings.settingsWords.beacon.repair", "repair fix broken beacon down not answering not working reinstall"),
    "beacon.update": t("appStrings.settingsWords.beacon.update", "update upgrade new version beacon outdated old release"),
    "beacon.calls": t("appStrings.settingsWords.beacon.calls", "calls group call video call large more people help forward relay turn not connecting strict network"),
    "beacon.extras": t("appStrings.settingsWords.beacon.extras", "how many beacons list extra old unused remove delete cloudflare worker"),
    "beacon.files": t("appStrings.settingsWords.beacon.files", "files keep storage bucket r2 beacon space"),
    "beacon.freeUse": t("appStrings.settingsWords.beacon.freeUse", "free use today usage limit quota allowance ring requests storage full paused cloudflare"),
    "help.report": t("appStrings.settingsWords.help.report", "help report problem feedback idea bug version"),
    "help.diagnosticLog": t("appStrings.settingsWords.help.diagnosticLog", "diagnostic log logs debug report problem bug troubleshoot copy"),
    "advanced.plugins": t("appStrings.settingsWords.advanced.plugins", "plugins add-ons extensions permissions"),
    "help.madeOf": t("appStrings.settingsWords.help.madeOf", "what is om made of how does it work pieces app beacon keys explained"),
    "help.support": t("appStrings.settingsWords.help.support", "support om share invite post tell others spread the word social media other ways to help contribute translate test donate donation money sponsor fund give"),
    "help.version": t("appStrings.settingsWords.help.version", "version build number about which copy site served"),
    "help.install": t("appStrings.settingsWords.help.install", "install app home screen add window desktop"),
    "help.whatsNew": t("appStrings.settingsWords.help.whatsNew", "what's new whats new changes update release notes changelog"),
    "help.privacy": t("appStrings.settingsWords.help.privacy", "privacy policy data collection delete legal"),
    "help.licenses": t("appStrings.settingsWords.help.licenses", "licenses licences open source third party notices credits legal"),
    "beacon.whatItSees": t("appStrings.settingsWords.beacon.whatItSees", "what can it see privacy metadata visible who knows beacon relay delivery"),
    "storage.used": t("appStrings.settingsWords.storage.used", "storage space used size disk full clear quota"),
    "storage.pool": t("appStrings.settingsWords.storage.pool", "own storage files keep copies nas s3 r2 cloud videos backup"),
    "advanced.diagnostics": t("appStrings.settingsWords.advanced.diagnostics", "diagnostics debug version build troubleshoot technical copy"),
    "advanced.editAll": t("appStrings.settingsWords.advanced.editAll", "edit all settings raw key value config expert reset default"),
  },
  settingsNames: {
    "profile.photo": t("appStrings.settingsNames.profile.photo", "Your photo"),
    "profile.addProfile": t("appStrings.settingsNames.profile.addProfile", "Add another profile"),
    "profile.delete": t("appStrings.settingsNames.profile.delete", "Delete this profile"),
    "notifications.closedAppAlerts": t("appStrings.settingsNames.notifications.closedAppAlerts", "Notifications on this device"),
    "notifications.sound": t("appStrings.settingsNames.notifications.sound", "Sound for new messages"),
    "notifications.callSpeaker": t("appStrings.settingsNames.notifications.callSpeaker", "Start voice calls on speaker"),
    "notifications.chats": t("appStrings.settingsNames.notifications.chats", "Chats"),
    "notifications.rooms": t("appStrings.settingsNames.notifications.rooms", "Group chats"),
    "notifications.followedChannels": t("appStrings.settingsNames.notifications.followedChannels", "Alerts for channels you follow"),
    "notifications.ownChannels": t("appStrings.settingsNames.notifications.ownChannels", "Alerts for posters' posts"),
    "privacy.lockMethod": t("appStrings.settingsNames.privacy.lockMethod", "How this device opens OM"),
    "privacy.idleLock": t("appStrings.settingsNames.privacy.idleLock", "Lock when away"),
    "privacy.protectionLevel": t("appStrings.settingsNames.privacy.protectionLevel", "Protection level"),
    "privacy.readReceipts": t("appStrings.settingsNames.privacy.readReceipts", "Read receipts"),
    "privacy.presence": t("appStrings.settingsNames.privacy.presence", "Online and last seen"),
    "privacy.contactSharing": t("appStrings.settingsNames.privacy.contactSharing", "Contact sharing"),
    "privacy.forwardSender": t("appStrings.settingsNames.privacy.forwardSender", "Forwarding"),
    "privacy.forwardMyName": t("appStrings.settingsNames.privacy.forwardMyName", "Your name on forwards"),
    "privacy.channelName": t("appStrings.settingsNames.privacy.channelName", "Your name in channels"),
    "privacy.linkPreviews": t("appStrings.settingsNames.privacy.linkPreviews", "Link previews"),
    "privacy.recoveryKey": t("appStrings.settingsNames.privacy.recoveryKey", "Recovery key"),
    "privacy.safetyCode": t("appStrings.settingsNames.privacy.safetyCode", "Safety code"),
    "storage.backupFile": t("appStrings.settingsNames.storage.backupFile", "Backup file"),
    "storage.importExport": t("appStrings.settingsNames.storage.importExport", "Import and export"),
    "devices.linked": t("appStrings.settingsNames.devices.linked", "Your devices"),
    "devices.agent": t("appStrings.settingsNames.devices.agent", "Agent access"),
    "devices.bots": t("appStrings.settingsNames.devices.bots", "Bots in your groups"),
    "devices.useExisting": t("appStrings.settingsNames.devices.useExisting", "Use my existing OM instead"),
    "appearance.language": t("appStrings.settingsNames.appearance.language", "Language"),
    "appearance.theme": t("appStrings.settingsNames.appearance.theme", "Light or dark"),
    "appearance.textSize": t("appStrings.settingsNames.appearance.textSize", "Text size"),
    "appearance.density": t("appStrings.settingsNames.appearance.density", "Spacing"),
    "appearance.motion": t("appStrings.settingsNames.appearance.motion", "Motion"),
    "appearance.feel": t("appStrings.settingsNames.appearance.feel", "Feel"),
    "appearance.wallpaper": t("appStrings.settingsNames.appearance.wallpaper", "Chat wallpaper"),
    "appearance.tabs": t("appStrings.settingsNames.appearance.tabs", "Tabs"),
    "beacon.service": t("appStrings.settingsNames.beacon.service", "Your Beacon"),
    "beacon.moreServices": t("appStrings.settingsNames.beacon.moreServices", "More than one Beacon"),
    "beacon.guests": t("appStrings.settingsNames.beacon.guests", "Guests"),
    "beacon.repair": t("appStrings.settingsNames.beacon.repair", "Repair your Beacon"),
    "beacon.update": t("appStrings.settingsNames.beacon.update", "Update your Beacon"),
    "beacon.calls": t("appStrings.settingsNames.beacon.calls", "Help for calls"),
    "beacon.extras": t("appStrings.settingsNames.beacon.extras", "Beacons in your account"),
    "beacon.files": t("appStrings.settingsNames.beacon.files", "Files on your Beacon"),
    "beacon.freeUse": t("appStrings.settingsNames.beacon.freeUse", "Free use today"),
    "help.report": t("appStrings.settingsNames.help.report", "Report a problem"),
    "help.diagnosticLog": t("appStrings.settingsNames.help.diagnosticLog", "Add a diagnostic log"),
    "advanced.plugins": t("appStrings.settingsNames.advanced.plugins", "Plugin settings"),
    "help.madeOf": t("appStrings.settingsNames.help.madeOf", "What OM is made of"),
    "help.support": t("appStrings.settingsNames.help.support", "Support OM"),
    "help.version": t("appStrings.settingsNames.help.version", "Version and build"),
    "help.install": t("appStrings.settingsNames.help.install", "Install OM"),
    "help.whatsNew": t("appStrings.settingsNames.help.whatsNew", "What's new"),
    "help.privacy": t("appStrings.settingsNames.help.privacy", "Privacy policy"),
    "help.licenses": t("appStrings.settingsNames.help.licenses", "Open-source licenses"),
    "beacon.whatItSees": t("appStrings.settingsNames.beacon.whatItSees", "What your Beacon can see"),
    "storage.used": t("appStrings.settingsNames.storage.used", "Space used"),
    "storage.pool": t("appStrings.settingsNames.storage.pool", "Your own storage"),
    "advanced.diagnostics": t("appStrings.settingsNames.advanced.diagnostics", "Diagnostics"),
    "advanced.editAll": t("appStrings.settingsNames.advanced.editAll", "Edit all settings"),
  },
  settingsMoreTitles: {
    profile: t("appStrings.settingsMoreTitles.profile", "Delete this profile"), notifications: t("appStrings.settingsMoreTitles.notifications", "Which chats notify you"), privacy: t("appStrings.settingsMoreTitles.privacy", "Visibility and auto-lock"),
    storage: t("appStrings.settingsMoreTitles.storage", "Import, export and space"), devices: t("appStrings.settingsMoreTitles.devices", "Agent access"), appearance: t("appStrings.settingsMoreTitles.appearance", "Tabs, spacing, motion and wallpaper"),
    beacon: t("appStrings.settingsMoreTitles.beacon", "Calls, extra Beacons and privacy"), help: t("appStrings.settingsMoreTitles.help", "Version and licenses"), advanced: t("appStrings.settingsMoreTitles.advanced", "Advanced"),
  },
  settingsAbout: {
    heading: t("appStrings.settingsAbout.heading", "About this app"),
    version: (version, build) => t("appStrings.settingsAbout.version", "OM web {version}, build {build}", { version, build }),
    copyVersion: t("appStrings.settingsAbout.copyVersion", "Copy version"),
    copied: t("appStrings.settingsAbout.copied", "Copied"),
    copyFailed: t("appStrings.settingsAbout.copyFailed", "Couldn't copy. Select the text."),
    servedBy: (host) => t("appStrings.settingsAbout.servedBy", "This app is served by {host}", { host }),
    install: {
      title: t("appStrings.settingsAbout.install.title", "Install OM"),
      hint: t("appStrings.settingsAbout.install.hint", "OM in its own window"),
      iosTitle: t("appStrings.settingsAbout.install.iosTitle", "Install OM on this iPhone or iPad"),
      iosHint: t("appStrings.settingsAbout.install.iosHint", "In Safari: Share, then Add to Home Screen"),
    },
    whatsNew: {
      title: t("appStrings.settingsAbout.whatsNew.title", "What's new"),
      hint: t("appStrings.settingsAbout.whatsNew.hint", "Changes in this version"),
      heading: (version) => t("appStrings.settingsAbout.whatsNew.heading", "What's new in OM {version}", { version }),
      none: t("appStrings.settingsAbout.whatsNew.none", "No notes for this version yet"),
    },
    privacy: {
      title: t("appStrings.settingsAbout.privacy.title", "Privacy policy"),
      hint: t("appStrings.settingsAbout.privacy.hint", "What OM keeps and who sees it"),
    },
    licenses: {
      title: t("appStrings.settingsAbout.licenses.title", "Open-source licenses"),
      hint: t("appStrings.settingsAbout.licenses.hint", "OM's license and libraries"),
      close: t("appStrings.settingsAbout.licenses.close", "Close"),
      retry: t("appStrings.settingsAbout.licenses.retry", "Try again"),
      loading: t("appStrings.settingsAbout.licenses.loading", "Loading"),
      failed: t("appStrings.settingsAbout.licenses.failed", "Couldn't load the licenses. Check your connection."),
      label: t("appStrings.settingsAbout.licenses.label", "Open-source licenses"),
    },
  },
  beaconSees: {
    heading: t("appStrings.beaconSees.heading", "What your Beacon can see"),
    cannot: t("appStrings.beaconSees.cannot", "It can't read your messages, photos or files"),
    sees: [
      t("appStrings.beaconSees.sees.0", "When messages move and roughly their size"),
      t("appStrings.beaconSees.sees.1", "A locked file's size, never its name or contents"),
      t("appStrings.beaconSees.sees.2", "Each device's internet address, like any website"),
      t("appStrings.beaconSees.sees.3", "From timing, maybe who talks to whom, never what's said"),
    ],
    runner: t("appStrings.beaconSees.runner", "Whoever runs it could see the same"),
    beta: t("appStrings.beaconSees.beta", "OM is in beta. It has not been independently audited, and we make no security claims."),
  },
  storageUsed: {
    heading: t("appStrings.storageUsed.heading", "Space used"),
    used: (amount) => t("appStrings.storageUsed.used", "OM uses about {amount} on this device", { amount }),
    unknown: t("appStrings.storageUsed.unknown", "This browser doesn't say how much space OM uses"),
    kept: t("appStrings.storageUsed.kept", "Received files stay in their chats, locked"),
    mayClear: t("appStrings.storageUsed.mayClear", "If space runs low, this browser may clear OM's data. Keep a backup file."),
    where: t("appStrings.storageUsed.where", "This browser only"),
  },
  settingsAdvanced: {
    diagnostics: {
      heading: t("appStrings.settingsAdvanced.diagnostics.heading", "Diagnostics"),
      intro: t("appStrings.settingsAdvanced.diagnostics.intro", "No names, chats or addresses. Nothing leaves unless you copy it."),
      copy: t("appStrings.settingsAdvanced.diagnostics.copy", "Copy diagnostics"),
      copied: t("appStrings.settingsAdvanced.diagnostics.copied", "Copied"),
      copyFailed: t("appStrings.settingsAdvanced.diagnostics.copyFailed", "Couldn't copy. Select the text above."),
      lines: { version: t("appStrings.settingsAdvanced.diagnostics.lines.version", "Version"), build: t("appStrings.settingsAdvanced.diagnostics.lines.build", "Build"), platform: t("appStrings.settingsAdvanced.diagnostics.lines.platform", "Browser"), installed: t("appStrings.settingsAdvanced.diagnostics.lines.installed", "Installed as an app"), online: t("appStrings.settingsAdvanced.diagnostics.lines.online", "Online now"), offlineReady: t("appStrings.settingsAdvanced.diagnostics.lines.offlineReady", "Works offline"), storage: t("appStrings.settingsAdvanced.diagnostics.lines.storage", "Space used on this device"), theme: t("appStrings.settingsAdvanced.diagnostics.lines.theme", "Light or dark") },
      yes: t("appStrings.settingsAdvanced.diagnostics.yes", "yes"),
      no: t("appStrings.settingsAdvanced.diagnostics.no", "no"),
      unknown: t("appStrings.settingsAdvanced.diagnostics.unknown", "unknown"),
    },
    editAll: {
      heading: t("appStrings.settingsAdvanced.editAll.heading", "Edit all settings"),
      warning: t("appStrings.settingsAdvanced.editAll.warning", "Change one only if you know what it does"),
      accept: t("appStrings.settingsAdvanced.editAll.accept", "I understand, show them"),
      search: t("appStrings.settingsAdvanced.editAll.search", "Search all settings"),
      none: (query) => t("appStrings.settingsAdvanced.editAll.none", "No setting matches \"{query}\"", { query }),
      current: t("appStrings.settingsAdvanced.editAll.current", "Now"),
      default: t("appStrings.settingsAdvanced.editAll.default", "Default"),
      noValue: t("appStrings.settingsAdvanced.editAll.noValue", "set on its page"),
      actionKind: t("appStrings.settingsAdvanced.editAll.actionKind", "an action, no value"),
      reset: t("appStrings.settingsAdvanced.editAll.reset", "Reset to default"),
      isDefault: t("appStrings.settingsAdvanced.editAll.isDefault", "Default"),
      open: t("appStrings.settingsAdvanced.editAll.open", "Open its page"),
      tier: (n) => (n === 1 ? t("appStrings.settingsAdvanced.editAll.tier", "top of its page") : n === 2 ? t("appStrings.settingsAdvanced.editAll.tier.2", "its page, second screen") : n === 3 ? t("appStrings.settingsAdvanced.editAll.tier.3", "Advanced") : t("appStrings.settingsAdvanced.editAll.tier.4", "only here")),
      onPage: (page) => t("appStrings.settingsAdvanced.editAll.onPage", "On {page}", { page }),
    },
  },
  settingsProfile: {
    open: (name, detail) => t("appStrings.settingsProfile.open", "{name} {detail}, open your profile", { name, detail }),
    noAddress: t("appStrings.settingsProfile.noAddress", "No OM address yet"),
    addAnother: t("appStrings.settingsProfile.addAnother", "Add another profile"),
    addAnotherHint: t("appStrings.settingsProfile.addAnotherHint", "A second profile on this device"),
    danger: t("appStrings.settingsProfile.danger", "Delete this profile"),
  },
  settingsLock: t("appStrings.settingsLock", "Lock"),
  settingsNeedsAttention: t("appStrings.settingsNeedsAttention", "needs attention"),
  settingsDevices: t("appStrings.settingsDevices", "Devices"),
  settingsRecovery: t("appStrings.settingsRecovery", "Recovery"),
  settingsProtection: t("appStrings.settingsProtection", "Protection"),
  settingsBackup: t("appStrings.settingsBackup", "Backup file"),
  settingsAlerts: t("appStrings.settingsAlerts", "Notifications"),
  settingsHome: t("appStrings.settingsHome", "Message delivery"),
  settingsHelp: t("appStrings.settingsHelp", "Get help"),
  settingsDisplay: t("appStrings.settingsDisplay", "Display"),
  settingsDeleteIdentity: t("appStrings.settingsDeleteIdentity", "Delete this profile"),
  settingsPlugins: t("appStrings.settingsPlugins", "Plugins"),
  settingsHistory: t("appStrings.settingsHistory", "Import and export"),
  backToChats: t("appStrings.backToChats", "Back to chats"),
  shareIn: {
    title: t("appStrings.shareIn.title", "Choose a chat to share to"),
    what: (files, text) => {
      const parts = [...(text ? [t("appStrings.shareIn.what.parts.0.0", "text")] : []), ...(files === 0 ? [] : [files === 1 ? t("appStrings.shareIn.what.parts.1.0", "1 file") : t("appStrings.shareIn.what.parts.1.0.2", "{files} files", { files: String(files) })])];
      return parts.length === 0 ? t("appStrings.shareIn.what", "Nothing here can be shared.") : t("appStrings.shareIn.what.2", "Adds {value} to your message. Nothing sends until you press Send.", { value: parts.join(" and ") });
    },
    skipped: (n) => (n === 1 ? t("appStrings.shareIn.skipped", "Left out 1 file: too big or unreadable") : t("appStrings.shareIn.skipped.2", "Left out {n} files: too big or unreadable", { n: String(n) })),
    cancel: t("appStrings.shareIn.cancel", "Cancel"),
  },
  backToSettings: t("appStrings.backToSettings", "Back to settings"),
  backTo: (place) => t("appStrings.backTo", "Back to {place}", { place }),
  safetyCode: {
    reminder: t("appStrings.safetyCode.reminder", "Lose this device and only your safety code gets you back"),
    action: t("appStrings.safetyCode.action", "Save my safety code"),
  },
  newConversation: { action: t("appStrings.newConversation.action", "New conversation"), title: t("appStrings.newConversation.title", "New conversation"), close: t("appStrings.newConversation.close", "Close") },
  switchProfile: { title: t("appStrings.switchProfile.title", "Switch profile"), close: t("appStrings.switchProfile.close", "Close") },
  omniNameCue: { same: t("appStrings.omniNameCue.same", "Same name as another contact"), alike: t("appStrings.omniNameCue.alike", "Name looks similar to another contact’s") },
  tabs: { calls: t("appStrings.tabs.calls", "Calls"), people: t("appStrings.tabs.people", "People"), files: t("appStrings.tabs.files", "Files") },
  omniActions: {
    invite: t("appStrings.omniActions.invite", "Invite someone to chat"), scan: t("appStrings.omniActions.scan", "Scan QR code"), showQr: t("appStrings.omniActions.showQr", "Show my QR"), useLink: t("appStrings.omniActions.useLink", "Use this invite link"), chats: t("appStrings.omniActions.chats", "Chats"), settings: t("appStrings.omniActions.settings", "Settings"),
  },
  omniKeywords: {
    invite: t("appStrings.omniKeywords.invite", "new conversation message start add contact friend share link send"),
    scan: t("appStrings.omniKeywords.scan", "camera invite code accept qr"),
    showQr: t("appStrings.omniKeywords.showQr", "invite code share my qr"),
    useLink: t("appStrings.omniKeywords.useLink", "accept invitation"),
    chats: t("appStrings.omniKeywords.chats", "home conversations messages back"),
    settings: t("appStrings.omniKeywords.settings", "preferences options account"),
    calls: t("appStrings.omniKeywords.calls", "missed call audio video phone history"),
    people: t("appStrings.omniKeywords.people", "contacts friends address book"),
    files: t("appStrings.omniKeywords.files", "photos videos documents media shared attachments"),
  },
};

export const omnibarCopy: OmnibarCopy = {
  name: t("omnibarCopy.name", "Omnibar"),
  triggerText: t("omnibarCopy.triggerText", "Search"),
  openAction: t("omnibarCopy.openAction", "Open Omnibar"),
  placeholder: t("omnibarCopy.placeholder", "Search"),
  close: t("omnibarCopy.close", "Close Omnibar"),
  clear: t("omnibarCopy.clear", "Clear"),
  results: t("omnibarCopy.results", "Results"),
  suggested: t("omnibarCopy.suggested", "Suggested"),
  kinds: { conversation: t("omnibarCopy.kinds.conversation", "Chat"), action: t("omnibarCopy.kinds.action", "Action"), setting: t("omnibarCopy.kinds.setting", "Setting"), message: t("omnibarCopy.kinds.message", "Message"), file: t("omnibarCopy.kinds.file", "File") },
  none: (query) => t("omnibarCopy.none", "Nothing matches “{query}”.", { query }),
  count: (n) => (n === 0 ? t("omnibarCopy.count", "No results") : n === 1 ? t("omnibarCopy.count.2", "1 result") : t("omnibarCopy.count.3", "{n} results", { n: String(n) })),
};

export const scannerCopy = {
  heading: t("scannerCopy.heading", "Scan a contact’s OM QR"),
  cancel: t("scannerCopy.cancel", "Cancel"),
  cameraFailed: t("scannerCopy.cameraFailed", "The camera did not start. Paste the invite link instead"),
  videoLabel: t("scannerCopy.videoLabel", "Camera view"),
} as const;

export const unlockCopy: UnlockCopy = {
  heading: t("unlockCopy.heading", "Welcome back!"),
  body: t("unlockCopy.body", "Confirm on this device to open your chats."),
  bodyPassphrase: t("unlockCopy.bodyPassphrase", "Type your password to open your chats."),
  passphraseLabel: t("unlockCopy.passphraseLabel", "Password"),
  unlock: t("unlockCopy.unlock", "Open my chats"),
  working: t("unlockCopy.working", "Opening"),
  workingSlow: t("unlockCopy.workingSlow", "Opening your chats. This takes a few seconds."),
  continueCeremony: t("unlockCopy.continueCeremony", "Continue"),
  needsGesture: STAGE,
  errors: VAULT_ERROR,
  openRecovery: t("unlockCopy.openRecovery", "Use my safety code"),
};

const dayFormat = new Intl.DateTimeFormat("en", { year: "numeric", month: "short", day: "numeric" });
const durationText = (ms: number): string => {
  const hours = Math.round(ms / 3_600_000);
  return hours >= 48 && hours % 24 === 0 ? plural(hours / 24, t("durationText", "day"), t("durationText.2", "days")) : plural(hours, t("durationText.3", "hour"), t("durationText.4", "hours"));
};

const outcomeCopy = (prefix: string): OutcomeCopy => ({
  working: t("outcomeCopy.working", "Working on it"),
  pendingAuthorization: t("outcomeCopy.pendingAuthorization", "Waiting for approval from your other devices. Nothing changes until then."),
  pendingNetwork: t("outcomeCopy.pendingNetwork", "Waiting for a connection. OM will keep trying."),
  pendingReconciliation: t("outcomeCopy.pendingReconciliation", "Checking whether this went through. Do not repeat it; OM will tell you."),
  needsAction: NEEDS_ACTION,
  rejected: withPrefix(prefix),
  failed: t("outcomeCopy.failed", "This could not be started, so nothing changed. Try again."),
});

/** Settings > Devices > Agent access (ADR-0421). */
export const agentCopy = {
  title: t("agentCopy.title", "Agent access"),
  intro: t("agentCopy.intro", "Let an AI agent on this computer read the chats you pick, write drafts and send messages."),
  disclosure: t("agentCopy.disclosure", "Anyone you send a message to can keep it, have software or AI process it, or report it. Your agent can read the chats you pick and send them to the AI you use."),
  mainDeviceOnly: t("agentCopy.mainDeviceOnly", "Only a main device can connect an agent. Make this one a main device in Your devices first."),
  code: t("agentCopy.code", "Connect code"),
  codeHint: t("agentCopy.codeHint", "Start the om-agent program on this computer, then paste what “om-agent code” prints."),
  name: t("agentCopy.name", "Name"),
  defaultName: t("agentCopy.defaultName", "My agent"),
  duration: t("agentCopy.duration", "Stays connected for"),
  days: (n: number): string => (n === 365 ? t("agentCopy.year", "1 year") : n === 180 ? t("agentCopy.halfYear", "6 months") : n === 1 ? t("agentCopy.days", "1 day") : t("agentCopy.days.2", "{n} days", { n: String(n) })),
  connect: t("agentCopy.connect", "Connect"),
  noEnd: {
    option: t("agentCopy.noEnd.option", "No end date (dangerous)"),
    short: t("agentCopy.noEnd.short", "No end date: it keeps its access until you disconnect it."),
    title: t("agentCopy.noEnd.title", "Connect with no end date?"),
    warning: [
      t("agentCopy.noEnd.warning.0", "The agent keeps reading, and sending where you let it, until you disconnect it yourself."),
      t("agentCopy.noEnd.warning.1", "If you forget about it, or someone else gets into that computer, nothing ever shuts it off."),
      t("agentCopy.noEnd.warning.2", "An end date is safer. You can always connect again."),
    ],
    yes: t("agentCopy.noEnd.yes", "Connect with no end date"),
    no: t("agentCopy.noEnd.no", "Cancel"),
  },
  useCode: t("agentCopy.useCode", "Use this code"),
  connected: (name: string, until: string): string => t("agentCopy.connected", "{name}, until {until}", { name, until }),
  connectedNoEnd: (name: string): string => t("agentCopy.connectedNoEnd", "{name}, until you disconnect it", { name }),
  link: {
    none: t("agentCopy.link.none", "Paste the connect code to use it on this computer."),
    connecting: t("agentCopy.link.connecting", "Connecting to the program…"),
    connected: t("agentCopy.link.connected", "Connected. It works while OM is open."),
    not_running: t("agentCopy.link.not_running", "Can't reach the program. Start om-agent on this computer. If your browser asks to let OM reach it, allow that."),
    wrong_code: t("agentCopy.link.wrong_code", "That code doesn't match the program. Paste it again."),
  },
  chats: t("agentCopy.chats", "What it may do"),
  every: {
    open: t("agentCopy.every.open", "Give it every chat"),
    title: t("agentCopy.every.title", "Give your agent every chat?"),
    warning: [
      t("agentCopy.every.warning.0", "It reads every chat and group, new ones too, and sends on its own without asking you."),
      t("agentCopy.every.warning.1", "Anyone who messages you could try to trick it into sharing what is in your other chats."),
      t("agentCopy.every.warning.2", "Everyone you chat with sees that you use an AI agent."),
      t("agentCopy.every.warning.3", "It still cannot change your devices, recovery or security settings."),
    ],
    yes: t("agentCopy.every.yes", "Give it every chat"),
    no: t("agentCopy.every.no", "Cancel"),
    on: t("agentCopy.every.on", "It has every chat, new ones too, and sends on its own."),
    off: t("agentCopy.every.off", "Go back to choosing chats"),
  },
  noChats: t("agentCopy.noChats", "No chats yet."),
  accessFor: (chat: string): string => t("agentCopy.accessFor", "Access to {chat}", { chat }),
  access: { none: t("agentCopy.access.none", "No access"), read: t("agentCopy.access.read", "Read"), draft: t("agentCopy.access.draft", "Read and draft"), ask: t("agentCopy.access.ask", "Read, draft and ask to send"), send: t("agentCopy.access.send", "Read, draft and send on its own") },
  mark: t("agentCopy.mark", "Mark what it sends on its own"),
  markHint: t("agentCopy.markHint", "Contacts see “AI agent” on those messages."),
  sendHint: t("agentCopy.sendHint", "It can send without asking you, up to 60 messages an hour."),
  disconnect: t("agentCopy.disconnect", "Disconnect"),
  activity: t("agentCopy.activity", "What it did"),
  noActivity: t("agentCopy.noActivity", "Nothing yet."),
  aChat: t("agentCopy.aChat", "a chat"),
  did: {
    list: (): string => t("agentCopy.did.list", "Listed its chats"),
    read: (chat: string): string => t("agentCopy.did.read", "Read {chat}", { chat }),
    draft: (chat: string): string => t("agentCopy.did.draft", "Wrote a draft for {chat}", { chat }),
    sent: (chat: string): string => t("agentCopy.did.sent", "Sent to {chat} after your yes", { chat }),
    sent_alone: (chat: string): string => t("agentCopy.did.sent_alone", "Sent to {chat} on its own", { chat }),
    refused: (chat: string): string => t("agentCopy.did.refused", "You said no to a message for {chat}", { chat }),
  },
  elsewhere: t("agentCopy.elsewhere", "On your other devices"),
  other: (name: string, device: string, since: string, until: string): string => t("agentCopy.other", "{name}, connected on {value} {since}, until {until}", { name, value: device === "" ? t("agentCopy.other.2", "another device") : device, since, until }),
  otherNoEnd: (name: string, device: string, since: string): string => t("agentCopy.otherNoEnd", "{name} on {device}, since {since}, with no end date", { name, device, since }),
  remove: t("agentCopy.remove", "Remove"),
  removing: t("agentCopy.removing", "Removing when that device is online"),
  approve: {
    title: (chat: string): string => t("agentCopy.approve.title", "Send this to {chat}?", { chat }),
    yes: t("agentCopy.approve.yes", "Send"),
    no: t("agentCopy.approve.no", "Don't send"),
  },
  loading: t("agentCopy.loading", "Loading"),
  failed: t("agentCopy.failed", "Didn't go through."),
  help: t("agentCopy.help", "Anyone you send a message to can keep it, have software or AI process it, or report it. An AI agent you connect can read the chats you pick and send them to the AI you use."),
} as const;

export const devicesCopy: DevicesCopy = {
  controller: {
    promote: t("devicesCopy.controller.promote", "Make this a main device"),
    remove: t("devicesCopy.controller.remove", "Remove with approval"),
    promotionBody: t("devicesCopy.controller.promotionBody", "Main devices approve account changes and help with recovery"),
    newCodeFirst: t("devicesCopy.controller.newCodeFirst", "Make a new safety code first. Nothing changed."),
    removalBody: t("devicesCopy.controller.removalBody", "Both main devices must approve. It stops getting messages and can't come back."),
    removalHere: t("devicesCopy.controller.removalHere", "This will remove the device you're using from your account for good."),
    join: t("devicesCopy.controller.join", "Open a device approval"),
    open: t("devicesCopy.controller.open", "Open approval link"),
    scan: t("devicesCopy.controller.scan", "Scan approval code"),
    link: t("devicesCopy.controller.link", "Private approval link"),
    linkHelp: t("devicesCopy.controller.linkHelp", "On that device: Devices, Open a device approval. Keep this link private."),
    waiting: t("devicesCopy.controller.waiting", "Waiting for your other device."),
    compare: t("devicesCopy.controller.compare", "Check that both devices show the same code."),
    confirm: t("devicesCopy.controller.confirm", "The codes match"),
    cancel: t("devicesCopy.controller.cancel", "Cancel approval"),
  },
  heading: t("devicesCopy.heading", "Devices"),
  loading: t("devicesCopy.loading", "Loading your devices"),
  loadFailed: t("devicesCopy.loadFailed", "Couldn't load your devices. Try again."),
  controlState: {
    control_conflict: t("devicesCopy.controlState.control_conflict", "Your devices disagree, so device and recovery changes wait"),
    safety_freeze: t("devicesCopy.controlState.safety_freeze", "Safety Freeze: devices disagree, so changes wait. Messaging works."),
    fork_detected: t("devicesCopy.controlState.fork_detected", "Account history split. Changes wait until your devices agree."),
  },
  noticesLabel: t("devicesCopy.noticesLabel", "New devices on your account"),
  noticeSeen: t("devicesCopy.noticeSeen", "It was me"),
  deviceLinkedNotice: (label, ms) => t("devicesCopy.deviceLinkedNotice", "New device: {label}, {ms}. Not you? Open it and remove it.", { label, ms: timeFormat.format(ms) }),
  agentNotice: (label) => t("devicesCopy.agentNotice", "An AI agent is connected on {value}. Not you? Remove it in Settings, under Devices.", { value: label === "" ? t("devicesCopy.agentNotice.2", "another device") : label }),
  linkRequestsHeading: t("devicesCopy.linkRequestsHeading", "Devices asking to join"),
  linkRequestRow: (label) => t("devicesCopy.linkRequestRow", "{label} is asking to join your account", { label }),
  currentHeading: t("devicesCopy.currentHeading", "This device"),
  otherHeading: t("devicesCopy.otherHeading", "Your other devices"),
  noOtherDevices: t("devicesCopy.noOtherDevices", "No other devices are linked."),
  historyDegraded: {
    sender: t("devicesCopy.historyDegraded.sender", "Some older chats didn't copy. They're still here."),
    receiver: t("devicesCopy.historyDegraded.receiver", "Some older chats didn't copy. Your other devices have them."),
  },
  linkLater: t("devicesCopy.linkLater", "Set up OM on each device and invite each one"),
  removedHeading: t("devicesCopy.removedHeading", "Removed devices"),
  role: { control: t("devicesCopy.role.control", "Main device"), messaging: t("devicesCopy.role.messaging", "Can send and read messages") },
  state: { active: t("devicesCopy.state.active", "Active"), quarantined: t("devicesCopy.state.quarantined", "Suspended"), revocation_pending: t("devicesCopy.state.revocation_pending", "Removal waiting for approval"), revoked: t("devicesCopy.state.revoked", "Removed for good") },
  lastSeen: {
    now: t("devicesCopy.lastSeen.now", "In use now"), recent: t("devicesCopy.lastSeen.recent", "Used recently"), this_week: t("devicesCopy.lastSeen.this_week", "Used this week"), this_month: t("devicesCopy.lastSeen.this_month", "Used this month"),
    long_ago: t("devicesCopy.lastSeen.long_ago", "Not used for a long time"), never: t("devicesCopy.lastSeen.never", "Never used"),
  },
  cautions: {
    suspend_would_freeze: t("devicesCopy.cautions.suspend_would_freeze", "Suspending it would pause account changes, so remove it instead"),
    last_voting_controller: t("devicesCopy.cautions.last_voting_controller", "It's your only other main device, so it can't be removed here"),
    history_sync_unavailable: t("devicesCopy.cautions.history_sync_unavailable", "A different OM app, so history can't be shared"),
    long_idle: t("devicesCopy.cautions.long_idle", "Unused for a long time. Remove it if you don't have it."),
  },
  enrolled: (ms) => t("devicesCopy.enrolled", "Added {ms}", { ms: dayFormat.format(ms) }),
  thisDevice: t("devicesCopy.thisDevice", "You are using this device now"),
  back: t("devicesCopy.back", "Back to devices"),
  detailsHeading: (label) => label,
  noActions: t("devicesCopy.noActions", "Nothing to change from here"),
  frozenNoActions: t("devicesCopy.frozenNoActions", "Paused during Safety Freeze"),
  suspend: {
    action: t("devicesCopy.suspend.action", "Suspend this device"),
    heading: (label) => t("devicesCopy.suspend.heading", "Suspend {label}?", { label }),
    consequences: [
      t("devicesCopy.suspend.consequences.0", "It stops getting messages and keys right away."),
      t("devicesCopy.suspend.consequences.1", "It stays on your list as suspended."),
      t("devicesCopy.suspend.consequences.2", "Anything already on it stays on it. OM cannot erase it from a distance."),
    ],
    confirm: t("devicesCopy.suspend.confirm", "Suspend it now"),
    cancel: t("devicesCopy.suspend.cancel", "Keep it"),
    done: t("devicesCopy.suspend.done", "Suspended. It no longer gets new messages."),
  },
  revoke: {
    action: t("devicesCopy.revoke.action", "Remove permanently"),
    heading: (label) => t("devicesCopy.revoke.heading", "Remove {label} for good?", { label }),
    consequences: [
      t("devicesCopy.revoke.consequences.0", "It can't be used again unless linked as new."),
      t("devicesCopy.revoke.consequences.1", "It stops getting messages once removal is final."),
      t("devicesCopy.revoke.consequences.2", "Anything already on it stays on it. OM cannot erase it from a distance."),
      t("devicesCopy.revoke.consequences.3", "Other devices may need to approve."),
    ],
    confirm: t("devicesCopy.revoke.confirm", "Remove it for good"),
    cancel: t("devicesCopy.revoke.cancel", "Keep it"),
    done: t("devicesCopy.revoke.done", "Removed for good."),
  },
  pendingHeading: t("devicesCopy.pendingHeading", "Still in progress"),
  pendingKind: {
    OfferDeviceLink: t("devicesCopy.pendingKind.OfferDeviceLink", "Preparing a code for a new device"),
    ApproveDeviceLink: t("devicesCopy.pendingKind.ApproveDeviceLink", "Approving a new device"),
    RejectDeviceLink: t("devicesCopy.pendingKind.RejectDeviceLink", "Turning down a new device"),
    SuspendDevice: t("devicesCopy.pendingKind.SuspendDevice", "Suspending a device"),
    RevokeDevice: t("devicesCopy.pendingKind.RevokeDevice", "Removing a device"),
  },
  notice: {
    notTold: t("devicesCopy.notice.notTold", "Not told yet"),
    notToldDetail: (label) => t("devicesCopy.notice.notToldDetail", "OM will tell {label} when it connects", { label }),
    lastTried: (ms) => t("devicesCopy.notice.lastTried", "Last tried {ms}.", { ms: timeFormat.format(ms) }),
    held: (label) => t("devicesCopy.notice.held", "{label} is paused. It will be told when you turn it back on.", { label }),
    tryNow: t("devicesCopy.notice.tryNow", "Try now"),
    strictOffAsk: t("devicesCopy.notice.strictOffAsk", "Turn off? New devices get added even if another can't be told yet."),
    strictOffConfirm: t("devicesCopy.notice.strictOffConfirm", "Yes, turn it off"),
    strictOffCancel: t("devicesCopy.notice.strictOffCancel", "Keep it on"),
    strictOption: t("devicesCopy.notice.strictOption", "Only add a device when all my other devices can be told right away"),
    strictHelp: t("devicesCopy.notice.strictHelp", "Off: add even if a device is offline; OM tells it later. On: add only when all can be told now."),
    notSetUp: t("devicesCopy.notice.notSetUp", "Not set up yet"),
    notSetUpDetail: (label) => t("devicesCopy.notice.notSetUpDetail", "{label} never finished setting up. Remove it and add it again.", { label }),
    tooManyOwed: t("devicesCopy.notice.tooManyOwed", "Reconnect or remove a device that missed earlier changes"),
    accountTooLarge: t("devicesCopy.notice.accountTooLarge", "Too large to add a device now. Nothing changed."),
    recoveredAlone: t("devicesCopy.notice.recoveredAlone", "A safety-code recovery can't add devices yet. Nothing changed."),
    historyNotCheckable: t("devicesCopy.notice.historyNotCheckable", "A new device couldn't check this account yet. Nothing changed."),
  },
  link: {
    start: t("devicesCopy.link.start", "Add a device"),
    notControl: t("devicesCopy.link.notControl", "Add devices from a main device"),
    heading: t("devicesCopy.link.heading", "Add a device"),
    body: t("devicesCopy.link.body", "On your new device, choose \u201cI already use OM\u201d and scan or type what shows here. Check both codes match."),
    show: t("devicesCopy.link.show", "Show the code and link"),
    cancel: t("devicesCopy.link.cancel", "Cancel"),
    qrLabel: t("devicesCopy.link.qrLabel", "QR code that adds a device to your account"),
    qrBadge: t("devicesCopy.link.qrBadge", "Adds a device to your account"),
    qrNotInvite: t("devicesCopy.link.qrNotInvite", "Not a chat invite. Don't share it; show it only to your own device."),
    linkLabel: t("devicesCopy.link.linkLabel", "Link to type on the new device"),
    copyLink: t("devicesCopy.link.copyLink", "Copy link"),
    copied: t("devicesCopy.link.copied", "Link copied"),
    copyFailed: t("devicesCopy.link.copyFailed", "Couldn’t copy the link. You can select and copy it yourself."),
    expires: (ms) => t("devicesCopy.link.expires", "Works until {ms}", { ms: timeFormat.format(ms) }),
    nextStep: t("devicesCopy.link.nextStep", "On the new device, choose \u201cI already use OM\u201d, then scan this code or type the link."),
    offerState: {
      waiting_for_scan: t("devicesCopy.link.offerState.waiting_for_scan", "Waiting for the new device"),
      awaiting_approval: t("devicesCopy.link.offerState.awaiting_approval", "Check the codes below"),
      linked: t("devicesCopy.link.offerState.linked", "The new device is linked."),
      rejected: t("devicesCopy.link.offerState.rejected", "You turned this down. The device was not linked."),
      expired: t("devicesCopy.link.offerState.expired", "Expired. Show a new code."),
    },
    tryAgain: t("devicesCopy.link.tryAgain", "Show a new code"),
    reviewHeading: t("devicesCopy.link.reviewHeading", "Check the new device"),
    who: (label) => t("devicesCopy.link.who", "{label} is asking to join your account.", { label }),
    codeLabel: t("devicesCopy.link.codeLabel", "Security code"),
    codeHint: t("devicesCopy.link.codeHint", "Link only if both devices show the same code"),
    warning: t("devicesCopy.link.warning", "Only link a device you hold. It reads new messages and copies older chats, not photos or files."),
    announce: t("devicesCopy.link.announce", "Your other devices are always told"),
    sharesBeacon: t("devicesCopy.link.sharesBeacon", "It uses your Beacon. Removing it later cuts it off there too."),
    beaconFull: t("devicesCopy.link.beaconFull", "Too many devices. Remove one you don't use."),
    approve: t("devicesCopy.link.approve", "The codes match. Link it"),
    reject: t("devicesCopy.link.reject", "This is not my device"),
    requestState: {
      awaiting_approval: t("devicesCopy.link.requestState.awaiting_approval", "Waiting for your decision"),
      pending_authorization: t("devicesCopy.link.requestState.pending_authorization", "Waiting for approval from your other devices"),
      approved: t("devicesCopy.link.requestState.approved", "Linked"),
      rejected: t("devicesCopy.link.requestState.rejected", "Turned down"),
      expired: t("devicesCopy.link.requestState.expired", "Request expired. Show a new code."),
    },
    linked: t("devicesCopy.link.linked", "The new device is linked."),
    rejectedDone: t("devicesCopy.link.rejectedDone", "Turned down. The device was not linked."),
    done: t("devicesCopy.link.done", "Back to devices"),
  },
  outcome: outcomeCopy(t("devicesCopy.outcome", "Not done.")),
};
/** The same for an invited person on a friend's Beacon, which takes no devices from them (ADR-0377). */
export const guestDevicesCopy: DevicesCopy = {
  ...devicesCopy,
  outcome: { ...devicesCopy.outcome, rejected: { ...devicesCopy.outcome.rejected, not_beacon_owner: t("guestDevicesCopy.outcome.rejected.not_beacon_owner", "Set up your own Beacon first, then add devices") } },
};

/** The new device's side of linking (deviation D24): reached from \u201cI already use OM\u201d on first run. */
export const joinCopy: JoinCopy = {
  heading: t("joinCopy.heading", "Link to your account"),
  body: t("joinCopy.body", "On your other device: Settings, Devices, Add a device. Scan its code or type the link."),
  scan: t("joinCopy.scan", "Scan the code"),
  scanNothing: t("joinCopy.scanNothing", "No code found. Try again or type the link."),
  pasteLabel: t("joinCopy.pasteLabel", "Link from your other device"),
  pasteHint: t("joinCopy.pasteHint", "It starts with om:link/"),
  open: t("joinCopy.open", "Continue"),
  parseError: {
    empty: t("joinCopy.parseError.empty", "Type the link first."),
    too_long: t("joinCopy.parseError.too_long", "Too long to be a device link"),
    malformed: t("joinCopy.parseError.malformed", "That does not look like an OM device link. An invitation to chat will not work here."),
  },
  cancel: t("joinCopy.cancel", "Start over"),
  codeLabel: t("joinCopy.codeLabel", "Security code"),
  codeHint: t("joinCopy.codeHint", "Approve there only if both codes match"),
  state: {
    awaiting_approval: t("joinCopy.state.awaiting_approval", "Waiting for you to approve this on your other device."),
    pending_authorization: t("joinCopy.state.pending_authorization", "Waiting for approval from your other devices."),
    approved: t("joinCopy.state.approved", "Linked. Copying older chats; photos and files stay there."),
    rejected: t("joinCopy.state.rejected", "Your other device turned this down. Nothing was linked."),
    expired: t("joinCopy.state.expired", "Expired. Show a new code on your other device."),
  },
  joined: t("joinCopy.joined", "You are linked. Opening OM."),
  tryAgain: t("joinCopy.tryAgain", "Start over"),
  outcome: outcomeCopy(t("joinCopy.outcome", "Could not start.")),
};

/** First run, extended with \u201cI already use OM\u201d (deviation D24). Declared here because it uses the join copy, which uses the shared outcome wording. */
/** "I lost my devices" (ADR-0200, ADR-0202, ADR-0203). Plain words: no pins, heads, epochs or technical names of the delivery service. */
export const reconnectCopy = {
  heading: t("reconnectCopy.heading", "Reconnect with your contacts"),
  reconnect: (name: string) => t("reconnectCopy.reconnect", "Reconnect with {name}", { name }),
  link: (name: string) => t("reconnectCopy.link", "Invitation link for {name}", { name }),
  share: t("reconnectCopy.share", "Send them this link, then accept their request"),
  copyLink: t("reconnectCopy.copyLink", "Copy link"),
  copied: t("reconnectCopy.copied", "Link copied"),
  copyFailed: t("reconnectCopy.copyFailed", "Couldn’t copy the link. You can select and copy it yourself."),
  waiting: t("reconnectCopy.waiting", "Waiting to reconnect"),
  locked: t("reconnectCopy.locked", "Type your Relationship code to get your contacts back"),
  ready: t("reconnectCopy.ready", "Ready when you are"),
  open: (name: string) => t("reconnectCopy.open", "Open chat with {name}", { name }),
  outcome: outcomeCopy(t("reconnectCopy.outcome", "Could not reconnect.")),
};

export const lostDevicesCopy: LostDevicesCopy = {
  heading: t("lostDevicesCopy.heading", "Get your account back"),
  intro: t("lostDevicesCopy.intro", "Enter your saved recovery key. Nothing is sent until you ask."),
  keyLabel: t("lostDevicesCopy.keyLabel", "Your recovery key"),
  keyHint: t("lostDevicesCopy.keyHint", "Capitals, spaces and dashes don't matter"),
  placeLabel: t("lostDevicesCopy.placeLabel", "Where it is saved (only if your key does not say)"),
  placeHint: t("lostDevicesCopy.placeHint", "Only if your saved sheet gave an address"),
  scan: t("lostDevicesCopy.scan", "Scan the recovery code"),
  scanNothing: t("lostDevicesCopy.scanNothing", "No code found. Type or paste your key."),
  find: t("lostDevicesCopy.find", "Find my account"),
  cancel: t("lostDevicesCopy.cancel", "Back"),
  looking: t("lostDevicesCopy.looking", "Looking for your account"),
  stage: {
    needs_place: t("lostDevicesCopy.stage.needs_place", "This key doesn't say where your account is. Add the address from your sheet."),
    not_found: t("lostDevicesCopy.stage.not_found", "No account found for this key. Check it."),
    cant_read: t("lostDevicesCopy.stage.cant_read", "This key can't open it. Check the key."),
    out_of_date: t("lostDevicesCopy.stage.out_of_date", "Found an old copy, so it wasn't used. Try later."),
    conflict: t("lostDevicesCopy.stage.conflict", "Doesn't match your sheet, so nothing was sent"),
    floor_table_full: t("lostDevicesCopy.stage.floor_table_full", "This device has saved as many recovery attempts as it can."),
  },
  foundHeading: t("lostDevicesCopy.foundHeading", "Your saved account was found"),
  foundBody: t("lostDevicesCopy.foundBody", "Ask for it back. Your other devices can stop it; otherwise you wait unless one approves."),
  evidence: {
    pinned: t("lostDevicesCopy.evidence.pinned", "Your sheet lets this device finish after the wait"),
    other: t("lostDevicesCopy.evidence.other", "Finishing needs another device's approval or your saved sheet"),
  },
  ask: t("lostDevicesCopy.ask", "Ask for my account back"),
  waitingHeading: t("lostDevicesCopy.waitingHeading", "Waiting to get your account back"),
  waitingBody: t("lostDevicesCopy.waitingBody", "Keep OM open while you wait"),
  remaining: (ms) => {
    if (ms <= 0) return t("lostDevicesCopy.remaining", "The wait is over. Making sure nothing changed.");
    const hours = Math.ceil(ms / 3_600_000);
    if (hours >= 36) return t("lostDevicesCopy.remaining.2", "About {value} days left.", { value: String(Math.round(hours / 24)) });
    if (hours >= 2) return t("lostDevicesCopy.remaining.3", "About {hours} hours left.", { hours: String(hours) });
    return t("lostDevicesCopy.remaining.4", "Less than an hour left.");
  },
  waitDone: t("lostDevicesCopy.waitDone", "Your account is back on this device."),
  checkAgain: t("lostDevicesCopy.checkAgain", "Check again now"),
  sendAgain: t("lostDevicesCopy.sendAgain", "Send again"),
  vetoCheckIncomplete: t("lostDevicesCopy.vetoCheckIncomplete", "Can't confirm no device objected. Wait, or approve on another."),
  stop: t("lostDevicesCopy.stop", "Stop asking"),
  approval: {
    heading: t("lostDevicesCopy.approval.heading", "Do you still have another device?"),
    body: t("lostDevicesCopy.approval.body", "A working device can approve now: Settings, Recovery, help another device. Enter its link."),
    linkLabel: t("lostDevicesCopy.approval.linkLabel", "Link from your other device"),
    linkHint: t("lostDevicesCopy.approval.linkHint", "It starts with om:recover-approve/. This is not a link to add a device."),
    join: t("lostDevicesCopy.approval.join", "Continue"),
    state: {
      waiting_for_controller: t("lostDevicesCopy.approval.state.waiting_for_controller", "Compare the six digits, then approve on the other device"),
      receiving: t("lostDevicesCopy.approval.state.receiving", "Approved. Checking."),
      done: t("lostDevicesCopy.approval.state.done", "Approved and checked. Finishing now."),
      failed: t("lostDevicesCopy.approval.state.failed", "Didn't work; your request stands. Get a new link."),
      expired: t("lostDevicesCopy.approval.state.expired", "Link expired; your request stands. Get a new link."),
    },
    codeLabel: t("lostDevicesCopy.approval.codeLabel", "Check code"),
    codeHint: t("lostDevicesCopy.approval.codeHint", "These six digits must match the ones on your other device."),
    parseError: t("lostDevicesCopy.approval.parseError", "That does not look like a recovery link from your other device."),
  },
  ended: {
    vetoed: t("lostDevicesCopy.ended.vetoed", "A device said this wasn't you. Nothing changed."),
    stale: t("lostDevicesCopy.ended.stale", "Your account changed while waiting. Start over."),
    cancelled: t("lostDevicesCopy.ended.cancelled", "You stopped asking. Nothing changed on this device."),
  },
  startOver: t("lostDevicesCopy.startOver", "Start over"),
  forgetAttempt: t("lostDevicesCopy.forgetAttempt", "Forget this attempt"),
  forgetEffect: t("lostDevicesCopy.forgetEffect", "Forgets what this attempt checked"),
  contacts: {
    label: t("lostDevicesCopy.contacts.label", "Relationship code (contacts only)"),
    add: t("lostDevicesCopy.contacts.add", "Add code"),
    entryHint: t("lostDevicesCopy.contacts.entryHint", "Only if you have one. It brings your contacts back"),
    mismatch: t("lostDevicesCopy.contacts.mismatch", "Check both codes. The second must be the one made with this safety code"),
    wrong: t("lostDevicesCopy.contacts.wrong", "That code wasn't made with your safety code"),
    unreadable: t("lostDevicesCopy.contacts.unreadable", "The saved contacts can't be opened with that code"),
    locked: t("lostDevicesCopy.contacts.locked", "Your contacts are locked with your Relationship code. Added later, they hear about your new device only then"),
    open: t("lostDevicesCopy.contacts.open", "Your contacts will come back"),
  },
  outcome: joinCopy.outcome,
};

/** A new safety code from Settings > Recovery (ADR-0205). */
export const replaceRecoveryCopy = {
  action: t("replaceRecoveryCopy.action", "Make a new safety code"),
  pausedBody: t("replaceRecoveryCopy.pausedBody", "Recovery updates paused after a device change. Make a new code to resume."),
  body: t("replaceRecoveryCopy.body", "The old code works until the new one is active"),
} as const;

/** A device that still works helps another device get the account back (ADR-0203). */
export const approveRecoveryCopy: ApproveRecoveryCopy = {
  action: t("approveRecoveryCopy.action", "Help another device get the account back"),
  heading: t("approveRecoveryCopy.heading", "Help another device get the account back"),
  body: t("approveRecoveryCopy.body", "Only for your own new device. Never use it for someone else."),
  show: t("approveRecoveryCopy.show", "Show the link and code"),
  back: t("approveRecoveryCopy.back", "Back"),
  linkHeading: t("approveRecoveryCopy.linkHeading", "Link for the new device"),
  notInvitation: t("approveRecoveryCopy.notInvitation", "This is not an invitation to chat and not a link to add a device."),
  waiting: t("approveRecoveryCopy.waiting", "Waiting for the new device (5 minutes)"),
  codeLabel: t("approveRecoveryCopy.codeLabel", "Check code"),
  codeHint: t("approveRecoveryCopy.codeHint", "Approve only if the digits match and it's you"),
  confirm: t("approveRecoveryCopy.confirm", "Yes, this is me"),
  confirmNote: t("approveRecoveryCopy.confirmNote", "This removes the account from every old device, including this one."),
  decline: t("approveRecoveryCopy.decline", "No, stop this"),
  state: {
    waiting_for_device: t("approveRecoveryCopy.state.waiting_for_device", "Waiting for the new device."),
    awaiting_confirmation: t("approveRecoveryCopy.state.awaiting_confirmation", "The new device is asking. Compare the digits."),
    approved: t("approveRecoveryCopy.state.approved", "Approved. The new device now has the account."),
    declined: t("approveRecoveryCopy.state.declined", "Stopped. Nothing was approved."),
    failed: t("approveRecoveryCopy.state.failed", "Didn't work; nothing approved. Start again."),
    expired: t("approveRecoveryCopy.state.expired", "Link expired. Start again."),
  },
  outcome: joinCopy.outcome,
};

/** The words on the invite QR card, which also travel with the saved picture. */
export const inviteCardCopy = {
  caption: t("inviteCardCopy.caption", "Scan to message me on OM"),
  detail: (expiresAt: number): string => t("inviteCardCopy.detail", "Works once, until {expiresAt}", { expiresAt: new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(expiresAt) }),
  fileName: "OM-QR.png",
} as const;

export const onboardingCopy: OnboardingCopy = {
  ...onboardingBase,
  // "I already use OM" (deviation D24): offered only when this install can reach a delivery service for the linking ceremony.
  join: {
    choiceHeading: t("onboardingCopy.join.choiceHeading", "How would you like to start?"),
    startNew: t("onboardingCopy.join.startNew", "Start new"),
    startNewHint: t("onboardingCopy.join.startNewHint", "A new account on this device"),
    useExisting: t("onboardingCopy.join.useExisting", "I already use OM"),
    useExistingHint: t("onboardingCopy.join.useExistingHint", "Link to your OM on another device"),
    protectHeading: t("onboardingCopy.join.protectHeading", "Secure this device first"),
    protectBody: t("onboardingCopy.join.protectBody", "OM locks itself here before joining your account"),
    protectAction: t("onboardingCopy.join.protectAction", "Next: Secure this device"),
    back: t("onboardingCopy.join.back", "Back"),
    link: joinCopy,
    recover: {
      choice: t("onboardingCopy.join.recover.choice", "I lost my devices"),
      hint: t("onboardingCopy.join.recover.hint", "With the recovery key you saved"),
      protectHeading: t("onboardingCopy.join.recover.protectHeading", "Secure this device first"),
      protectBody: t("onboardingCopy.join.recover.protectBody", "OM locks itself here before finding your account"),
      protectAction: t("onboardingCopy.join.recover.protectAction", "Next: Secure this device"),
      lost: lostDevicesCopy,
    },
  },
};

/** The one notice shown for a push while OM is closed: no name, count, chat or text (ADR-0210). Stored for the service worker when alerts are turned on. */
export const alertsNotice = { title: t("alertsNotice.title", "OM"), body: t("alertsNotice.body", "New message") } as const;
/** The Android app's own standing notice while it listens (ADR-0364). */
export const alertsListening = t("alertsListening", "Waiting for new messages");
export const alertsCopy: AlertsCopy = {
  heading: t("alertsCopy.heading", "Notifications"),
  intro: t("alertsCopy.intro", "Get notified on this device when someone writes, even when OM is closed"),
  infoLabel: t("alertsCopy.infoLabel", "More about notifications"),
  privacy: t("alertsCopy.privacy", "A notification only says New message. Your browser's push service (Google, Apple or Mozilla) learns when this device is woken, never who wrote or what."),
  ios: t("alertsCopy.ios", "On iPhone and iPad (iOS 16.4+), add OM to your Home Screen first (Share, then Add to Home Screen) and open it there."),
  limit: t("alertsCopy.limit", "Notifications can be late, for example in power saving. Nothing is lost."),
  calls: t("alertsCopy.calls", "Calls ring only while OM is open"),
  loading: t("alertsCopy.loading", "Loading"),
  loadFailed: t("alertsCopy.loadFailed", "Notifications could not be loaded. Try again in a moment."),
  unavailable: {
    no_browser: t("alertsCopy.unavailable.no_browser", "This browser cannot show notifications while OM is closed."),
    needs_install: t("alertsCopy.unavailable.needs_install", "Add OM to your Home Screen first, then open it from there and come back here."),
    no_home: t("alertsCopy.unavailable.no_home", "Your Beacon doesn't offer notifications"),
    many_profiles: t("alertsCopy.unavailable.many_profiles", "Notifications work only with one profile on this device"),
    unfinished: t("alertsCopy.unavailable.unfinished", "Finish setting up first to get these"),
  },
  failure: {
    denied: t("alertsCopy.failure.denied", "Blocked. Allow notifications in your browser or phone settings."),
    refused: t("alertsCopy.failure.refused", "Your Beacon did not accept this device. Notifications stay off."),
    full: t("alertsCopy.failure.full", "Too many devices. Turn notifications off on another one."),
    unreachable: t("alertsCopy.failure.unreachable", "OM could not reach your Beacon. Notifications stay off; try again in a moment."),
    failed: t("alertsCopy.failure.failed", "Notifications could not be turned on. Nothing was changed."),
    unavailable: t("alertsCopy.failure.unavailable", "Notifications are not available here."),
  },
  off: t("alertsCopy.off", "Off on this device"),
  on: t("alertsCopy.on", "On for this device"),
  turnOn: t("alertsCopy.turnOn", "Turn on notifications"),
  turnOff: t("alertsCopy.turnOff", "Turn off"),
  maximum: {
    title: t("alertsCopy.maximum.title", "Turn on notifications at Maximum Privacy?"),
    body: t("alertsCopy.maximum.body", "Notifications let your browser's push service see when each one arrives. Maximum Privacy keeps that off."),
    confirm: t("alertsCopy.maximum.confirm", "Turn on anyway"),
    keepOff: t("alertsCopy.maximum.keepOff", "Keep off"),
  },
  paused: { body: t("alertsCopy.paused.body", "Maximum Privacy pauses new sign-ups. Existing ones can last 30 days unless turned off."), keep: t("alertsCopy.paused.keep", "Keep notifications on") },
  turnedOn: t("alertsCopy.turnedOn", "Notifications are on for this device."),
  turnedOff: t("alertsCopy.turnedOff", "Notifications are off for this device."),
};

/** Settings > Notifications > More: which chats may wake this device. Applied at your Beacon, like muting a chat. */
export const messageSoundCopy = {
  label: t("messageSoundCopy.label", "Sound for new messages"),
  hint: t("messageSoundCopy.hint", "A short chime on this device. Muted chats stay silent"),
} as const;

export const callSpeakerCopy = {
  label: t("callSpeakerCopy.label", "Start voice calls on speaker"),
  hint: t("callSpeakerCopy.hint", "Off: you hear a call at your ear, like a phone call. The speaker button in a call changes it at any time"),
} as const;

export const notifyTypesCopy = {
  heading: t("notifyTypesCopy.heading", "Which chats notify you"),
  hint: t("notifyTypesCopy.hint", "Off means quiet, like a muted chat"),
  chats: t("notifyTypesCopy.chats", "Chats"),
  rooms: t("notifyTypesCopy.rooms", "Group chats"),
} as const;

export const protectionCopy: ProtectionCopy = {
  heading: t("protectionCopy.heading", "Protection"),
  intro: t("protectionCopy.intro", "All levels use the same strong encryption"),
  scope: t("protectionCopy.scope", "For now it only changes recovery: how long yours waits, whether OM asks before a contact's finishes, and how your contacts are saved."),
  loading: t("protectionCopy.loading", "Loading protection"),
  loadFailed: t("protectionCopy.loadFailed", "Protection could not be loaded. Try again in a moment."),
  levelsLabel: t("protectionCopy.levelsLabel", "Protection levels"),
  level: {
    recommended: { name: t("protectionCopy.level.recommended.name", "Recommended"), body: t("protectionCopy.level.recommended.body", "Accepts a contact's recovery by itself after a wait") },
    hardened: { name: t("protectionCopy.level.hardened.name", "Hardened"), body: t("protectionCopy.level.hardened.body", "Asks you to confirm it's them") },
    maximum: { name: t("protectionCopy.level.maximum.name", "Maximum Privacy"), body: t("protectionCopy.level.maximum.body", "Most careful. Asks too, and your contacts need a second code") },
  },
  custom: t("protectionCopy.custom", "Custom: changed one by one. Pick a level to reset."),
  inUse: t("protectionCopy.inUse", "In use"),
  use: (name) => t("protectionCopy.use", "Use {name}", { name }),
  cost: {
    hardened: t("protectionCopy.cost.hardened", "You will be asked each time a contact gets their account back. Make a new safety code to have getting yours back wait 7 days, not 3."),
    maximum: t("protectionCopy.cost.maximum", "You will be asked each time a contact gets their account back. Your contacts aren't saved for recovery until you make a new safety code, which comes with a second one. With that code, getting your account back waits 7 days, not 3."),
  },
  loosen: {
    title: (name) => t("protectionCopy.loosen.title", "Use {name} instead?", { name }),
    body: {
      recommended: t("protectionCopy.loosen.body.recommended", "OM will accept a contact's account recovery by itself after its waiting time, without asking you. This is less careful."),
      hardened: t("protectionCopy.loosen.body.hardened", "OM will ask you to confirm a contact's account recovery, but this level is less careful than the one you use now."),
      maximum: t("protectionCopy.loosen.body.maximum", "This level is less careful than the one you use now."),
    },
    confirm: (name) => t("protectionCopy.loosen.confirm", "Yes, use {name}", { name }),
    keep: t("protectionCopy.loosen.keep", "Keep what I have now"),
  },
  applied: (name) => t("protectionCopy.applied", "Now using {name}.", { name }),
  refused: t("protectionCopy.refused", "Nothing changed. Try again in a moment."),
};

export const recoveryCopy: RecoveryCopy = {
  heading: t("recoveryCopy.heading", "Recovery"),
  loading: t("recoveryCopy.loading", "Loading recovery"),
  loadFailed: t("recoveryCopy.loadFailed", "Recovery details could not be loaded. Try again in a moment."),
  back: t("recoveryCopy.back", "Back to recovery"),
  policy: {
    on: t("recoveryCopy.policy.on", "Recovery is on. If you lose your devices, you can get your account back."),
    pending: t("recoveryCopy.policy.pending", "Save your safety code to finish recovery. Until then, losing this device could lose the account."),
    off_explicit: t("recoveryCopy.policy.off_explicit", "Recovery is off. If you lose all your devices, this account is gone."),
  },
  custodiansHeading: t("recoveryCopy.custodiansHeading", "Where your recovery is kept"),
  custodian: {
    synced_passkey: t("recoveryCopy.custodian.synced_passkey", "Your passkeys"),
    recovery_key: t("recoveryCopy.custodian.recovery_key", "Your safety code"),
    trusted_contacts: t("recoveryCopy.custodian.trusted_contacts", "People you trust"),
    spare_device: t("recoveryCopy.custodian.spare_device", "A spare device or security key"),
  },
  distributionBound: t("recoveryCopy.distributionBound", "(works only with this version of OM)"),
  scopesHeading: t("recoveryCopy.scopesHeading", "What recovery can bring back"),
  scope: {
    identity: { title: t("recoveryCopy.scope.identity.title", "Your account"), body: t("recoveryCopy.scope.identity.body", "Who you are on OM and control of your devices.") },
    history: { title: t("recoveryCopy.scope.history.title", "Your messages"), body: t("recoveryCopy.scope.history.body", "Past messages from an encrypted backup.") },
    provider: { title: t("recoveryCopy.scope.provider.title", "Your delivery service"), body: t("recoveryCopy.scope.provider.body", "How OM reaches your delivery service and contacts.") },
  },
  delay: (ms) => t("recoveryCopy.delay", "To keep a thief out, getting your account back on a new device takes {ms} unless one of your devices approves it sooner. Any of your devices can stop it.", { ms: durationText(ms) }),
  recoveryKeySaved: t("recoveryCopy.recoveryKeySaved", "You have a safety code."),
  recoveryKeyNone: t("recoveryCopy.recoveryKeyNone", "You do not have a safety code."),
  recoveryKeyOnce: t("recoveryCopy.recoveryKeyOnce", "OM showed your safety code once, when you made it. For your safety it cannot be shown again."),
  incomingAlert: t("recoveryCopy.incomingAlert", "Someone is trying to get into your account on a new device. If it was not you, stop it."),
  earlierCodeAlert: t("recoveryCopy.earlierCodeAlert", "Someone tried to use an earlier safety code for your account."),
  alertsNeedAttention: t("recoveryCopy.alertsNeedAttention", "Recovery alerts need attention."),
  recordNeedsNewKey: t("recoveryCopy.recordNeedsNewKey", "Recovery needs a new safety code."),
  recordFinishing: t("recoveryCopy.recordFinishing", "OM is finishing your recovery setup. You do not need to do anything."),
  recordNeedsAttention: t("recoveryCopy.recordNeedsAttention", "Recovery is not up to date. OM could not confirm that your latest changes are saved."),
  recordTooLarge: t("recoveryCopy.recordTooLarge", "Recovery information is too large to save, so recovery is not up to date."),
  reconnectionLimited: t("recoveryCopy.reconnectionLimited", "Your contacts aren't saved. Make a new safety code to save them under a second code"),
  relationshipCode: t("recoveryCopy.relationshipCode", "After losing every device, your contacts come back only with your Relationship code"),
  recordRetry: { action: t("recoveryCopy.recordRetry.action", "Try again"), done: t("recoveryCopy.recordRetry.done", "OM is trying again") },
  review: t("recoveryCopy.review", "Review it"),
  requestsHeading: t("recoveryCopy.requestsHeading", "Recoveries"),
  direction: { incoming: t("recoveryCopy.direction.incoming", "On another device"), outgoing: t("recoveryCopy.direction.outgoing", "Started on this device") },
  requestState: { waiting: t("recoveryCopy.requestState.waiting", "Waiting"), completed: t("recoveryCopy.requestState.completed", "Finished"), vetoed: t("recoveryCopy.requestState.vetoed", "Stopped"), cancelled: t("recoveryCopy.requestState.cancelled", "Cancelled"), stale: t("recoveryCopy.requestState.stale", "No longer valid") },
  started: (ms) => t("recoveryCopy.started", "Started {ms}", { ms: timeFormat.format(ms) }),
  activatesAt: (ms) => t("recoveryCopy.activatesAt", "Can finish {ms} unless it is stopped", { ms: timeFormat.format(ms) }),
  activatesUnknown: t("recoveryCopy.activatesUnknown", "OM cannot say yet when this can finish."),
  stopIncoming: t("recoveryCopy.stopIncoming", "Stop this recovery"),
  cancelOutgoing: t("recoveryCopy.cancelOutgoing", "Cancel my recovery"),
  pendingHeading: t("recoveryCopy.pendingHeading", "Still in progress"),
  pendingKind: { StartRecovery: t("recoveryCopy.pendingKind.StartRecovery", "Starting a recovery"), VetoRecovery: t("recoveryCopy.pendingKind.VetoRecovery", "Stopping a recovery") },
  start: {
    action: t("recoveryCopy.start.action", "Start a recovery"),
    heading: t("recoveryCopy.start.heading", "Start a recovery"),
    body: t("recoveryCopy.start.body", "Choose what you want back. Each kind of recovery is separate."),
    scopeLegend: t("recoveryCopy.start.scopeLegend", "What do you want back?"),
    custodianLegend: t("recoveryCopy.start.custodianLegend", "Use"),
    consequences: {
      identity: [
        t("recoveryCopy.start.consequences.identity.0", "Your other devices will be told and any of them can stop it."),
        t("recoveryCopy.start.consequences.identity.1", "It finishes after the waiting time, or sooner if one of your devices approves it."),
        t("recoveryCopy.start.consequences.identity.2", "When it finishes, devices that were not part of it lose control of your account."),
      ],
      history: [t("recoveryCopy.start.consequences.history.0", "Brings back past messages only, not account control.")],
      provider: [t("recoveryCopy.start.consequences.provider.0", "Reconnects your delivery service only, not account control.")],
    },
    confirm: t("recoveryCopy.start.confirm", "Start recovery"),
    cancel: t("recoveryCopy.start.cancel", "Cancel"),
    done: t("recoveryCopy.start.done", "Recovery finished."),
  },
  veto: {
    heading: { incoming: t("recoveryCopy.veto.heading.incoming", "Stop this recovery?"), outgoing: t("recoveryCopy.veto.heading.outgoing", "Cancel your recovery?") },
    consequences: {
      incoming: [
        t("recoveryCopy.veto.consequences.incoming.0", "The recovery will not finish."),
        t("recoveryCopy.veto.consequences.incoming.1", "They may have your safety code or passkey. OM helps you replace it."),
      ],
      outgoing: [t("recoveryCopy.veto.consequences.outgoing.0", "The recovery stops. You can start a new one later.")],
    },
    confirm: { incoming: t("recoveryCopy.veto.confirm.incoming", "Stop it"), outgoing: t("recoveryCopy.veto.confirm.outgoing", "Cancel it") },
    cancel: t("recoveryCopy.veto.cancel", "Go back"),
    done: t("recoveryCopy.veto.done", "Stopped."),
  },
  outcome: outcomeCopy(t("recoveryCopy.outcome", "Not done.")),
  // A contact's recovery of their own account (ADR-0190 UI copy keys). Calm, never certain: OM waits, it does not know.
  contact: {
    region: (name) => t("recoveryCopy.contact.region", "{name} is recovering their account", { name }),
    days: (days) => (days <= 0 ? t("recoveryCopy.contact.days", "less than a day") : days === 1 ? t("recoveryCopy.contact.days.2", "about a day") : t("recoveryCopy.contact.days.3", "about {days} days", { days: String(days) })),
    waiting: {
      title: (name) => t("recoveryCopy.contact.waiting.title", "{name} is recovering their account on a new device", { name }),
      body: (days) => t("recoveryCopy.contact.waiting.body", "OM is waiting {days} to be sure it is really them. Messages you write will be delivered once the new device is confirmed.", { days }),
      check: (name) => t("recoveryCopy.contact.waiting.check", "Check with {name}", { name }),
      checkDetail: (name) => t("recoveryCopy.contact.waiting.checkDetail", "Call or meet {name} to be sure. Their other devices can stop this if it is not them.", { name }),
      decline: t("recoveryCopy.contact.waiting.decline", "This isn't them"),
      declineNote: (name) => t("recoveryCopy.contact.waiting.declineNote", "Your chat stays as it is and nothing new is opened. {name} can ask again.", { name }),
    },
    ready: {
      title: (name) => t("recoveryCopy.contact.ready.title", "The wait is over. Is this really {name}?", { name }),
      consent: (name) => t("recoveryCopy.contact.ready.consent", "Say yes only if you checked with {name} another way. OM will then use their new device for this chat, and their safety code will change.", { name }),
      confirm: t("recoveryCopy.contact.ready.confirm", "Yes, it's them"),
      decline: t("recoveryCopy.contact.ready.decline", "This isn't them"),
      checking: t("recoveryCopy.contact.ready.checking", "One more check is needed before this can finish."),
    },
    accepted: (name) => t("recoveryCopy.contact.accepted", "{name} recovered their account on a new device. Your chat and earlier messages are unchanged. Their safety code changed.", { name }),
    vetoed: (name) => t("recoveryCopy.contact.vetoed", "{name}'s own device stopped this. Nothing changed in your chat.", { name }),
    declined: (name) => t("recoveryCopy.contact.declined", "You turned this down. Your chat with {name} is unchanged. They can ask again.", { name }),
    outcome: outcomeCopy(t("recoveryCopy.contact.outcome", "Not done.")),
  },
};

export const deviceScannerCopy = {
  ...scannerCopy,
  heading: t("deviceScannerCopy.heading", "Scan the QR on your other device"),
  cameraFailed: t("deviceScannerCopy.cameraFailed", "The camera did not start. Type the link from your other device instead"),
} as const;

/** "Connect now" (ADR-0325): reading the code on the other person's screen. */
export const nearbyScannerCopy = {
  ...scannerCopy,
  heading: t("nearbyScannerCopy.heading", "Scan the code on their screen"),
  cameraFailed: t("nearbyScannerCopy.cameraFailed", "The camera did not start. Paste their code instead"),
} as const;

export const recoveryScannerCopy = {
  ...scannerCopy,
  heading: t("recoveryScannerCopy.heading", "Scan the QR on your other device"),
  cameraFailed: t("recoveryScannerCopy.cameraFailed", "The camera did not start. Type the link from your other device instead"),
} as const;

/** The landing page. Rendered twice from this one source: prerendered into index.html (for visitors and crawlers without JS) and in the app. */
export interface LandingLink { readonly label: string; readonly url: string }

export interface LandingCopy {
  readonly title: string;
  readonly description: string;
  readonly brand: string;
  readonly beta: string;
  readonly headline: string;
  readonly lead: string;
  /** The one big button's label and the line under the mark, as small arrays so they can vary later (no tracking: nothing is counted from them). The first entry is used. */
  readonly buttons: readonly string[];
  readonly taglines: readonly string[];
  /** The small link that opens the rest of the page. */
  readonly aboutLink: string;
  readonly startUsing: string;
  /** The sample chat: the three messages come in on the left, the reply goes out on the right. */
  readonly chat: { readonly incoming: readonly string[]; readonly reply: string; readonly label: string };
  readonly byline: { readonly label: string; readonly url: string };
  readonly why: { readonly heading: string; readonly intro: string; readonly points: readonly { readonly title: string; readonly body: string }[]; readonly closing: string };
  /** Titles mark their bold letters with asterisks, for example "*O*pen *M*essenger". */
  readonly names: { readonly heading: string; readonly intro: string; readonly items: readonly { readonly title: string; readonly body: string; readonly link?: LandingLink }[] };
  readonly security: { readonly heading: string; readonly intro: string; readonly points: readonly string[]; readonly links: readonly LandingLink[] };
  readonly follow: { readonly heading: string; readonly links: readonly (LandingLink & { readonly icon: string })[] };
  readonly install: {
    readonly heading: string;
    readonly intro: string;
    readonly ios: string;
    readonly android: string;
    readonly desktop: string;
    readonly installButton: string;
    readonly installed: string;
    readonly iosHint: string;
  };
  readonly selfHost: { readonly heading: string; readonly body: string; readonly link: string; readonly linkLabel: string };
  readonly footer: { readonly prefix: string; readonly seedlife: string; readonly seedlifeUrl: string; readonly suffix: string; readonly privacy: string };
}

/** Shown only on a copy of OM that someone else deployed (see src/official.ts); the official site never shows it. */
export interface CopyNoticeCopy { readonly text: string; readonly linkLabel: string; readonly url: string }

// The two fixed project links. Built from a scheme and a host so the "no hard-coded remote URL" lint, which protects
// provider endpoints, is not weakened for them; these are navigation links only, never fetched by the app.
/** The private report form named in the beta privacy notice (abuse and security reports). */
export const privateReportForm = https("github.com/lonunjie/om/security/advisories/new");

export const landingCopy: LandingCopy = {
  title: t("landingCopy.title", "OM: the chat app that\u2019s truly yours"),
  description: t("landingCopy.description", "OM is a fast, uncluttered, open-source messenger with strong end-to-end encryption, designed so that no single company, server, or app store is indispensable. Beta."),
  brand: t("landingCopy.brand", "OM"),
  beta: t("landingCopy.beta", "Beta"),
  headline: t("landingCopy.headline", "The messaging app you own"),
  lead: t("landingCopy.lead", "A fast, open-source messenger with strong end-to-end encryption. No single company, server or app store is indispensable. Simple enough for your grandma, with advanced controls if you want them."),
  buttons: [t("landingCopy.buttons.0", "Say hi")],
  // The first screen rotates these (operator, 2026-12-28); the first is also the heading's name. landing.css times six.
  taglines: [
    t("landingCopy.taglines.0", "Say hi to the people you love"),
    t("landingCopy.taglines.1", "Your account, your chats"),
    t("landingCopy.taglines.2", "No company earns from your chats"),
    t("landingCopy.taglines.3", "No ads, nothing to sell you"),
    t("landingCopy.taglines.4", "Groups, calls, photos and files"),
    t("landingCopy.taglines.5", "No phone number needed"),
  ],
  aboutLink: t("landingCopy.aboutLink", "What\u2019s OM?"),
  startUsing: t("landingCopy.startUsing", "Say hi"),
  chat: { label: t("landingCopy.chat.label", "What using OM should feel like"), incoming: [t("landingCopy.chat.incoming.0", "Install OM"), t("landingCopy.chat.incoming.1", "Pick a name"), t("landingCopy.chat.incoming.2", "Say hello")], reply: t("landingCopy.chat.reply", "That\u2019s it? \u{1F642}") },
  byline: { label: t("landingCopy.byline.label", "A SeedLife project"), url: https("lonunjie.org") },
  why: {
    heading: t("landingCopy.why.heading", "Another app?!"),
    intro: t("landingCopy.why.intro", "We like messaging, but it is confusing that there are so many apps. We are building the one messaging app to have the **best features combined.**"),
    points: [
      { title: t("landingCopy.why.points.0.title", "Closed doors"), body: t("landingCopy.why.points.0.body", "Most apps do not talk to each other. If your friends are on a different app, you either join it or lose touch.") },
      { title: t("landingCopy.why.points.1.title", "Free is not always free"), body: t("landingCopy.why.points.1.body", "Many apps cost nothing because your attention, and sometimes your data, pays the bills. When you are not the customer, you can end up being the product.") },
      { title: t("landingCopy.why.points.2.title", "Private only if you find the switch"), body: t("landingCopy.why.points.2.body", "Some popular apps (\u{1F44B} Telegram) leave end-to-end encryption off unless you turn it on yourself, and some chats can never use it. Until it is on, the company behind the app can read your messages.") },
      { title: t("landingCopy.why.points.3.title", "Private, but still watching"), body: t("landingCopy.why.points.3.body", "Some apps do encrypt your messages and still collect plenty around them: who you talk to, when, how often and from where. Others add extras, like AI summaries (Meta \u{1F440}), that send your messages to their servers to work.") },
      { title: t("landingCopy.why.points.4.title", "Good, but in one pair of hands"), body: t("landingCopy.why.points.4.body", "The best private messengers are wonderful (\u{1F44F} Signal), and we are grateful for them. Still, each depends on one organization and one set of servers, and most start with your phone number.") },
    ],
    closing: t("landingCopy.why.closing", "Most of the world\u2019s messengers are built to make money, and that shapes what they do with your conversations. None of them fully holds the ideals of a kind messenger that leaves your data with you. It\u2019s [[our]] data, we should [[own]] it. So **we are building the [[one]] we wished existed.**"),
  },
  names: {
    heading: t("landingCopy.names.heading", "What\u2019s in a name?"),
    intro: t("landingCopy.names.intro", "OM stands for many things, here are some of them."),
    items: [
      { title: t("landingCopy.names.items.0.title", "*O*pen-source *M*essenger"), body: t("landingCopy.names.items.0.body", "A gift to everyone."), link: { label: t("landingCopy.names.items.0.link.label", "Anyone can read it, check it, run it, and make it better."), url: https("github.com/lonunjie/om") } },
      { title: t("landingCopy.names.items.1.title", "*0*M"), body: t("landingCopy.names.items.1.body", "Zero total control. Nobody, including us, gets total control. Real systems need helpers, but no one should be able to switch you off or own the whole network.") },
      { title: t("landingCopy.names.items.2.title", "*O*pen *M*essenger"), body: t("landingCopy.names.items.2.body", "Not a walled garden. Other apps can talk to OM without asking permission.") },
      { title: t("landingCopy.names.items.3.title", "*O*wn *M*essenger"), body: t("landingCopy.names.items.3.body", "Make it yours: your identity, your look, your own setup. No central OM account needed.") },
      { title: t("landingCopy.names.items.4.title", "*O*ur *M*essenger"), body: t("landingCopy.names.items.4.body", "Made for people who gather: families, friends, teams and communities, each with their own spaces and rules.") },
      { title: t("landingCopy.names.items.5.title", "*O*h *M*essenger"), body: t("landingCopy.names.items.5.body", "Friendly, lively and human. Designed to be easy: if you can send a text, you can use OM. We always kept Grandma in mind.") },
      { title: t("landingCopy.names.items.6.title", "*O*ne *M*essenger"), body: t("landingCopy.names.items.6.body", "Our vision, if possible, is to have just one messaging app that connects everyone.") },
    ],
  },
  security: {
    heading: t("landingCopy.security.heading", "Security & privacy"),
    intro: t("landingCopy.security.intro", "OM is new, and we would rather be honest about it than impressive."),
    points: [
      t("landingCopy.security.points.0", "OM is in beta and no human cryptographer has audited it yet. Things go wrong in a beta. Back up for safety."),
      t("landingCopy.security.points.1", "Your messages travel through a small helper called the delivery service. It knows when you are online and how many messages you send. What you write stays scrambled, so it cannot read it."),
      t("landingCopy.security.points.2", "Releases are signed. The signing root needs two of three keys (two hardware wallets and one software key) plus a post-quantum key, all held by one custodian. Against coercion that is no stronger than one key."),
    ],
    links: [
      { label: t("landingCopy.security.links.0.label", "Found a problem or have an idea? Tell us on GitHub"), url: https("github.com/lonunjie/om/issues") },
      { label: t("landingCopy.security.links.1.label", "Read the full security policy"), url: https("github.com/lonunjie/om/blob/main/SECURITY.md") },
    ],
  },
  follow: {
    heading: t("landingCopy.follow.heading", "Follow along"),
    links: [
      { label: t("landingCopy.follow.links.0.label", "Bluesky"), icon: "bluesky", url: https("bsky.app/profile/lonunjie.org") },
      { label: t("landingCopy.follow.links.1.label", "X"), icon: "x", url: https("x.com/lonunjie") },
      { label: t("landingCopy.follow.links.2.label", "YouTube"), icon: "youtube", url: https("www.youtube.com/@lonunjie") },
      { label: t("landingCopy.follow.links.3.label", "GitHub"), icon: "github", url: https("github.com/lonunjie") },
      { label: t("landingCopy.follow.links.4.label", "Email us"), icon: "email", url: ["mailto", "hi%40lonunjie.org"].join(":") }, // no literal address in the HTML: Cloudflare Email Address Obfuscation would inject a script and break the signed manifest digest of index.html
    ],
  },
  install: {
    heading: t("landingCopy.install.heading", "Install OM as an app"),
    intro: t("landingCopy.install.intro", "OM works in your browser, and it feels nicer installed. It then opens in its own window like any other app."),
    ios: t("landingCopy.install.ios", "iPhone and iPad (Safari): tap the Share button, then Add to Home Screen."),
    android: t("landingCopy.install.android", "Android (Chrome): open the menu, then Install app."),
    desktop: t("landingCopy.install.desktop", "Desktop (Chrome, Edge): choose Install in the address bar or the browser menu."),
    installButton: t("landingCopy.install.installButton", "Install OM"),
    installed: t("landingCopy.install.installed", "OM is installed on this device."),
    iosHint: t("landingCopy.install.iosHint", "To install on this device, tap Share, then Add to Home Screen."),
  },
  selfHost: {
    heading: t("landingCopy.selfHost.heading", "Run your own copy"),
    body: t("landingCopy.selfHost.body", "You should not have to take anyone's word for it, including ours. Grab the code and host your very own copy of this app."),
    link: https("github.com/lonunjie/om"),
    linkLabel: t("landingCopy.selfHost.linkLabel", "OM on GitHub"),
  },
  footer: {
    prefix: t("landingCopy.footer.prefix", "OM is a "), seedlife: t("landingCopy.footer.seedlife", "SeedLife"), seedlifeUrl: https("lonunjie.org"), suffix: t("landingCopy.footer.suffix", " project."), privacy: t("landingCopy.footer.privacy", "Privacy policy"),
  },
};

export const copyNoticeCopy: CopyNoticeCopy = {
  text: t("copyNoticeCopy.text", "This is a self-hosted copy of OM. The official site is "),
  linkLabel: "omchat.app",
  url: https("omchat.app"),
};

export const homeCopy: HomeCopy = {
  heading: t("homeCopy.heading", "How your messages travel"),
  intro: t("homeCopy.intro", "Your Beacon holds locked messages until picked up. It can't read them."),
  currentHeading: t("homeCopy.currentHeading", "Your Beacon now"),
  none: t("homeCopy.none", "No Beacon is set up. Nothing leaves this device until you choose one."),
  address: (url) => t("homeCopy.address", "Address: {url}", { url }),
  showAddress: t("homeCopy.showAddress", "Show address"),
  hideAddress: t("homeCopy.hideAddress", "Hide address"),
  source: { chosen: t("homeCopy.source.chosen", "You picked this one"), default: t("homeCopy.source.default", "This one came with OM") },
  checkingCurrent: t("homeCopy.checkingCurrent", "Checking that it works"),
  selfReported: t("homeCopy.selfReported", "That is its own word. OM can't check who runs it."),
  changeHeading: t("homeCopy.changeHeading", "Use a different Beacon"),
  changeBody: t("homeCopy.changeBody", "Paste its address. OM checks it first, and nothing changes until you say so."),
  urlLabel: t("homeCopy.urlLabel", "Beacon address"),
  urlHint: t("homeCopy.urlHint", "Starts with https://"),
  check: t("homeCopy.check", "Check this Beacon"),
  checking: t("homeCopy.checking", "Checking this address."),
  changeWarning: t("homeCopy.changeWarning", "Both people need the same Beacon. Chats may pause until they switch."),
  useThis: t("homeCopy.useThis", "Use this Beacon"),
  useAnyway: t("homeCopy.useAnyway", "Use it anyway"),
  alreadyUsing: t("homeCopy.alreadyUsing", "This is the Beacon you are already using."),
  saveFailed: t("homeCopy.saveFailed", "This choice could not be saved, so nothing changed."),
  saved: t("homeCopy.saved", "Saved. OM will use this Beacon the next time it connects."),
  reconnect: t("homeCopy.reconnect", "Connect now (you will unlock OM again)"),
  useDefault: t("homeCopy.useDefault", "Go back to the Beacon that came with OM"),
  disconnect: t("homeCopy.disconnect", "Stop using this Beacon"),
  cleared: t("homeCopy.cleared", "Your choice was removed. OM will use the default the next time it connects."),
  invalid: HOME_INVALID,
  result: HOME_RESULT,
  lost: {
    heading: t("homeCopy.lost.heading", "Some messages cannot reach you here"),
    body: (n) => t("homeCopy.lost.body", "{n} already taken on this Beacon, so {value} won't get messages. Ask them to invite you again, or use another Beacon.", { n: plural(n, t("homeCopy.lost.body.2", "mailbox"), t("homeCopy.lost.body.3", "mailboxes")), value: n === 1 ? t("homeCopy.lost.body.4", "that chat") : t("homeCopy.lost.body.5", "those chats") }),
    item: (reference) => t("homeCopy.lost.item", "Reference {reference}", { reference }),
  },
  back: t("homeCopy.back", "Back to settings"),
  media: {
    heading: t("homeCopy.media.heading", "Calls past the free allowance"),
    intro: t("homeCopy.media.intro", "Big calls, and calls that can't connect directly, use your Beacon's free monthly allowance."),
    loading: t("homeCopy.media.loading", "Checking this month's calls."),
    readFailed: t("homeCopy.media.readFailed", "Couldn't check this month's calls right now."),
    retry: t("homeCopy.media.retry", "Try again"),
    used: (usedGb, budgetGb) => t("homeCopy.media.used", "{usedGb} GB of {budgetGb} GB used this month.", { usedGb, budgetGb }),
    resets: (resetsAt) => t("homeCopy.media.resets", "It starts again on {value}.", { value: new Date(resetsAt * 1000).toLocaleDateString(intlLocale(), { month: "long", day: "numeric", timeZone: "UTC" }) }),
    choiceLabel: t("homeCopy.media.choiceLabel", "When the allowance is used up"),
    end: t("homeCopy.media.end", "End large calls"),
    endHint: t("homeCopy.media.endHint", "Those calls stop until next month. Nothing is billed."),
    pay: t("homeCopy.media.pay", "Keep going, billed up to my limit"),
    payHint: (gbPerUsd) => t("homeCopy.media.payHint", "Calls carry on, billed to the account that runs your Beacon at $1 for every {gbPerUsd} GB, and end once your monthly limit is reached. If that account can't be billed, calls end as with the first choice.", { gbPerUsd: String(gbPerUsd) }),
    limitLabel: t("homeCopy.media.limitLabel", "Monthly limit in US dollars"),
    limitHint: (maxUsd) => t("homeCopy.media.limitHint", "A whole number of dollars, from 1 to {maxUsd}.", { maxUsd: maxUsd.toLocaleString(intlLocale()) }),
    limitInvalid: (maxUsd) => t("homeCopy.media.limitInvalid", "Enter a whole number of dollars from 1 to {maxUsd}.", { maxUsd: maxUsd.toLocaleString(intlLocale()) }),
    save: t("homeCopy.media.save", "Save"),
    saving: t("homeCopy.media.saving", "Saving"),
    saved: t("homeCopy.media.saved", "Saved. Your Beacon uses this choice from now on."),
    saveFailed: t("homeCopy.media.saveFailed", "That didn't save. Check your connection and try again."),
  },
  advanced: {
    // In the Beacon page's "More" fold (ADR-UIUX-0019); not "Advanced", which is now its own Settings page.
    toggle: t("homeCopy.advanced.toggle", "More than one Beacon"),
    listHeading: t("homeCopy.advanced.listHeading", "Your Beacons"),
    listIntro: t("homeCopy.advanced.listIntro", "If one stops, messages go through another by themselves."),
    role: { main: t("homeCopy.advanced.role.main", "Main"), backup: t("homeCopy.advanced.role.backup", "Backup"), leaving: t("homeCopy.advanced.role.leaving", "Moving away") },
    sameAccount: t("homeCopy.advanced.sameAccount", "In the same account as your main Beacon, so it is not a real backup"),
    add: {
      toggle: t("homeCopy.advanced.add.toggle", "Add a backup Beacon"),
      intro: t("homeCopy.advanced.add.intro", "A second Beacon of your own keeps chats working if the main one stops."),
      relay: { cloudflare: onboardingCopy.relay.cloudflare, setup: onboardingCopy.relay.setup },
      check: t("homeCopy.advanced.add.check", "Check and add"),
      cancel: t("homeCopy.advanced.add.cancel", "Cancel"),
      already: t("homeCopy.advanced.add.already", "You already have this Beacon in your list. Nothing was changed."),
      full: t("homeCopy.advanced.add.full", "You already have as many Beacons as OM can keep track of. Nothing was added."),
      sameAccount: t("homeCopy.advanced.add.sameAccount", "That Beacon is in the same account as your main one, so it would not be a backup. Nothing was added."),
      added: t("homeCopy.advanced.add.added", "Added. OM will use it as a backup the next time it connects."),
    },
    move: {
      heading: t("homeCopy.advanced.move.heading", "Move to a different Beacon"),
      body: t("homeCopy.advanced.move.body", "Add the new one as a backup, then move away from the old one. Nothing sent meanwhile is lost."),
      needBackup: t("homeCopy.advanced.move.needBackup", "You need a second Beacon to move to. Add a backup first."),
      action: t("homeCopy.advanced.move.action", "Move away from this one"),
      retry: t("homeCopy.advanced.move.retry", "Try moving again"),
      confirmHeading: t("homeCopy.advanced.move.confirmHeading", "Move away from this Beacon?"),
      confirmBody: t("homeCopy.advanced.move.confirmBody", "Chats switch to your other Beacon. No messages are lost."),
      confirmInvites: t("homeCopy.advanced.move.confirmInvites", "Unaccepted invites stop working. Share new ones."),
      yes: t("homeCopy.advanced.move.yes", "Move away"),
      no: t("homeCopy.advanced.move.no", "Keep using it"),
      working: t("homeCopy.advanced.move.working", "Moving your chats."),
      done: t("homeCopy.advanced.move.done", "OM is moving your chats to your other Beacon. Connect again to finish."),
      stuck: (n) => t("homeCopy.advanced.move.stuck", "{n} can't move yet: {value} no other Beacon to use, so {value2} on this one for now. Keep both running, give OM a few minutes to set up the other, then try moving again.", { n: plural(n, t("homeCopy.advanced.move.stuck.2", "chat"), t("homeCopy.advanced.move.stuck.3", "chats")), value: n === 1 ? t("homeCopy.advanced.move.stuck.4", "it has") : t("homeCopy.advanced.move.stuck.5", "they have"), value2: n === 1 ? t("homeCopy.advanced.move.stuck.6", "it stays") : t("homeCopy.advanced.move.stuck.7", "they stay") }),
      failed: t("homeCopy.advanced.move.failed", "That did not work, and nothing was changed. Try again."),
    },
  },
};

/** Settings > Backup file: save the chats to a file, and read them back. Plain words; what a backup does and does not hold is said up front. */
export const backupCopy = {
  heading: t("backupCopy.heading", "Backup file"),
  intro: t("backupCopy.intro", "Keep your chats in your own file, to read if you lose this device"),
  holds: {
    heading: t("backupCopy.holds.heading", "What is in a backup file"),
    yes: t("backupCopy.holds.yes", "Who you talked to and every message on this device"),
    no: t("backupCopy.holds.no", "Not your account, keys or safety code, so it can't send as you. It does hold the keys of channels you made here. To chat again, ask for a new invite."),
    care: t("backupCopy.holds.care", "Whoever has the file and password can read your chats and post in your channels. Nobody can recover the password."),
  },
  save: {
    heading: t("backupCopy.save.heading", "Save a backup file"),
    password: t("backupCopy.save.password", "Choose a password"),
    again: t("backupCopy.save.again", "Type it again"),
    warning: t("backupCopy.save.warning", "Forget this password and nobody can open the file"),
    slow: t("backupCopy.save.slow", "Takes a few seconds"),
    action: t("backupCopy.save.action", "Save backup file"),
    working: t("backupCopy.save.working", "Making your backup"),
    done: (name: string) => t("backupCopy.save.done", "Saved {name}. Keep a copy somewhere safe.", { name }),
    nothing: t("backupCopy.save.nothing", "No chats to back up yet"),
    notSaved: t("backupCopy.save.notSaved", "Not saved. Try again or choose another place."),
  },
  restore: {
    heading: t("backupCopy.restore.heading", "Restore from a backup file"),
    hint: t("backupCopy.restore.hint", "Adds saved copies: read-only, and OM can't check they're genuine"),
    file: t("backupCopy.restore.file", "Choose the backup file"),
    password: t("backupCopy.restore.password", "Password for this file"),
    action: t("backupCopy.restore.action", "Restore chats"),
    working: t("backupCopy.restore.working", "Opening the backup"),
    done: (chats: number, messages: number) => t("backupCopy.restore.done", "Restored {chats} with {messages}. They are in your chat list.", { chats: plural(chats, t("backupCopy.restore.done.2", "chat"), t("backupCopy.restore.done.3", "chats")), messages: plural(messages, t("backupCopy.restore.done.4", "message"), t("backupCopy.restore.done.5", "messages")) }),
    nothingNew: t("backupCopy.restore.nothingNew", "Nothing new in that backup"),
    already: (n: number) => t("backupCopy.restore.already", "{n} already on this device {value} left as {value2}.", { n: plural(n, t("backupCopy.restore.already.2", "chat"), t("backupCopy.restore.already.3", "chats")), value: n === 1 ? t("backupCopy.restore.already.4", "was") : t("backupCopy.restore.already.5", "were"), value2: n === 1 ? t("backupCopy.restore.already.6", "it is") : t("backupCopy.restore.already.7", "they are") }),
  },
  errors: {
    not_a_backup: t("backupCopy.errors.not_a_backup", "That isn't an OM backup file"),
    unsupported_version: t("backupCopy.errors.unsupported_version", "This backup comes from a newer version of OM. Update OM and try again."),
    unsupported_profile: t("backupCopy.errors.unsupported_profile", "This backup comes from a newer version of OM. Update OM and try again."),
    unsupported_parameters: t("backupCopy.errors.unsupported_parameters", "This version of OM can't open this file"),
    truncated: t("backupCopy.errors.truncated", "This file is incomplete. Get it again."),
    malformed: t("backupCopy.errors.malformed", "This file is damaged. Nothing was restored."),
    wrong_password: t("backupCopy.errors.wrong_password", "Wrong password. Try again."),
    tampered: t("backupCopy.errors.tampered", "This file was changed after saving. Nothing was restored."),
    invalid_content: t("backupCopy.errors.invalid_content", "Not a chat backup OM can read. Nothing was restored."),
    too_large: t("backupCopy.errors.too_large", "Your chats are too large for one backup file in this version of OM."),
    empty_password: t("backupCopy.errors.empty_password", "Type the backup password."),
    failed: t("backupCopy.errors.failed", "That did not work, and nothing was changed. Try again."),
    no_chats: t("backupCopy.errors.no_chats", "You have no chats to back up yet."),
  },
} as const;

/** Settings > Lock: what protects this device and how to change it, without technical words. */
/** Settings > Delete this identity (ADR-0294). */
export const deleteIdentityCopy = {
  /** Shown only to someone who has not finished setting up (ADR-0354): their chats live in this browser alone. */
  guestWarning: t("deleteIdentityCopy.guestWarning", "Your chats are only in this browser. Delete this profile or clear browser data and they\u2019re gone. Finish setting up first."),
  heading: t("deleteIdentityCopy.heading", "Delete this profile"),
  intro: t("deleteIdentityCopy.intro", "This closes the profile for good. It can't be undone, even with your recovery key."),
  facts: [
    t("deleteIdentityCopy.facts.0", "People you talked with are told, and keep their copies."),
    t("deleteIdentityCopy.facts.1", "Offline contacts find out later."),
    t("deleteIdentityCopy.facts.2", "Your invites and address stop working, and waiting messages are removed."),
    t("deleteIdentityCopy.facts.3", "Chats and keys leave this device. Save a backup first to keep your history."),
  ],
  /** Core can tell only people whose connection is finished. */
  unconnected: (n: number): string => t("deleteIdentityCopy.unconnected", "OM can't tell {value}: your connection with {value2} isn't finished.", { value: n === 1 ? t("deleteIdentityCopy.unconnected.2", "one person") : t("deleteIdentityCopy.unconnected.3", "{n} people", { n: String(n) }), value2: n === 1 ? t("deleteIdentityCopy.unconnected.4", "them") : t("deleteIdentityCopy.unconnected.5", "them") }),
  /** Added for this person's own Beacon and channels (ADR-0377 decision 3). */
  channels: (n: number): string => t("deleteIdentityCopy.channels", "{value} deleted from your Beacon with every post. People who follow {value2} keep what their device already holds, and copies made elsewhere stay.", { value: n === 1 ? t("deleteIdentityCopy.channels.2", "Your channel is") : t("deleteIdentityCopy.channels.3", "Your {n} channels are", { n: String(n) }), value2: n === 1 ? t("deleteIdentityCopy.channels.4", "it") : t("deleteIdentityCopy.channels.5", "them") }),
  devices: t("deleteIdentityCopy.devices", "Your other devices lose this profile and your Beacon. Delete channels made there first."),
  beaconMine: t("deleteIdentityCopy.beaconMine", "Your Beacon stays in your Cloudflare account. OM asks you about it afterwards."),
  beaconGuests: (n: number): string => t("deleteIdentityCopy.beaconGuests", "{value} your Beacon as {value2}. Nothing changes for them unless you remove the Beacon afterwards.", { value: n === 1 ? t("deleteIdentityCopy.beaconGuests.2", "One person uses") : t("deleteIdentityCopy.beaconGuests.3", "{n} people use", { n: String(n) }), value2: n === 1 ? t("deleteIdentityCopy.beaconGuests.4", "a guest") : t("deleteIdentityCopy.beaconGuests.5", "guests") }),
  beaconShared: t("deleteIdentityCopy.beaconShared", "Another device set up your Beacon, so it stays"),
  beaconInUse: t("deleteIdentityCopy.beaconInUse", "Your other profiles on this device go on using your Beacon."),
  understand: t("deleteIdentityCopy.understand", "I understand this can't be undone"),
  action: t("deleteIdentityCopy.action", "Delete this profile"),
  failed: t("deleteIdentityCopy.failed", "Not deleted. Nothing changed."),
  notHere: t("deleteIdentityCopy.notHere", "Can't delete yet: all your main devices must agree, which OM can't collect yet."),
  wiping: t("deleteIdentityCopy.wiping", "The profile is closed"),
  loading: t("deleteIdentityCopy.loading", "Loading"),
  loadFailed: t("deleteIdentityCopy.loadFailed", "Couldn't load. Try again."),
} as const;

/** "Use my existing OM instead", for an invited person who made a new OM and has another (ADR-0377 decision 4): the same closing, then linking. */
export const useExistingCopy = {
  ask: t("useExistingCopy.ask", "Already use OM on another device?"),
  open: t("useExistingCopy.open", "Use my existing OM instead"),
  heading: t("useExistingCopy.heading", "Use your existing OM here"),
  intro: t("useExistingCopy.intro", "Closes the new OM you just made and connects this device to your existing one. Can't be undone."),
  facts: [
    t("useExistingCopy.facts.0", "Chats from the new OM don't move and are removed here."),
    t("useExistingCopy.facts.1", "People in them are told. Invite them again from your existing OM."),
    t("useExistingCopy.facts.2", "Have your other device ready: it shows the code."),
  ],
  understand: t("useExistingCopy.understand", "I understand that these chats don't move"),
  action: t("useExistingCopy.action", "Close the new OM and continue"),
  back: t("useExistingCopy.back", "Keep the new one"),
  /** Leaves the page that takes the other device's link, when an invitation is waiting. */
  toInvite: t("useExistingCopy.toInvite", "Back to the invitation"),
  failed: t("useExistingCopy.failed", "Not closed. Nothing changed."),
} as const;

/** From the moment the profile is closed until this device forgets it (ADR-0377 decision 3). */
export const closingCopy = {
  heading: t("closingCopy.heading", "Closing your profile"),
  steps: {
    telling: t("closingCopy.steps.telling", "Telling the people you talked with"),
    channels: t("closingCopy.steps.channels", "Deleting your channels"),
    devices: t("closingCopy.steps.devices", "Ending your other devices' access to your Beacon"),
    mailboxes: t("closingCopy.steps.mailboxes", "Taking down your mailboxes"),
    wiping: t("closingCopy.steps.wiping", "Removing it from this device"),
  },
  untold: {
    heading: t("closingCopy.untold.heading", "Some people have not been told yet"),
    body: t("closingCopy.untold.body", "Closed, but not everyone was told. If you don't wait, they find out when messages fail."),
    wait: t("closingCopy.untold.wait", "Keep trying"),
    go: t("closingCopy.untold.go", "Don't wait"),
  },
  stuck: {
    heading: t("closingCopy.stuck.heading", "Some things are still there"),
    body: t("closingCopy.stuck.body", "Try again. If you remove the profile now, OM can't delete these for you."),
    again: t("closingCopy.stuck.again", "Try again"),
    go: t("closingCopy.stuck.go", "Remove it from this device anyway"),
  },
  left: {
    channels: (n: number): string => t("closingCopy.left.channels", "{value} still on your Beacon, and anyone with the link can read {value2}.", { value: n === 1 ? t("closingCopy.left.channels.2", "One of your channels is") : t("closingCopy.left.channels.3", "{n} of your channels are", { n: String(n) }), value2: n === 1 ? t("closingCopy.left.channels.4", "it") : t("closingCopy.left.channels.5", "them") }),
    channelsUnknown: t("closingCopy.left.channelsUnknown", "OM could not check your channels. Any you made may still be on your Beacon."),
    devices: (n: number): string => t("closingCopy.left.devices", "{value} can still use your Beacon.", { value: n === 1 ? t("closingCopy.left.devices.2", "One of your other devices") : t("closingCopy.left.devices.3", "{n} of your other devices", { n: String(n) }) }),
    devicesUnknown: t("closingCopy.left.devicesUnknown", "OM could not check which other devices can still use your Beacon."),
    devicesUnsure: (n: number): string => t("closingCopy.left.devicesUnsure", "{value} can still use your Beacon. OM left {value2} alone, because it can't tell which of your profiles {value3} to.", { value: n === 1 ? t("closingCopy.left.devicesUnsure.2", "One device") : t("closingCopy.left.devicesUnsure.3", "{n} devices", { n: String(n) }), value2: n === 1 ? t("closingCopy.left.devicesUnsure.4", "it") : t("closingCopy.left.devicesUnsure.5", "them"), value3: n === 1 ? t("closingCopy.left.devicesUnsure.6", "it belongs") : t("closingCopy.left.devicesUnsure.7", "they belong") }),
    mailboxes: (n: number): string => t("closingCopy.left.mailboxes", "{value} could not be taken down. {value2} out without your keys, and nobody can read what is in {value3}.", { value: n === 1 ? t("closingCopy.left.mailboxes.2", "One mailbox") : t("closingCopy.left.mailboxes.3", "{n} mailboxes", { n: String(n) }), value2: n === 1 ? t("closingCopy.left.mailboxes.4", "It runs") : t("closingCopy.left.mailboxes.5", "They run"), value3: n === 1 ? t("closingCopy.left.mailboxes.6", "it") : t("closingCopy.left.mailboxes.7", "them") }),
  },
  wipeFailed: t("closingCopy.wipeFailed", "Closed, but some copies remain here. Reload to finish."),
} as const;

/** The page after the profile is gone: what is left, and "Remove my Beacon too" (ADR-0377 decision 3). Names Cloudflare, because the person acts there. */
export const leftBehindCopy = {
  heading: t("leftBehindCopy.heading", "Your profile is deleted"),
  removedHeading: t("leftBehindCopy.removedHeading", "Your Beacon is removed"),
  still: t("leftBehindCopy.still", "Your Beacon is still in your Cloudflare account, with what is stored on it."),
  checking: t("leftBehindCopy.checking", "Checking who else uses it"),
  nobody: t("leftBehindCopy.nobody", "No guest uses it now."),
  guests: (n: number): string => t("leftBehindCopy.guests", "{value} it as {value2}. If you remove it, they lose their mailbox and the messages waiting there.", { value: n === 1 ? t("leftBehindCopy.guests.2", "One person uses") : t("leftBehindCopy.guests.3", "{n} people use", { n: String(n) }), value2: n === 1 ? t("leftBehindCopy.guests.4", "a guest") : t("leftBehindCopy.guests.5", "guests") }),
  guestsUnknown: t("leftBehindCopy.guestsUnknown", "Couldn't check for guests. Any would lose their mailbox and waiting messages."),
  remove: t("leftBehindCopy.remove", "Remove my Beacon too"),
  keep: t("leftBehindCopy.keep", "Keep my Beacon"),
  confirm: {
    heading: t("leftBehindCopy.confirm.heading", "Remove your Beacon for good"),
    body: t("leftBehindCopy.confirm.body", "Deletes waiting messages, channel pages and your recovery record. Can't be undone."),
    info: t("leftBehindCopy.confirm.info", "What happens at Cloudflare"),
    more: [
      t("leftBehindCopy.confirm.more.0", "You sign in to Cloudflare first. While OM removes the Beacon, Cloudflare lets it manage every Worker (small online program) in your account, not only OM's. OM deletes only your Beacon and hands the permission back."),
      t("leftBehindCopy.confirm.more.1", "The steps pass through OM's website for that minute. It keeps nothing."),
    ],
    calls: t("leftBehindCopy.confirm.calls", "The permission also covers everything Cloudflare calls Realtime in your account. OM deletes only what it made there for your Beacon's calls."),
    devices: t("leftBehindCopy.confirm.devices", "Devices not opened since may not know the profile is closed."),
    yes: t("leftBehindCopy.confirm.yes", "Sign in and remove it"),
    no: t("leftBehindCopy.confirm.no", "Back"),
  },
  opening: t("leftBehindCopy.opening", "Taking you to the sign-in page"),
  removing: t("leftBehindCopy.removing", "Removing your Beacon, then checking that it is gone"),
  failed: {
    declined: t("leftBehindCopy.failed.declined", "You didn't allow it, so your Beacon is still there."),
    refused: t("leftBehindCopy.failed.refused", "The sign-in turned OM down. That's on us. Your Beacon is still there."),
    expired: t("leftBehindCopy.failed.expired", "Sign-in didn't finish; your Beacon is still there."),
    sign_in: t("leftBehindCopy.failed.sign_in", "Sign-in didn't finish; your Beacon is still there. Try soon."),
    blocked: t("leftBehindCopy.failed.blocked", "Couldn't reach Cloudflare from this browser. Your Beacon is still there."),
    wrong_account: t("leftBehindCopy.failed.wrong_account", "Wrong Cloudflare account. Nothing changed."),
    unknown: t("leftBehindCopy.failed.unknown", "Can't tell if it's gone. Try again; OM checks first."),
    still_there: t("leftBehindCopy.failed.still_there", "Cloudflare didn't remove your Beacon"),
    cannot_update: t("leftBehindCopy.failed.cannot_update", "OM didn't set this Beacon up, so it can't remove it"),
    start: t("leftBehindCopy.failed.start", "Couldn't open sign-in. Your Beacon is still there."),
    deploy: t("leftBehindCopy.failed.deploy", "Cloudflare did not answer as expected, so your Beacon is still there. Try again in a minute."),
    // Never sent by a removal; worded because the reasons are one list.
    release: t("leftBehindCopy.failed.release", "Your Beacon is still there."),
    no_account: t("leftBehindCopy.failed.no_account", "Your Beacon is still there."),
    no_free_name: t("leftBehindCopy.failed.no_free_name", "Your Beacon is still there."),
    not_confirmed: t("leftBehindCopy.failed.not_confirmed", "Your Beacon is still there."),
    same_account: t("leftBehindCopy.failed.same_account", "Your Beacon is still there."),
    calls_refused: t("leftBehindCopy.failed.calls_refused", "Your Beacon is still there."),
    storage_refused: t("leftBehindCopy.failed.storage_refused", "Your Beacon is still there."),
    maybe_changed: t("leftBehindCopy.failed.maybe_changed", "OM can't tell whether your Beacon is gone. Try again: OM looks first."),
    deleted_not_made: t("leftBehindCopy.failed.deleted_not_made", "OM can't tell whether your Beacon is gone. Try again: OM looks first."),
    save: t("leftBehindCopy.failed.save", "Your Beacon is still there."),
  },
  details: t("leftBehindCopy.details", "Details"),
  again: t("leftBehindCopy.again", "Try again"),
  stop: t("leftBehindCopy.stop", "Stop here"),
  leftHeading: t("leftBehindCopy.leftHeading", "What is left"),
  nothing: t("leftBehindCopy.nothing", "Nothing of it is left on your Beacon or on this device."),
  left: {
    beacon: (address: string): string => t("leftBehindCopy.left.beacon", "Your Beacon, in your Cloudflare account: {address}", { address }),
    beaconInUse: (address: string): string => t("leftBehindCopy.left.beaconInUse", "Your Beacon, which your other profiles here use: {address}", { address }),
    shared: (address: string): string => t("leftBehindCopy.left.shared", "The Beacon another device of yours set up: {address}. OM can't tell from here who uses it.", { address }),
    backup: (address: string): string => t("leftBehindCopy.left.backup", "Your backup Beacon: {address}", { address }),
    copyHere: t("leftBehindCopy.left.copyHere", "Some copies remain here. Clear this site's data to finish."),
    untold: t("leftBehindCopy.left.untold", "Some people weren't told; they find out when messages fail."),
    friend: t("leftBehindCopy.left.friend", "Your place on your friend's Beacon ends within 30 days"),
  },
  byHand: t("leftBehindCopy.byHand", "You can remove a Beacon yourself in Cloudflare"),
  byHandInfo: t("leftBehindCopy.byHandInfo", "How to remove a Beacon in Cloudflare"),
  byHandSteps: (name: string | undefined): readonly string[] => [
    t("leftBehindCopy.byHandSteps.0", "Sign in at dash.cloudflare.com with the account the Beacon is in, and open Workers & Pages."),
    t("leftBehindCopy.byHandSteps.1", "Choose {value}, open Settings, and press Delete at the end of the page.", { value: name ?? t("leftBehindCopy.byHandSteps.1.2", "the one the address starts with") }),
    t("leftBehindCopy.byHandSteps.2", "Its users lose their mailbox and stored data for good."),
  ],
  done: t("leftBehindCopy.done", "Done"),
  back: t("leftBehindCopy.back", "Back"),
} as const;

export const helpCopy = {
  heading: t("helpCopy.heading", "Get help"),
  infoLabel: t("helpCopy.infoLabel", "More about reports"),
  intro: t("helpCopy.intro", "OM is in beta, so tell us what breaks and what you wish it did"),
  public: t("helpCopy.public", "Reports on GitHub are public. Use the private form for security problems."),
  privacy: t("helpCopy.privacy", "Never paste messages, your safety code or password. OM fills in version and browser; edit before sending."),
  actions: {
    problem: { title: t("helpCopy.actions.problem.title", "Report a problem"), hint: t("helpCopy.actions.problem.hint", "Something broke or looks wrong"), url: https("github.com/lonunjie/om/issues/new?template=bug.yml") },
    idea: { title: t("helpCopy.actions.idea.title", "Suggest an idea"), hint: t("helpCopy.actions.idea.hint", "Something you wish OM did"), url: https("github.com/lonunjie/om/discussions/new?category=ideas") },
    browse: { title: t("helpCopy.actions.browse.title", "See what others reported"), hint: t("helpCopy.actions.browse.hint", "Check whether someone already said it"), url: https("github.com/lonunjie/om/issues") },
    security: { title: t("helpCopy.actions.security.title", "Report a security problem"), hint: t("helpCopy.actions.security.hint", "Tell us privately, not in public"), url: privateReportForm },
  },
  newTab: t("helpCopy.newTab", "(opens GitHub in a new tab)"),
  log: {
    title: t("helpCopy.log.title", "Add a diagnostic log"),
    hint: t("helpCopy.log.hint", "What OM did lately, to paste into your report"),
    intro: t("helpCopy.log.intro", "No names, messages, addresses or keys. It stays here unless you copy it."),
    header: (version: string, build: string, platform: string, installed: boolean | undefined): string =>
      t("helpCopy.log.header", "OM web {version}, build {build}, {platform}{value}", { version, build, platform, value: installed === true ? t("helpCopy.log.header.2", ", installed app") : installed === false ? t("helpCopy.log.header.3", ", browser tab") : "" }),
    empty: t("helpCopy.log.empty", "Nothing recorded yet"),
    copy: t("helpCopy.log.copy", "Copy log"),
    clear: t("helpCopy.log.clear", "Clear log"),
    copied: t("helpCopy.log.copied", "Copied. Paste it into your report"),
    copyFailed: t("helpCopy.log.copyFailed", "Couldn't copy. Select the text"),
    cleared: t("helpCopy.log.cleared", "The log is empty now"),
  },
};

// Settings > Help and about > What OM is made of (ROADMAP, operator 2026-12-21). Plain words, no security claims; the beta line stays.
export const madeOfCopy = {
  title: t("madeOfCopy.title", "What OM is made of"),
  hint: t("madeOfCopy.hint", "The app, your Beacon and your keys, in plain words"),
  intro: t("madeOfCopy.intro", "Three pieces, with no company in the middle"),
  parts: [
    {
      heading: t("madeOfCopy.parts.0.heading", "The app"),
      body: [
        t("madeOfCopy.parts.0.body.0", "What you're using, in a browser or from its own icon."),
        t("madeOfCopy.parts.0.body.1", "Messages are locked before they leave; only the chat can open them."),
        t("madeOfCopy.parts.0.body.2", "Its code is open to anyone."),
      ],
    },
    {
      heading: t("madeOfCopy.parts.1.heading", "Your Beacon"),
      body: [
        t("madeOfCopy.parts.1.body.0", "A small online service that holds locked messages until collected."),
        t("madeOfCopy.parts.1.body.1", "It can't read them. It runs on your free account; until then, your inviter's."),
        t("madeOfCopy.parts.1.body.2", "Your Beacon page shows what it can and cannot see."),
      ],
    },
    {
      heading: t("madeOfCopy.parts.2.heading", "Your keys"),
      body: [
        t("madeOfCopy.parts.2.body.0", "Keys lock your messages. Made on your device; OM's makers never get them."),
        t("madeOfCopy.parts.2.body.1", "Lose every device and your passkey or recovery key gets your account back; a backup file, your chats."),
      ],
    },
  ],
  beta: t("madeOfCopy.beta", "OM is in beta. It has not been independently audited, and we make no security claims."),
} as const;

// Settings > Help and about > Support OM (operator brief, 2026-12-21; docs/handoff/2026-12-21-support-om-section.md). Spreading the
// word first, money last and folded. Nothing is posted or sent without the person's own press. Same copy rules as the app: no
// security claims until audited, "no company in the middle" is the value line, people move for their people.
export const supportCopy = {
  heading: t("supportCopy.heading", "Support OM"),
  infoLabel: t("supportCopy.infoLabel", "More about supporting OM"),
  line: t("supportCopy.line", "The best help is telling the people you talk to"),
  more: [t("supportCopy.more.0", "OM grows when people bring their people. Money matters less."), t("supportCopy.more.1", "Nothing sends until you press, and you can edit every word.")],
  invite: { title: t("supportCopy.invite.title", "Invite someone"), hint: t("supportCopy.invite.hint", "Send your own invite link to someone you want to talk to") },
  post: {
    title: t("supportCopy.post.title", "Tell more people about OM"),
    hint: t("supportCopy.post.hint", "A message for your feed or a group, with a link to OM's site"),
    label: t("supportCopy.post.label", "Your message"),
    noGuestPass: t("supportCopy.post.noGuestPass", "Links to OM's site, not your invite"),
    shuffle: t("supportCopy.post.shuffle", "Another wording"),
    share: t("supportCopy.post.share", "Share"),
    copy: t("supportCopy.post.copy", "Copy"),
    copied: t("supportCopy.post.copied", "Copied"),
    copyFailed: t("supportCopy.post.copyFailed", "Couldn't copy. Select the text"),
    shareFailed: t("supportCopy.post.shareFailed", "Couldn't share. Copy it instead"),
    places: t("supportCopy.post.places", "Post it on"),
    morePlaces: t("supportCopy.post.morePlaces", "More places"),
    linkOnly: (place: string) => t("supportCopy.post.linkOnly", "{place} takes only the link. Copy the message first if you want it too", { place }),
    pasteIn: (place: string) => t("supportCopy.post.pasteIn", "Copied. Open {place} and paste it there", { place }),
    newTab: t("supportCopy.post.newTab", "(opens in a new tab)"),
    empty: t("supportCopy.post.empty", "Write something first"),
  },
  otherWays: {
    title: t("supportCopy.otherWays.title", "Other ways to help"),
    hint: t("supportCopy.otherWays.hint", "Testing, reviews, code, design and more"),
    items: [
      t("supportCopy.otherWays.items.0", "Report problems and ideas from Get help above"),
      t("supportCopy.otherWays.items.1", "Try OM on your own phones and computers, and tell us what breaks"),
      t("supportCopy.otherWays.items.2", "Help a friend or someone in your family set up"),
      t("supportCopy.otherWays.items.3", "Run a Beacon for your family"),
      t("supportCopy.otherWays.items.4", "Write or record an honest review"),
      t("supportCopy.otherWays.items.5", "Star or share the project on GitHub"),
      t("supportCopy.otherWays.items.6", "Help with code, design, words or accessibility"),
    ],
    project: t("supportCopy.otherWays.project", "Open the project on GitHub"),
  },
  money: {
    title: t("supportCopy.money.title", "Support development"),
    hint: t("supportCopy.money.hint", "If you want to give money, this is where"),
  },
} as const;

export const lockCopy = {
  heading: t("lockCopy.heading", "Lock"),
  loading: t("lockCopy.loading", "Checking"),
  failed: t("lockCopy.failed", "Couldn't check the lock"),
  warning: t("lockCopy.warning", "Anyone who can use this browser can read your chats."),
  modes: {
    none: { title: t("lockCopy.modes.none.title", "Not locked on this device"), body: t("lockCopy.modes.none.body", "OM opens without asking") },
    device: { title: t("lockCopy.modes.device.title", "Locked by this device"), body: t("lockCopy.modes.device.body", "Asks for your fingerprint, face or code") },
    "device-shared": { title: t("lockCopy.modes.device-shared.title", "Locked by your passkey"), body: t("lockCopy.modes.device-shared.body", "Asks for your passkey. Your passkey syncs, so whoever signs in to that account could open your chats.") },
    password: { title: t("lockCopy.modes.password.title", "Locked by your password"), body: t("lockCopy.modes.password.body", "Asks for your password") },
  },
  changeHeading: t("lockCopy.changeHeading", "Change how OM opens"),
  actions: {
    addPassword: { title: t("lockCopy.actions.addPassword.title", "Add a password"), hint: t("lockCopy.actions.addPassword.hint", "OM asks for it each time it opens") },
    changePassword: { title: t("lockCopy.actions.changePassword.title", "Change password"), hint: t("lockCopy.actions.changePassword.hint", "Pick a new one; you need the current one") },
    removePassword: { title: t("lockCopy.actions.removePassword.title", "Remove password"), hint: t("lockCopy.actions.removePassword.hint", "Keep the device prompt, drop the password") },
    devicePrompt: { title: t("lockCopy.actions.devicePrompt.title", "Use this device's fingerprint, face or code"), hint: t("lockCopy.actions.devicePrompt.hint", "Uses a passkey kept by this device") },
    stop: { title: t("lockCopy.actions.stop.title", "Stop locking on this device"), hint: t("lockCopy.actions.stop.hint", "Opens without asking") },
  },
  password: {
    current: t("lockCopy.password.current", "Current password"),
    next: t("lockCopy.password.next", "New password"),
    again: t("lockCopy.password.again", "Type it again"),
    save: t("lockCopy.password.save", "Save password"),
    remove: t("lockCopy.password.remove", "Remove password"),
    cancel: t("lockCopy.password.cancel", "Cancel"),
    working: t("lockCopy.password.working", "Saving. This takes a few seconds."),
  },
  device: {
    body: t("lockCopy.device.body", "Your browser asks twice: to make the passkey, then check it"),
    start: t("lockCopy.device.start", "Continue"),
    waiting: t("lockCopy.device.waiting", "Confirm on this device."),
    cancel: t("lockCopy.device.cancel", "Cancel"),
    unavailable: t("lockCopy.device.unavailable", "This browser could not use a device prompt, so nothing changed."),
    cannotLock: t("lockCopy.device.cannotLock", "The passkey you chose can’t lock OM, so nothing changed. Password managers such as Bitwarden can’t do it yet. Choose this device or a security key, or set a lock password and save that in your password manager."),
    closed: t("lockCopy.device.closed", "The prompt was closed or didn’t finish, so nothing changed. You can try again."),
  },
  stop: {
    heading: t("lockCopy.stop.heading", "Stop locking on this device?"),
    warning: t("lockCopy.stop.warning", "Anyone using this browser or its data can read your chats. Only on your own device."),
    confirm: t("lockCopy.stop.confirm", "Stop locking"),
    cancel: t("lockCopy.stop.cancel", "Keep locking"),
  },
  done: t("lockCopy.done", "Saved"),
  idle: {
    heading: t("lockCopy.idle.heading", "Lock when away"),
    hint: t("lockCopy.idle.hint", "Asks again after you're away"),
    never: t("lockCopy.idle.never", "Only when I close OM"),
    after: (minutes: number) => (minutes === 60 ? t("lockCopy.idle.after", "After 1 hour") : minutes === 1 ? t("lockCopy.idle.after.2", "After 1 minute") : t("lockCopy.idle.after.3", "After {minutes} minutes", { minutes: String(minutes) })),
    needsLock: t("lockCopy.idle.needsLock", "Add a password or device prompt first"),
    now: t("lockCopy.idle.now", "Lock now"),
  },
} as const;

/** Settings > Display: how OM looks on this device. */
export const displayCopy = {
  heading: t("displayCopy.heading", "Appearance"),
  hint: t("displayCopy.hint", "This browser only"),
  language: { heading: t("displayCopy.language.heading", "Language"), auto: t("displayCopy.language.auto", "Match this device"), hint: t("displayCopy.language.hint", "OM starts again to change it") },
  appearance: { heading: t("displayCopy.appearance.heading", "Light or dark"), auto: t("displayCopy.appearance.auto", "Match this device"), light: t("displayCopy.appearance.light", "Light"), dark: t("displayCopy.appearance.dark", "Dark") },
  textSize: { heading: t("displayCopy.textSize.heading", "Text size"), hint: t("displayCopy.textSize.hint", "Also widens spacing"), default: t("displayCopy.textSize.default", "Standard"), large: t("displayCopy.textSize.large", "Large"), larger: t("displayCopy.textSize.larger", "Larger"), largest: t("displayCopy.textSize.largest", "Largest") },
  density: { heading: t("displayCopy.density.heading", "Spacing"), hint: t("displayCopy.density.hint", "Compact fits more"), comfortable: t("displayCopy.density.comfortable", "Comfortable"), compact: t("displayCopy.density.compact", "Compact") },
  motion: { heading: t("displayCopy.motion.heading", "Motion"), system: t("displayCopy.motion.system", "Match this device"), reduced: t("displayCopy.motion.reduced", "Less motion") },
  feel: { heading: t("displayCopy.feel.heading", "Feel"), hint: t("displayCopy.feel.hint", "Focus is quieter, Playful is bouncier"), focus: t("displayCopy.feel.focus", "Focus"), balanced: t("displayCopy.feel.balanced", "Balanced"), playful: t("displayCopy.feel.playful", "Playful") },
  wallpaper: { heading: t("displayCopy.wallpaper.heading", "Chat wallpaper"), none: t("displayCopy.wallpaper.none", "None"), blue: t("displayCopy.wallpaper.blue", "Plain blue"), grey: t("displayCopy.wallpaper.grey", "Plain grey"), dots: t("displayCopy.wallpaper.dots", "Dots"), stripes: t("displayCopy.wallpaper.stripes", "Stripes") },
  tabs: { heading: t("displayCopy.tabs.heading", "Tabs"), hint: t("displayCopy.tabs.hint", "Chats is always first"), calls: t("displayCopy.tabs.calls", "Calls"), people: t("displayCopy.tabs.people", "People"), files: t("displayCopy.tabs.files", "Files"), earlier: (tab: string) => t("displayCopy.tabs.earlier", "Move {tab} earlier", { tab }), later: (tab: string) => t("displayCopy.tabs.later", "Move {tab} later", { tab }) },
} as const;

/** A Room's call line (ADR-0300). */
export const groupCallCopy: GroupCallCopy = {
  region: t("groupCallCopy.region", "Group call"),
  start: t("groupCallCopy.start", "Start a call"),
  startVideo: t("groupCallCopy.startVideo", "Start a video call"),
  join: t("groupCallCopy.join", "Join the call"),
  joinVideo: t("groupCallCopy.joinVideo", "Join with video"),
  inCall: (n: number) => n === 1 ? t("groupCallCopy.inCall", "1 person is in a call here") : t("groupCallCopy.inCall.2", "{n} people are in a call here", { n: String(n) }),
  joinedTitle: (n: number) => t("groupCallCopy.joinedTitle", "In the call, {n} people", { n: String(n) }),
  alone: t("groupCallCopy.alone", "You’re first in! Waiting for the others"),
  leave: t("groupCallCopy.leave", "Leave call"),
  mute: t("groupCallCopy.mute", "Mute microphone"),
  unmute: t("groupCallCopy.unmute", "Unmute microphone"),
  cameraOn: t("groupCallCopy.cameraOn", "Turn camera on"),
  cameraOff: t("groupCallCopy.cameraOff", "Turn camera off"),
  someone: t("groupCallCopy.someone", "Someone"),
  you: t("groupCallCopy.you", "You"),
  otherDevice: t("groupCallCopy.otherDevice", "Other device"),
  yourOtherDeviceVideo: t("groupCallCopy.yourOtherDeviceVideo", "Video from your other device"),
  youElsewhere: (n: number) => n === 0 ? t("groupCallCopy.youElsewhere", "You’re in this call on your other device")
    : t("groupCallCopy.youElsewhere.2", "You’re in this call on your other device, with {value}", { value: n === 1 ? t("groupCallCopy.youElsewhere.3", "1 other person") : t("groupCallCopy.youElsewhere.4", "{n} other people", { n: String(n) }) }),
  aloneOnTwoDevices: t("groupCallCopy.aloneOnTwoDevices", "You’re in on two devices. Waiting for the others"),
  mutedForOtherDevice: t("groupCallCopy.mutedForOtherDevice", "Muted: your other device is already in this call. Unmute to talk here."),
  preparing: t("groupCallCopy.preparing", "Getting your call ready…"),
  tooMany: t("groupCallCopy.tooMany", "Too big to connect everyone directly"),
  peer: {
    connecting: t("groupCallCopy.peer.connecting", "Connecting…"),
    active: t("groupCallCopy.peer.active", "Connected"),
    interrupted: t("groupCallCopy.peer.interrupted", "Reconnecting…"),
    failed: t("groupCallCopy.peer.failed", "Couldn’t connect"),
    unreachable: t("groupCallCopy.peer.unreachable", "Can’t be reached privately"),
  },
  errors: {
    unsupported: t("groupCallCopy.errors.unsupported", "This browser can’t make protected calls."),
    permission: t("groupCallCopy.errors.permission", "Your browser didn’t allow access to the microphone or camera."),
    device: t("groupCallCopy.errors.device", "The microphone or camera isn’t available."),
    connection: t("groupCallCopy.errors.connection", "This call couldn’t connect."),
    refused: t("groupCallCopy.errors.refused", "This group doesn’t allow you to start or join a call."),
    noRelay: t("groupCallCopy.errors.noRelay", "No private route here for people who aren’t contacts"),
    noForwarder: t("groupCallCopy.errors.noForwarder", "Too big to join unless a contact hosts it"),
    allowance: t("groupCallCopy.errors.allowance", "The host has used up this month's calling allowance"),
  },
  notAudited: t("groupCallCopy.notAudited", "Group calls are a test feature. Not independently audited; no security claims."),
};

export const callCopy = {
  audio: t("callCopy.audio", "Audio call"),
  video: t("callCopy.video", "Video call"),
  incoming: (name: string, media: string) => t("callCopy.incoming", "{media} from {name}", { media, name }),
  withContact: (name: string) => t("callCopy.withContact", "Call with {name}", { name }),
  unknownContact: t("callCopy.unknownContact", "Your contact"),
  missedFrom: (name: string) => t("callCopy.missedFrom", "Missed call from {name}", { name }),
  identity: (name: string) => t("callCopy.identity", "For {name}", { name }),
  state: {
    incoming: t("callCopy.state.incoming", "Incoming call"),
    starting: t("callCopy.state.starting", "Starting call…"),
    ringing: t("callCopy.state.ringing", "Ringing…"),
    connecting: t("callCopy.state.connecting", "Connecting…"),
    active: t("callCopy.state.active", "Call connected"),
    reconnecting: t("callCopy.state.reconnecting", "Reconnecting…"),
    ending: t("callCopy.state.ending", "Ending call…"),
    ended: t("callCopy.state.ended", "Call ended"),
    failed: t("callCopy.state.failed", "This call couldn’t connect directly."),
  },
  stillTrying: (name: string) => t("callCopy.stillTrying", "Connecting, still trying to reach {name}…", { name }),
  reason: {
    busy: t("callCopy.reason.busy", "They’re on another call."),
    declined: t("callCopy.reason.declined", "Call declined"),
    answered_elsewhere: t("callCopy.reason.answered_elsewhere", "Answered on another device"),
    timeout: t("callCopy.reason.timeout", "No answer"),
    failed: t("callCopy.reason.failed", "This call couldn’t connect directly."),
    hangup: t("callCopy.reason.hangup", "Call ended"),
    canceled: t("callCopy.reason.canceled", "Call canceled"),
  },
  answerAudio: t("callCopy.answerAudio", "Answer audio"),
  answer: t("callCopy.answer", "Answer"),
  answerVideo: t("callCopy.answerVideo", "Answer video"),
  decline: t("callCopy.decline", "Decline"),
  hangUp: t("callCopy.hangUp", "End call"),
  mute: t("callCopy.mute", "Mute microphone"),
  unmute: t("callCopy.unmute", "Unmute microphone"),
  cameraOn: t("callCopy.cameraOn", "Turn camera on"),
  cameraOff: t("callCopy.cameraOff", "Turn camera off"),
  dismiss: t("callCopy.dismiss", "Dismiss"),
  retry: t("callCopy.retry", "Try again"),
  cancel: t("callCopy.cancel", "Cancel"),
  preparing: t("callCopy.preparing", "Getting your call ready…"),
  showChat: t("callCopy.showChat", "Show chat"),
  returnToCall: t("callCopy.returnToCall", "Return to call"),
  yourVideo: t("callCopy.yourVideo", "Your video"),
  noDirect: t("callCopy.noDirect", "Your protection settings need a private route, and this connection has none"),
  errors: {
    unsupported: t("callCopy.errors.unsupported", "This browser can’t make protected calls."),
    privacy: t("callCopy.errors.privacy", "Your protection settings need a private route, and this connection has none"),
    permission: t("callCopy.errors.permission", "Your browser didn’t allow access to the microphone or camera."),
    privateUnavailable: t("callCopy.errors.privateUnavailable", "A private route isn’t available right now."),
    relayConnection: t("callCopy.errors.relayConnection", "This call couldn’t connect."),
    device: t("callCopy.errors.device", "The microphone or camera isn’t available."),
    connection: t("callCopy.errors.connection", "This call couldn’t connect directly."),
  },
  commands: { audio: t("callCopy.commands.audio", "call"), video: t("callCopy.commands.video", "video") },
  commandLabel: (kind: string, name: string) => `${kind} · ${name}`,
  microphone: t("callCopy.microphone", "Microphone"),
  camera: t("callCopy.camera", "Camera"),
  speaker: t("callCopy.speaker", "Speaker"),
  chooseDevices: t("callCopy.chooseDevices", "Sound and camera"),
  defaultDevice: t("callCopy.defaultDevice", "System default"),
  deviceChoice: (label: string, n: number) => `${label} ${String(n)}`,
  playAudio: t("callCopy.playAudio", "Play call audio"),
  videoFrom: (name: string) => t("callCopy.videoFrom", "Video from {name}", { name }),
  theirVideo: t("callCopy.theirVideo", "Their video"),
  outputFailed: t("callCopy.outputFailed", "This speaker couldn’t be selected."),
  openApp: t("callCopy.openApp", "Open OM to answer before the call ends."),
};

/** Calls, People and Files (ADR-0159). */
/** The words of a call in the history, under Calls and inside a chat (ADR-0432). */
export const callLogCopy = {
  outcome: {
    outgoing: t("callLogCopy.outcome.outgoing", "Outgoing call"), incoming: t("callLogCopy.outcome.incoming", "Incoming call"), missed: t("callLogCopy.outcome.missed", "Missed call"), noAnswer: t("callLogCopy.outcome.noAnswer", "Unanswered call"), declined: t("callLogCopy.outcome.declined", "Declined call"),
    busy: t("callLogCopy.outcome.busy", "Line busy"), canceled: t("callLogCopy.outcome.canceled", "Canceled call"), elsewhere: t("callLogCopy.outcome.elsewhere", "Answered on another device"), failed: t("callLogCopy.outcome.failed", "Call didn’t connect"),
  },
  missedSeveral: t("callLogCopy.missedSeveral", "Missed calls"),
  time: (ms: number) => conversationCopy.view.formatTime(ms),
};

export const destinationCopy = {
  calls: {
    ...callLogCopy,
    none: t("destinationCopy.calls.none", "No calls yet, ring someone"), newCall: t("destinationCopy.calls.newCall", "New call"), back: t("destinationCopy.calls.back", "Back to calls"), start: t("destinationCopy.calls.start", "Call someone"), group: t("destinationCopy.calls.group", "Group call"),
    audio: callCopy.audio, video: callCopy.video, clear: t("destinationCopy.calls.clear", "Clear call history"), clearBody: t("destinationCopy.calls.clearBody", "Removes the list of calls on this device."), cancel: t("destinationCopy.calls.cancel", "Cancel"),
  },
  people: { empty: t("destinationCopy.people.empty", "No one here yet, invite a friend") },
  files: { empty: t("destinationCopy.files.empty", "No files yet, send a photo"), photo: t("destinationCopy.files.photo", "Photo"), video: t("destinationCopy.files.video", "Video"), audio: t("destinationCopy.files.audio", "Audio"), file: t("destinationCopy.files.file", "File"), time: (ms: number) => conversationCopy.view.formatTime(ms) },
};

export const expressiveCopy: ExpressiveCopy = {
  picker: t("expressiveCopy.picker", "Stickers"),
  reactions: t("expressiveCopy.reactions", "Custom reactions"),
  close: t("expressiveCopy.close", "Close"),
  loading: t("expressiveCopy.loading", "Loading…"),
  loadFailed: t("expressiveCopy.loadFailed", "Sticker packs couldn’t be loaded. Try again."),
  empty: t("expressiveCopy.empty", "No stickers yet. Add the starter stickers, make your own, or add a pack from a file."),
  emptyItems: t("expressiveCopy.emptyItems", "There are no items for this action in this pack."),
  recents: t("expressiveCopy.recents", "Recent"),
  favourites: t("expressiveCopy.favourites", "Favourites"),
  packs: t("expressiveCopy.packs", "Packs"),
  items: t("expressiveCopy.items", "All items"),
  addFavourite: (label) => t("expressiveCopy.addFavourite", "Add {label} to favourites", { label }),
  removeFavourite: (label) => t("expressiveCopy.removeFavourite", "Remove {label} from favourites", { label }),
  favouriteFailed: t("expressiveCopy.favouriteFailed", "Your favourites couldn’t be changed. Try again."),
  recentFailed: t("expressiveCopy.recentFailed", "Recent items couldn’t be updated."),
  missingItem: t("expressiveCopy.missingItem", "This item is unavailable on this device."),
  send: (label) => t("expressiveCopy.send", "Send {label}", { label }),
  allowUploadReuse: t("expressiveCopy.allowUploadReuse", "Allow reuse of this upload"),
  blobExposure: {
    shared_blob_linkage: t("expressiveCopy.blobExposure.shared_blob_linkage", "Reusing it lets your storage service and recipients link those chats."),
  },
  react: (label) => t("expressiveCopy.react", "React with {label}", { label }),
  sending: t("expressiveCopy.sending", "Getting your sticker ready…"),
  reacting: t("expressiveCopy.reacting", "Getting your reaction ready…"),
  sendFailed: t("expressiveCopy.sendFailed", "This sticker couldn’t be sent."),
  reactionFailed: t("expressiveCopy.reactionFailed", "This reaction couldn’t be added."),
  pending: t("expressiveCopy.pending", "Waiting to send. You can close the picker."),
  approval: t("expressiveCopy.approval", "This is waiting for your approval. You can close the picker."),
  needsAction: NEEDS_ACTION,
  sent: t("expressiveCopy.sent", "Sticker sent."),
  roomFallback: t("expressiveCopy.roomFallback", "Sent as an image with text."),
  reacted: t("expressiveCopy.reacted", "Reaction added."),
  details: (pack) => t("expressiveCopy.details", "About {pack}", { pack }),
  back: t("expressiveCopy.back", "Back"),
  remove: (pack) => t("expressiveCopy.remove", "Remove {pack}", { pack }),
  removeQuestion: (pack) => t("expressiveCopy.removeQuestion", "Remove {pack} from this device?", { pack }),
  removeEffect: t("expressiveCopy.removeEffect", "Items already sent stay in the chat."),
  removeMineEffect: t("expressiveCopy.removeMineEffect", "The stickers you made are deleted from this device. Ones already sent stay in the chat."),
  gifs: t("expressiveCopy.gifs", "GIFs"),
  gifNotice: t("expressiveCopy.gifNotice", "Search Wikimedia Commons for GIFs. Wikimedia sees the words you search for, your network address and which pictures this device loads. Searches go straight from this device, and nothing is sent to it until you turn this on. The people you send a GIF to don’t contact it."),
  gifTurnOn: t("expressiveCopy.gifTurnOn", "Turn on Wikimedia Commons"),
  gifNoticeHardened: t("expressiveCopy.gifNoticeHardened", "You’re on Hardened privacy. Turning this on tells an outside company what you search for and your network address, which can point to you. Leave it off unless you need it."),
  gifBlocked: t("expressiveCopy.gifBlocked", "Blocked because you’re on Maximum privacy. No outside GIF service is contacted. Your saved GIFs still work."),
  gifTurnOff: t("expressiveCopy.gifTurnOff", "Turn off Wikimedia Commons"),
  gifQuery: t("expressiveCopy.gifQuery", "Search GIFs"),
  gifSearch: t("expressiveCopy.gifSearch", "Search"),
  gifSearching: t("expressiveCopy.gifSearching", "Searching…"),
  gifNone: t("expressiveCopy.gifNone", "No GIFs found."),
  gifFailed: t("expressiveCopy.gifFailed", "Wikimedia Commons couldn’t be searched. Try again."),
  gifSending: t("expressiveCopy.gifSending", "Sending GIF…"),
  gifSent: t("expressiveCopy.gifSent", "GIF sent."),
  gifSendFailed: t("expressiveCopy.gifSendFailed", "The GIF couldn’t be sent. Try again."),
  gifSaved: t("expressiveCopy.gifSaved", "Saved GIFs"),
  gifKeep: t("expressiveCopy.gifKeep", "Save"),
  gifKeeping: t("expressiveCopy.gifKeeping", "Saving GIF…"),
  gifKept: t("expressiveCopy.gifKept", "GIF saved on this device."),
  gifKeepFailed: t("expressiveCopy.gifKeepFailed", "The GIF couldn’t be saved. It may be too large, or the list is full."),
  gifSaveReceived: t("expressiveCopy.gifSaveReceived", "Save GIF"),
  stickerSaveReceived: t("expressiveCopy.stickerSaveReceived", "Save to my stickers"),
  gifSameService: t("expressiveCopy.gifSameService", "GIFs from Wikimedia Commons"),
  gifSendKept: (title) => t("expressiveCopy.gifSendKept", "Send {title}", { title }),
  gifKeepNamed: (title) => t("expressiveCopy.gifKeepNamed", "Save {title}", { title }),
  gifSend: (title, author, license) => t("expressiveCopy.gifSend", "Send {title}, by {author}, {license}", { title, author, license }),
  removing: t("expressiveCopy.removing", "Removing pack…"),
  removeFailed: t("expressiveCopy.removeFailed", "The pack couldn’t be removed. Try again."),
  removed: t("expressiveCopy.removed", "Pack removed from this device."),
  review: t("expressiveCopy.review", "Review pack"),
  importFile: t("expressiveCopy.importFile", "Add stickers from a file"),
  dropFile: t("expressiveCopy.dropFile", "Or drop a sticker pack file (.ompack) here"),
  choosePackFile: t("expressiveCopy.choosePackFile", "Choose one sticker pack file (.ompack)."),
  packTooLarge: t("expressiveCopy.packTooLarge", "This pack file is too large."),
  packNeedsEarlier: t("expressiveCopy.packNeedsEarlier", "This pack needs an earlier version."),
  packChanged: t("expressiveCopy.packChanged", "The pack has changed. Open it for review again."),
  fileSentBy: t("expressiveCopy.fileSentBy", "File sent by"),
  previewItem: (label) => t("expressiveCopy.previewItem", "Preview {label}", { label }),
  reviewFailed: t("expressiveCopy.reviewFailed", "The pack couldn’t be opened for review."),
  install: (pack) => t("expressiveCopy.install", "Install {pack}", { pack }),
  update: (pack) => t("expressiveCopy.update", "Update {pack}", { pack }),
  installing: t("expressiveCopy.installing", "Saving pack on this device…"),
  installFailed: t("expressiveCopy.installFailed", "The pack couldn’t be saved. Open it for review again."),
  installed: t("expressiveCopy.installed", "Pack saved on this device."),
  perDevice: t("expressiveCopy.perDevice", "Packs, favourites and recents stay on this device"),
  signedBy: t("expressiveCopy.signedBy", "Signed by"),
  unsigned: t("expressiveCopy.unsigned", "No signer is listed for this pack."),
  creator: t("expressiveCopy.creator", "Creator listed by the pack"),
  declaredLicense: t("expressiveCopy.declaredLicense", "License stated by the pack"),
  undeclaredLicense: t("expressiveCopy.undeclaredLicense", "The pack does not state a license."),
  controllers: (threshold, count) => count === 0 ? t("expressiveCopy.controllers", "This pack has no controllers for updates.") : t("expressiveCopy.controllers.2", "Updates need approval from {threshold} of {count} pack controllers.", { threshold: String(threshold), count: String(count) }),
  itemCount: (count) => count === 1 ? t("expressiveCopy.itemCount", "1 item") : t("expressiveCopy.itemCount.2", "{count} items", { count: String(count) }),
  size: (bytes) => fileSize(Number(bytes)),
  release: (sequence) => t("expressiveCopy.release", "Release {sequence}", { sequence: String(sequence) }),
  show: t("expressiveCopy.show", "Show image"),
  retry: t("expressiveCopy.retry", "Try again"),
  makeSticker: t("expressiveCopy.makeSticker", "Make a sticker"),
  makeHint: t("expressiveCopy.makeHint", "Use a photo, a drawing or any picture file. It stays on this device until you send it."),
  choosePicture: t("expressiveCopy.choosePicture", "Choose a picture"),
  pictureFailed: t("expressiveCopy.pictureFailed", "That file couldn’t be opened as a picture."),
  framing: t("expressiveCopy.framing", "Drag the picture, or use the arrow keys, to place it in the square."),
  zoom: t("expressiveCopy.zoom", "Size"),
  removeBackground: t("expressiveCopy.removeBackground", "Remove a plain background"),
  stickerName: t("expressiveCopy.stickerName", "Name (read aloud to people who can’t see it)"),
  stickerNameDefault: t("expressiveCopy.stickerNameDefault", "My sticker"),
  saveSticker: t("expressiveCopy.saveSticker", "Save to my stickers"),
  savingSticker: t("expressiveCopy.savingSticker", "Saving…"),
  stickerSaved: t("expressiveCopy.stickerSaved", "Saved to my stickers."),
  saveStickerFailed: t("expressiveCopy.saveStickerFailed", "The sticker couldn’t be saved. Try again."),
  stickerPackFull: t("expressiveCopy.stickerPackFull", "My stickers is full. Remove one first."),
  stickerUnsupported: t("expressiveCopy.stickerUnsupported", "This browser can’t make stickers yet. Try Chrome, Firefox or the Android app."),
  removeSticker: (label) => t("expressiveCopy.removeSticker", "Delete {label}", { label }),
  addStarter: t("expressiveCopy.addStarter", "Add OM’s starter stickers"),
  starterTitle: "OM starter stickers",
  edit: t("expressiveCopy.edit", "Edit"),
  doneEditing: t("expressiveCopy.doneEditing", "Done"),
  sendPack: t("expressiveCopy.sendPack", "Send this pack in the chat"),
  sendingPack: t("expressiveCopy.sendingPack", "Sending the pack…"),
  sentPack: t("expressiveCopy.sentPack", "Pack sent."),
  sendPackFailed: t("expressiveCopy.sendPackFailed", "The pack couldn’t be sent."),
  unavailable: t("expressiveCopy.unavailable", "Image unavailable."),
  play: t("expressiveCopy.play", "Play"),
  pause: t("expressiveCopy.pause", "Pause"),
};

export const bridgeCopy: BridgeCopy = {
  heading: t("bridgeCopy.heading", "Bridges"),
  empty: t("bridgeCopy.empty", "No bridges in this conversation."),
  loading: t("bridgeCopy.loading", "Checking bridge status…"),
  loadFailed: t("bridgeCopy.loadFailed", "Couldn’t check bridge status."),
  changing: t("bridgeCopy.changing", "Requesting the bridge change…"),
  changeUnknown: t("bridgeCopy.changeUnknown", "OM couldn’t confirm the bridge change. Check its status."),
  refresh: t("bridgeCopy.refresh", "Check bridge status"),
  review: t("bridgeCopy.review", "Review"),
  reviewName: (bridge) => t("bridgeCopy.reviewName", "Review {bridge}", { bridge }),
  reviewTitle: t("bridgeCopy.reviewTitle", "Review bridge"),
  close: t("bridgeCopy.close", "Close bridge review"),
  action: { admit: t("bridgeCopy.action.admit", "Add bridge"), remove: t("bridgeCopy.action.remove", "Remove bridge") },
  consequence: {
    admit:
      t("bridgeCopy.consequence.admit", "A member bridge reads everything shared. Export limits only control what it sends out."),
    remove:
      t("bridgeCopy.consequence.remove", "After removal it gets nothing new. It and the other network may keep copies."),
  },
  membership: {
    proposed: t("bridgeCopy.membership.proposed", "Bridge proposed"),
    member: t("bridgeCopy.membership.member", "Bridge is a full member"),
    removed: t("bridgeCopy.membership.removed", "Bridge removed"),
  },
  mapping: {
    active: t("bridgeCopy.mapping.active", "Bridging is active"),
    revoked: t("bridgeCopy.mapping.revoked", "Bridge connection revoked"),
    stale:
      t("bridgeCopy.mapping.stale", "Sharing is paused. OM can’t confirm that the bridge connection is current."),
    endpoint_stopped: t("bridgeCopy.mapping.endpoint_stopped", "Sharing through this bridge connection has stopped."),
  },
  approversAtInstall: t("bridgeCopy.approversAtInstall", "Approvers reported at install"),
  approversAtProposal: t("bridgeCopy.approversAtProposal", "Approvers reported in the proposal"),
  principal: t("bridgeCopy.principal", "Bridge ID"),
  network: t("bridgeCopy.network", "Connected network"),
  scope: t("bridgeCopy.scope", "Connected conversation"),
  directionLabel: t("bridgeCopy.directionLabel", "Direction"),
  direction: {
    outbound: t("bridgeCopy.direction.outbound", "From OM to the other network"),
    inbound: t("bridgeCopy.direction.inbound", "From the other network to OM"),
    both: t("bridgeCopy.direction.both", "Both ways"),
  },
  exports: t("bridgeCopy.exports", "What OM shares with the other network"),
  noExports: t("bridgeCopy.noExports", "Nothing"),
  eventClass: {
    "message.create": t("bridgeCopy.eventClass.message.create", "Messages and their attachments"),
    "message.edit": t("bridgeCopy.eventClass.message.edit", "Message edits"),
    "message.delete": t("bridgeCopy.eventClass.message.delete", "Message deletion requests"),
    "reaction.set": t("bridgeCopy.eventClass.reaction.set", "Reactions"),
    "receipt.update": t("bridgeCopy.eventClass.receipt.update", "Delivery and read receipts"),
    "pin.set": t("bridgeCopy.eventClass.pin.set", "Changes to pinned messages"),
    "moderation.redact": t("bridgeCopy.eventClass.moderation.redact", "Moderator deletion requests"),
    "poll.create": t("bridgeCopy.eventClass.poll.create", "New polls"),
    "poll.vote": t("bridgeCopy.eventClass.poll.vote", "Poll votes"),
    "poll.close": t("bridgeCopy.eventClass.poll.close", "Poll closures"),
    "topic.create": t("bridgeCopy.eventClass.topic.create", "New topics"),
    "topic.update": t("bridgeCopy.eventClass.topic.update", "Topic edits"),
    "topic.status.set": t("bridgeCopy.eventClass.topic.status.set", "Topic status changes"),
    "message.topic.set": t("bridgeCopy.eventClass.message.topic.set", "Messages moved between topics"),
    "group.invite": t("bridgeCopy.eventClass.group.invite", "Group invitations"),
    "group.accept": t("bridgeCopy.eventClass.group.accept", "Accepted group invitations"),
    "group.decline": t("bridgeCopy.eventClass.group.decline", "Declined group invitations"),
    "group.rejoin_request": t("bridgeCopy.eventClass.group.rejoin_request", "Requests to rejoin a group"),
  },
  admissionBoundary:
    t("bridgeCopy.admissionBoundary", "For messages the bridge sends out, OM encryption will end at the bridge."),
  encryptionTo: (bridge) =>
    createElement(
      Fragment,
      null,
      "OM encryption protects this message to ",
      bridge,
      ".",
    ),
  externalSeparate: t("bridgeCopy.externalSeparate", "Security on the other network is separate from OM."),
  externalClaim: t("bridgeCopy.externalClaim", "What the other network claims"),
  noExternalClaim: t("bridgeCopy.noExternalClaim", "OM has no security claim for the other network."),
  outcome: {
    Committed: t("bridgeCopy.outcome.Committed", "Bridge change confirmed."),
    PendingAuthorization: t("bridgeCopy.outcome.PendingAuthorization", "Waiting for approval."),
    PendingNetwork: t("bridgeCopy.outcome.PendingNetwork", "Waiting for a connection."),
    PendingReconciliation: t("bridgeCopy.outcome.PendingReconciliation", "Checking whether the bridge change went through."),
  },
  rejected: {
    invalid: t("bridgeCopy.rejected.invalid", "OM couldn’t use these bridge details."),
    unsupported: t("bridgeCopy.rejected.unsupported", "This version of OM doesn’t support this bridge change."),
    unauthorized: t("bridgeCopy.rejected.unauthorized", "You don’t have permission to make this bridge change."),
    revoked: t("bridgeCopy.rejected.revoked", "The authorization for this bridge change was withdrawn."),
    expired: t("bridgeCopy.rejected.expired", "This bridge change has expired."),
    stale_state: t("bridgeCopy.rejected.stale_state", "The bridge details changed. Review the current details."),
    conflict: t("bridgeCopy.rejected.conflict", "This bridge change conflicts with another change."),
    policy_denied: t("bridgeCopy.rejected.policy_denied", "The conversation’s rules prevent this bridge change."),
    quota: t("bridgeCopy.rejected.quota", "This conversation has reached its bridge limit."),
    rate_limited: t("bridgeCopy.rejected.rate_limited", "Too many bridge changes were requested. Try again later."),
    integrity_failure: t("bridgeCopy.rejected.integrity_failure", "OM couldn’t verify the bridge details."),
    unavailable: t("bridgeCopy.rejected.unavailable", "This bridge change is unavailable right now."),
    not_found: t("bridgeCopy.rejected.not_found", "OM couldn’t find the bridge for this change."),
    too_large: t("bridgeCopy.rejected.too_large", "The bridge details exceed the size limit."),
    peer_recovering: t("bridgeCopy.rejected.peer_recovering", "A participant is recovering their OM identity."),
    beacon_too_old: t("bridgeCopy.rejected.beacon_too_old", "Update your Beacon first: open Settings, then Your Beacon."),
    not_beacon_owner: t("bridgeCopy.rejected.not_beacon_owner", "Only the device you set your Beacon up on can do this."),
  },
  needsAction: {
    authorize_with_device: t("bridgeCopy.needsAction.authorize_with_device", "Approve this change on an authorized device."),
    confirm_security_change: t("bridgeCopy.needsAction.confirm_security_change", "This bridge change needs security confirmation."),
    reauthenticate: t("bridgeCopy.needsAction.reauthenticate", "Unlock OM to continue this bridge change."),
    update_client: t("bridgeCopy.needsAction.update_client", "Update OM to continue this bridge change."),
  },
  message: {
    author: t("bridgeCopy.message.author", "Message sent by bridge"),
    foreignActor: t("bridgeCopy.message.foreignActor", "Name reported by the bridge"),
    unknownActor: t("bridgeCopy.message.unknownActor", "Unknown sender"),
    linkedIdentity: t("bridgeCopy.message.linkedIdentity", "Linked OM identity"),
    noIdentityLink: t("bridgeCopy.message.noIdentityLink", "No current link"),
    fidelity: t("bridgeCopy.message.fidelity", "How the bridge carried this"),
    flag: {
      exact: t("bridgeCopy.message.flag.exact", "Carried without changes."),
      lossy_formatting: t("bridgeCopy.message.flag.lossy_formatting", "Some details could not be carried as written."),
      reply_target_unavailable: t("bridgeCopy.message.flag.reply_target_unavailable", "The original message could not be linked."),
      edit_represented_as_new_message:
        t("bridgeCopy.message.flag.edit_represented_as_new_message", "The bridge carried this edit as a new message."),
      delete_not_propagated:
        t("bridgeCopy.message.flag.delete_not_propagated", "The bridge couldn’t pass on the deletion request."),
      reaction_not_supported: t("bridgeCopy.message.flag.reaction_not_supported", "The bridge couldn’t pass on the reaction."),
      attachment_transcoded: t("bridgeCopy.message.flag.attachment_transcoded", "The bridge converted the attachment."),
      foreign_actor_unverified:
        t("bridgeCopy.message.flag.foreign_actor_unverified", "The sender’s identity on the other network is unverified."),
      origin_unverified: t("bridgeCopy.message.flag.origin_unverified", "The message’s original source is unverified."),
    },
    carry: {
      flattened:
        t("bridgeCopy.message.carry.flattened", "The bridge carried this without its original thread or topic."),
      read_only_summary:
        t("bridgeCopy.message.carry.read_only_summary", "The bridge carried this as a read-only summary or link."),
      not_carried: t("bridgeCopy.message.carry.not_carried", "The bridge couldn’t carry this action."),
    },
  },
};

export const portabilityCopy: PortabilityCopy = {
  title: t("portabilityCopy.title", "Import and export"),
  loading: t("portabilityCopy.loading", "Checking which import and export options are available…"),
  loadFailed: t("portabilityCopy.loadFailed", "Couldn’t load the import and export options."),
  retry: t("portabilityCopy.retry", "Try again"),
  back: t("portabilityCopy.back", "Back"),
  reasons: {
    device_unavailable: t("portabilityCopy.reasons.device_unavailable", "This device can’t do this."),
    unsupported: t("portabilityCopy.reasons.unsupported", "This version of OM doesn’t support this."),
    policy_denied: t("portabilityCopy.reasons.policy_denied", "Your current settings don’t allow this."),
    unauthorized_device: t("portabilityCopy.reasons.unauthorized_device", "Use a device that’s already linked to this account."),
    wrong_account: t("portabilityCopy.reasons.wrong_account", "This archive belongs to a different account."),
    invalid_scope: t("portabilityCopy.reasons.invalid_scope", "Check the chats and dates you chose, then try again."),
    not_an_archive: t("portabilityCopy.reasons.not_an_archive", "Choose an OM Portable Archive file."),
    key_required:
      t("portabilityCopy.reasons.key_required", "This archive is protected in a way this version of OM can’t open."),
    wrong_passphrase:
      t("portabilityCopy.reasons.wrong_passphrase", "That passphrase doesn’t open this archive. Check it and try again."),
    wrong_recovery_key:
      t("portabilityCopy.reasons.wrong_recovery_key", "That recovery key doesn’t open this archive. Check it and try again."),
    recovery_key_format:
      t("portabilityCopy.reasons.recovery_key_format", "That isn’t a whole recovery key. Check for missing or extra letters and try again."),
    invalid_archive: t("portabilityCopy.reasons.invalid_archive", "OM couldn’t read this archive. Try another file."),
    integrity_failure: t("portabilityCopy.reasons.integrity_failure", "The archive didn’t pass its checks. Try another copy."),
    too_large: t("portabilityCopy.reasons.too_large", "This file is too large for this device to handle."),
    read_failed:
      t("portabilityCopy.reasons.read_failed", "OM couldn’t open the file. Choose it again or try another file."),
    write_failed: t("portabilityCopy.reasons.write_failed", "OM couldn’t save the export. Try again."),
  },
  format: {
    archive: t("portabilityCopy.format.archive", "OM Portable Archive"),
    readable: t("portabilityCopy.format.readable", "Readable copy"),
  },
  mode: {
    read_only: t("portabilityCopy.mode.read_only", "Read-only history"),
    same_account: t("portabilityCopy.mode.same_account", "Restore history to this account"),
  },
  export: {
    title: t("portabilityCopy.export.title", "Export history"),
    scope: t("portabilityCopy.export.scope", "Choose what to export"),
    format: t("portabilityCopy.export.format", "File format"),
    formatHint: {
      archive: t("portabilityCopy.export.formatHint.archive", "A file that apps supporting the OM archive format can import."),
      readable: t("portabilityCopy.export.formatHint.readable", "Text files you can open and read."),
    },
    history: t("portabilityCopy.export.history", "History"),
    historyKind: {
      chat: t("portabilityCopy.export.historyKind.chat", "Chats"),
      space: t("portabilityCopy.export.historyKind.space", "Spaces"),
      publication: t("portabilityCopy.export.historyKind.publication", "Publications"),
    },
    allHistory: t("portabilityCopy.export.allHistory", "All available history"),
    chooseHistory: t("portabilityCopy.export.chooseHistory", "Choose individual chats, spaces or publications"),
    noHistory: t("portabilityCopy.export.noHistory", "There’s no history available to export in this format."),
    dates: t("portabilityCopy.export.dates", "Date range"),
    dateHint: t("portabilityCopy.export.dateHint", "Leave a date blank for no limit on that end."),
    from: t("portabilityCopy.export.from", "From"),
    to: t("portabilityCopy.export.to", "To"),
    contents: t("portabilityCopy.export.contents", "Include in the export"),
    content: {
      media: t("portabilityCopy.export.content.media", "Attachments and media"),
      contacts: t("portabilityCopy.export.content.contacts", "Contacts"),
      aliases: t("portabilityCopy.export.content.aliases", "Aliases and profiles"),
      provenance: t("portabilityCopy.export.content.provenance", "Information about where messages came from"),
      local_preferences: t("portabilityCopy.export.content.local_preferences", "Bookmarks, pins and preferences"),
    },
    noFormats: t("portabilityCopy.export.noFormats", "No export formats are available."),
    chooseFormat: t("portabilityCopy.export.chooseFormat", "Choose an available file format to continue."),
    chooseScope: t("portabilityCopy.export.chooseScope", "Choose the history or other items you want to export."),
    review: t("portabilityCopy.export.review", "Review export"),
    plaintext:
      t("portabilityCopy.export.plaintext", "The export is unencrypted. Anyone who gets a copy can read its contents."),
    archiveRetention:
      t("portabilityCopy.export.archiveRetention", "This archive leaves out disappearing and view-once messages."),
    readableRetention: t("portabilityCopy.export.readableRetention", "A readable copy always leaves out view-once messages."),
    includeDisappearing: t("portabilityCopy.export.includeDisappearing", "Include disappearing messages in this copy"),
    disappearingWarning:
      t("portabilityCopy.export.disappearingWarning", "Disappearing messages you include will stay in the exported files after their timers end."),
    protect: t("portabilityCopy.export.protect", "Protect with a passphrase"),
    protectHint:
      t("portabilityCopy.export.protectHint", "Recommended. Only someone who knows the passphrase can open the archive."),
    passphrase: t("portabilityCopy.export.passphrase", "Passphrase"),
    confirmPassphrase: t("portabilityCopy.export.confirmPassphrase", "Type the passphrase again"),
    passphraseGuidance: (min) =>
      t("portabilityCopy.export.passphraseGuidance", "At least {min} characters. Lose the passphrase and nobody, not even OM, can open this.", { min: String(min) }),
    passphraseTooShort: (min) =>
      t("portabilityCopy.export.passphraseTooShort", "Use at least {min} characters.", { min: String(min) }),
    passphraseTooLong: (max) => t("portabilityCopy.export.passphraseTooLong", "Use no more than {max} characters.", { max: String(max) }),
    passphraseMismatch: t("portabilityCopy.export.passphraseMismatch", "The two passphrases don’t match."),
    protectedNotice:
      t("portabilityCopy.export.protectedNotice", "The archive will be encrypted with your passphrase before it’s saved."),
    saveProtected: t("portabilityCopy.export.saveProtected", "Save protected archive"),
    protectedSaved:
      t("portabilityCopy.export.protectedSaved", "Keep your passphrase somewhere safe. You’ll need it to open this archive."),
    recoveryKeyOption: t("portabilityCopy.export.recoveryKeyOption", "Also make a recovery key"),
    recoveryKeyOptionHint:
      t("portabilityCopy.export.recoveryKeyOptionHint", "A second way to open the archive if you forget the passphrase. You’ll see the key once, right after saving."),
    recoveryKeyTitle: t("portabilityCopy.export.recoveryKeyTitle", "Your recovery key"),
    recoveryKeyKeep:
      t("portabilityCopy.export.recoveryKeyKeep", "Save it now: it won’t show again. It opens the archive without the passphrase."),
    recoveryKeyCopy: t("portabilityCopy.export.recoveryKeyCopy", "Copy recovery key"),
    recoveryKeyCopied:
      t("portabilityCopy.export.recoveryKeyCopied", "Copied. Paste it into your password manager now."),
    recoveryKeyCopiedOpen:
      t("portabilityCopy.export.recoveryKeyCopiedOpen", "Copied. Paste it into your password manager, then clear the clipboard: other apps can read it."),
    recoveryKeyCopyFailed:
      t("portabilityCopy.export.recoveryKeyCopyFailed", "Couldn’t copy the key. Select it and copy it yourself, or write it down."),
    save: t("portabilityCopy.export.save", "Save unencrypted export"),
    saving: t("portabilityCopy.export.saving", "Saving your export…"),
    cancelled: t("portabilityCopy.export.cancelled", "Export cancelled."),
    failed: t("portabilityCopy.export.failed", "Couldn’t start the export. Try again."),
    saved: t("portabilityCopy.export.saved", "Export saved"),
    again: t("portabilityCopy.export.again", "Export again"),
  },
  import: {
    title: t("portabilityCopy.import.title", "Import history"),
    chooseFile: t("portabilityCopy.import.chooseFile", "Choose archive file"),
    changeFile: t("portabilityCopy.import.changeFile", "Choose another archive"),
    choosing: t("portabilityCopy.import.choosing", "Opening the archive…"),
    chooseFirst: t("portabilityCopy.import.chooseFirst", "Choose an archive file to continue."),
    locked: t("portabilityCopy.import.locked", "This archive is protected. Enter its passphrase to open it."),
    passphrase: t("portabilityCopy.import.passphrase", "Archive passphrase"),
    unlock: t("portabilityCopy.import.unlock", "Open archive"),
    unlocking: t("portabilityCopy.import.unlocking", "Checking the passphrase…"),
    unlockFailed: t("portabilityCopy.import.unlockFailed", "Couldn’t check the passphrase. Try again."),
    lockedRecoveryKey:
      t("portabilityCopy.import.lockedRecoveryKey", "This archive is protected. Enter its recovery key to open it."),
    recoveryKey: t("portabilityCopy.import.recoveryKey", "Recovery key"),
    recoveryKeyHint: (count) =>
      t("portabilityCopy.import.recoveryKeyHint", "{count} letters and numbers. Spaces and capitals don’t matter.", { count: String(count) }),
    useRecoveryKey: t("portabilityCopy.import.useRecoveryKey", "Use the recovery key instead"),
    usePassphrase: t("portabilityCopy.import.usePassphrase", "Use the passphrase instead"),
    mode: t("portabilityCopy.import.mode", "Import as"),
    modeHint: {
      read_only:
        t("portabilityCopy.import.modeHint.read_only", "You can read the imported history on this device. It gives you no access to send in those chats."),
      same_account:
        t("portabilityCopy.import.modeHint.same_account", "Restore history on a device already linked to this account. The archive can’t change who has access."),
    },
    start: t("portabilityCopy.import.start", "Import history"),
    importing: t("portabilityCopy.import.importing", "Importing history…"),
    fileCancelled: t("portabilityCopy.import.fileCancelled", "File selection cancelled."),
    cancelled: t("portabilityCopy.import.cancelled", "Import cancelled."),
    chooseFailed: t("portabilityCopy.import.chooseFailed", "Couldn’t open the file chooser. Try again."),
    failed: t("portabilityCopy.import.failed", "Couldn’t start the import. Try again."),
    imported: {
      read_only: t("portabilityCopy.import.imported.read_only", "Imported as read-only history"),
      same_account: t("portabilityCopy.import.imported.same_account", "History restored to this account"),
    },
  },
  repack: {
    title: t("portabilityCopy.repack.title", "Update this archive"),
    hint:
      t("portabilityCopy.repack.hint", "Saves a copy in the newest format. Your original stays."),
    protectedHint:
      t("portabilityCopy.repack.protectedHint", "Choose a passphrase for the new copy. It can be the same one as before."),
    plainHint:
      t("portabilityCopy.repack.plainHint", "Add a passphrase if you want the new copy protected. Leave it empty to keep it unprotected."),
    passphrase: t("portabilityCopy.repack.passphrase", "Passphrase for the new copy"),
    confirmPassphrase: t("portabilityCopy.repack.confirmPassphrase", "Type it again"),
    recoveryKeyOption: t("portabilityCopy.repack.recoveryKeyOption", "Also make a recovery key for the new copy"),
    start: t("portabilityCopy.repack.start", "Save updated copy"),
    working: t("portabilityCopy.repack.working", "Updating the archive…"),
    cancelled: t("portabilityCopy.repack.cancelled", "The updated copy wasn’t saved."),
    failed: t("portabilityCopy.repack.failed", "Couldn’t update the archive. Your original file is unchanged."),
    saved: t("portabilityCopy.repack.saved", "Saved an updated copy. Your original file is unchanged."),
  },
  report: {
    title: t("portabilityCopy.report.title", "What carried over"),
    source: t("portabilityCopy.report.source", "Source"),
    destination: t("portabilityCopy.report.destination", "Destination"),
    from: {
      local_history: t("portabilityCopy.report.from.local_history", "History on this device"),
      archive: t("portabilityCopy.report.from.archive", "OM Portable Archive"),
    },
    section: {
      preserved: t("portabilityCopy.report.section.preserved", "Kept"),
      lossy: t("portabilityCopy.report.section.lossy", "Changed or left out"),
      unverifiableAuthorship: t("portabilityCopy.report.section.unverifiableAuthorship", "Who wrote it"),
      missingMedia: t("portabilityCopy.report.section.missingMedia", "Missing attachments"),
      timestampLimitations: t("portabilityCopy.report.section.timestampLimitations", "Dates and times"),
      unsupportedFeatures: t("portabilityCopy.report.section.unsupportedFeatures", "Features that couldn’t carry over"),
    },
    detail: {
      history: t("portabilityCopy.report.detail.history", "History records kept"),
      media: t("portabilityCopy.report.detail.media", "Attachments kept"),
      contacts: t("portabilityCopy.report.detail.contacts", "Contacts kept"),
      aliases: t("portabilityCopy.report.detail.aliases", "Aliases and profiles kept"),
      provenance: t("portabilityCopy.report.detail.provenance", "Source information kept"),
      local_preferences: t("portabilityCopy.report.detail.local_preferences", "Bookmarks, pins and preferences kept"),
      canonical_evidence: t("portabilityCopy.report.detail.canonical_evidence", "Original message evidence kept"),
      canonical_evidence_absent: t("portabilityCopy.report.detail.canonical_evidence_absent", "This export contains no original message evidence."),
      retention_unclassified: t("portabilityCopy.report.detail.retention_unclassified", "Messages omitted because their keep or delete settings are unknown"),
      outside_scope: t("portabilityCopy.report.detail.outside_scope", "Items outside your selection"),
      private_material: t("portabilityCopy.report.detail.private_material", "Private account material left out"),
      view_once: t("portabilityCopy.report.detail.view_once", "View-once items left out"),
      disappearing: t("portabilityCopy.report.detail.disappearing", "Disappearing items left out"),
      expired: t("portabilityCopy.report.detail.expired", "Expired items left out"),
      stale_control: t("portabilityCopy.report.detail.stale_control", "Older account or chat settings left inactive"),
      control_needs_live_validation:
        t("portabilityCopy.report.detail.control_needs_live_validation", "Archived access settings that need a current check"),
      unverified_objects: t("portabilityCopy.report.detail.unverified_objects", "Items OM couldn’t verify"),
      unverified_authorship: t("portabilityCopy.report.detail.unverified_authorship", "Messages whose sender OM couldn’t verify"),
      quarantined_records: t("portabilityCopy.report.detail.quarantined_records", "History records left out after checks"),
      missing_media: t("portabilityCopy.report.detail.missing_media", "Attachments missing from the archive"),
      unverified_timestamps: t("portabilityCopy.report.detail.unverified_timestamps", "Dates and times OM couldn’t verify"),
      reactions_flattened: t("portabilityCopy.report.detail.reactions_flattened", "Reactions were simplified"),
      edits_unavailable: t("portabilityCopy.report.detail.edits_unavailable", "Message edits couldn’t carry over"),
      topics_unavailable: t("portabilityCopy.report.detail.topics_unavailable", "Chat topics couldn’t carry over"),
      deletion_history_unknown: t("portabilityCopy.report.detail.deletion_history_unknown", "Past deletions couldn’t be checked"),
    },
    count: (label, count) => `${label} (${count.toLocaleString(intlLocale())})`,
    empty: t("portabilityCopy.report.empty", "No details were reported."),
  },
};

const serviceTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

export const servicesCopy: ServicesCopy = {
  heading: t("servicesCopy.heading", "Connected services"),
  empty: t("servicesCopy.empty", "No connected services."),
  loading: t("servicesCopy.loading", "Checking services…"),
  changing: t("servicesCopy.changing", "Waiting for the service action to finish…"),
  loadFailed: t("servicesCopy.loadFailed", "Couldn’t check connected services."),
  changeUnknown: t("servicesCopy.changeUnknown", "Couldn’t confirm what happened. Check the current state."),
  refresh: t("servicesCopy.refresh", "Check current state"),
  close: t("servicesCopy.close", "Close"),
  review: t("servicesCopy.review", "Review"),
  reviewName: (name) => t("servicesCopy.reviewName", "Review {name}", { name }),
  reviewTitle: t("servicesCopy.reviewTitle", "Review service"),
  invocationTitle: t("servicesCopy.invocationTitle", "Review what will be shared"),
  invocationReview: (name) => t("servicesCopy.invocationReview", "Review what to share with {name}", { name }),
  status: {
    offered: t("servicesCopy.status.offered", "Available to install"),
    installed: t("servicesCopy.status.installed", "Installed"),
    revoked: t("servicesCopy.status.revoked", "Permission revoked"),
    removed: t("servicesCopy.status.removed", "Removed"),
  },
  scopeLabel: t("servicesCopy.scopeLabel", "Where it’s installed"),
  requestedScopeLabel: t("servicesCopy.requestedScopeLabel", "Where it will be available"),
  scope: {
    personal: t("servicesCopy.scope.personal", "Personal"),
    room: t("servicesCopy.scope.room", "Group"),
    space: t("servicesCopy.scope.space", "Space"),
  },
  spaceBoundary: t("servicesCopy.spaceBoundary", "Installing in a Space alone gives no access to its groups."),
  modeLabel: t("servicesCopy.modeLabel", "Data access"),
  mode: {
    selected_context: t("servicesCopy.mode.selected_context", "Invocation only"),
    full_room_member: t("servicesCopy.mode.full_room_member", "Full group member"),
    local_personal: t("servicesCopy.mode.local_personal", "Local component"),
  },
  modeConsequence: {
    selected_context:
      t("servicesCopy.modeConsequence.selected_context", "It reads only what you choose to share."),
    full_room_member:
      t("servicesCopy.modeConsequence.full_room_member", "While a member, it can read everything in the group."),
    local_personal:
      t("servicesCopy.modeConsequence.local_personal", "Runs on your device. Reading and sending off it need separate permission."),
  },
  requested: t("servicesCopy.requested", "Requested permissions"),
  granted: t("servicesCopy.granted", "Granted permissions"),
  noCapabilities: t("servicesCopy.noCapabilities", "None"),
  access: t("servicesCopy.access", "What can this service read?"),
  noRead: t("servicesCopy.noRead", "This service has no read access here."),
  localRead: t("servicesCopy.localRead", "This service can read the following on this device."),
  noLocalRead: t("servicesCopy.noLocalRead", "No permission to read content here."),
  triggerClasses: t("servicesCopy.triggerClasses", "Events that trigger the service"),
  noTriggerFilter: t("servicesCopy.noTriggerFilter", "No trigger filter"),
  eventClass: bridgeCopy.eventClass,
  triggerFilter:
    t("servicesCopy.triggerFilter", "The filter limits when it acts. It can still read everything in the group."),
  previouslyShared: t("servicesCopy.previouslyShared", "The service may keep anything it already received."),
  addedBy: t("servicesCopy.addedBy", "Added by"),
  addedFrom: t("servicesCopy.addedFrom", "Added from"),
  addedAt: t("servicesCopy.addedAt", "Added on"),
  formatTime: (ms) => serviceTime.format(ms),
  author: {
    automation: t("servicesCopy.author.automation", "Automation"),
    via: (person, service) =>
      createElement(Fragment, null, person, " · via ", service),
  },
  action: {
    install: t("servicesCopy.action.install", "Install service"),
    invoke: t("servicesCopy.action.invoke", "Run service"),
    revoke: t("servicesCopy.action.revoke", "Revoke access"),
    remove: t("servicesCopy.action.remove", "Remove service"),
  },
  consequence: {
    revoke: t("servicesCopy.consequence.revoke", "Revoke this service’s permission to act."),
    remove: t("servicesCopy.consequence.remove", "Remove this service from this installation."),
  },
  destination: t("servicesCopy.destination", "Who receives this"),
  disclosure: t("servicesCopy.disclosure", "What leaves this device"),
  disclosureExpires: t("servicesCopy.disclosureExpires", "Request expires"),
  shareAndRun: t("servicesCopy.shareAndRun", "Share and run"),
  localDisclosure:
    t("servicesCopy.localDisclosure", "Runs on this device. Nothing selected is sent out."),
  discloseOnce: t("servicesCopy.discloseOnce", "If you continue, you’ll send the listed information once."),
  item: {
    trigger: t("servicesCopy.item.trigger", "Triggering message"),
    message: t("servicesCopy.item.message", "Selected message"),
    attachment: t("servicesCopy.item.attachment", "Selected attachment"),
    draft: t("servicesCopy.item.draft", "Selected draft"),
    thread_or_topic: t("servicesCopy.item.thread_or_topic", "Selected thread or topic"),
    text: t("servicesCopy.item.text", "Text you entered"),
    participant: t("servicesCopy.item.participant", "Participant information"),
    scope: t("servicesCopy.item.scope", "Conversation information"),
  },
  tainted: t("servicesCopy.tainted", "This invocation has read conversation content."),
  untainted: t("servicesCopy.untainted", "This invocation hasn’t read conversation content."),
  egress: {
    blocked_by_conversation:
      t("servicesCopy.egress.blocked_by_conversation", "This chat blocks it from sending data off the device."),
    blocked_by_capability:
      t("servicesCopy.egress.blocked_by_capability", "The service has no permission to send data off this device."),
    allowed: t("servicesCopy.egress.allowed", "The service has permission to send data off this device."),
    not_requested: t("servicesCopy.egress.not_requested", "The service hasn’t asked to send data off this device."),
  },
  outcome: {
    Committed: t("servicesCopy.outcome.Committed", "Service action complete."),
    PendingAuthorization: t("servicesCopy.outcome.PendingAuthorization", "Waiting for approval."),
    PendingNetwork: t("servicesCopy.outcome.PendingNetwork", "Waiting for a connection."),
    PendingReconciliation: t("servicesCopy.outcome.PendingReconciliation", "Checking whether the service action went through."),
  },
  rejected: {
    invalid: t("servicesCopy.rejected.invalid", "That service request was invalid."),
    unsupported: t("servicesCopy.rejected.unsupported", "This version of OM can’t do that yet."),
    unauthorized: t("servicesCopy.rejected.unauthorized", "You don’t have permission to do that here."),
    revoked: t("servicesCopy.rejected.revoked", "That access was withdrawn."),
    expired: t("servicesCopy.rejected.expired", "That request expired."),
    stale_state: t("servicesCopy.rejected.stale_state", "The service state changed. Review the current details."),
    conflict: t("servicesCopy.rejected.conflict", "That conflicts with an earlier change."),
    policy_denied: t("servicesCopy.rejected.policy_denied", "The conversation’s rules don’t allow this action."),
    quota: t("servicesCopy.rejected.quota", "A usage limit was reached."),
    rate_limited: t("servicesCopy.rejected.rate_limited", "Too many attempts. Wait a moment before trying again."),
    integrity_failure: t("servicesCopy.rejected.integrity_failure", "A safety check failed, so this action stopped."),
    unavailable: t("servicesCopy.rejected.unavailable", "This action is unavailable right now."),
    not_found: t("servicesCopy.rejected.not_found", "OM couldn’t find that service request."),
    too_large: t("servicesCopy.rejected.too_large", "The selected content is too large to share."),
    peer_recovering: t("servicesCopy.rejected.peer_recovering", "This person is recovering their account."),
    beacon_too_old: t("servicesCopy.rejected.beacon_too_old", "Update your Beacon first: open Settings, then Your Beacon."),
    not_beacon_owner: t("servicesCopy.rejected.not_beacon_owner", "Only the device you set your Beacon up on can do this."),
  },
  needsAction: {
    authorize_with_device: t("servicesCopy.needsAction.authorize_with_device", "Approve this on another device you already use."),
    confirm_security_change:
      t("servicesCopy.needsAction.confirm_security_change", "Review and confirm the security change to continue."),
    reauthenticate: t("servicesCopy.needsAction.reauthenticate", "Unlock OM again to continue."),
    update_client: t("servicesCopy.needsAction.update_client", "Update OM to continue."),
  },
};

export const communitiesCopy: CommunitiesCopy = {
  place: {
    community: t("communitiesCopy.place.community", "Community"),
    room: t("communitiesCopy.place.room", "Group"),
    publication: t("communitiesCopy.place.publication", "Publication"),
    topic: t("communitiesCopy.place.topic", "Topic"),
  },
  loading: t("communitiesCopy.loading", "Checking for updates…"),
  changing: t("communitiesCopy.changing", "Checking the result of your change…"),
  loadFailed: t("communitiesCopy.loadFailed", "Couldn’t load this page. Try checking again."),
  changeUnknown: t("communitiesCopy.changeUnknown", "Not confirmed. Check for an update first."),
  refresh: t("communitiesCopy.refresh", "Check for updates"),
  close: t("communitiesCopy.close", "Close"),
  outcome: {
    Committed: t("communitiesCopy.outcome.Committed", "Your change is confirmed."),
    PendingAuthorization: t("communitiesCopy.outcome.PendingAuthorization", "Waiting for approval."),
    PendingNetwork: t("communitiesCopy.outcome.PendingNetwork", "Waiting for a connection."),
    PendingReconciliation: t("communitiesCopy.outcome.PendingReconciliation", "Still checking what happened."),
  },
  rejected: {
    invalid: t("communitiesCopy.rejected.invalid", "Couldn’t do that with these details."),
    unsupported: t("communitiesCopy.rejected.unsupported", "This action needs a newer version of the app."),
    unauthorized: t("communitiesCopy.rejected.unauthorized", "You don’t have permission to do this here."),
    revoked: t("communitiesCopy.rejected.revoked", "This invitation or permission was withdrawn."),
    expired: t("communitiesCopy.rejected.expired", "This invitation or request has expired."),
    stale_state: t("communitiesCopy.rejected.stale_state", "The latest information is needed before this can continue."),
    conflict: t("communitiesCopy.rejected.conflict", "Conflicting changes need to be resolved first."),
    policy_denied: t("communitiesCopy.rejected.policy_denied", "The rules here don’t allow this action."),
    quota: t("communitiesCopy.rejected.quota", "There’s no room for this change right now."),
    rate_limited: t("communitiesCopy.rejected.rate_limited", "Too many requests. Check again later."),
    integrity_failure: t("communitiesCopy.rejected.integrity_failure", "Couldn’t verify what’s needed."),
    unavailable: t("communitiesCopy.rejected.unavailable", "This action is unavailable right now."),
    not_found: t("communitiesCopy.rejected.not_found", "This item is no longer available."),
    too_large: t("communitiesCopy.rejected.too_large", "This item exceeds the size limit."),
    peer_recovering: t("communitiesCopy.rejected.peer_recovering", "The other person is recovering their account."),
    beacon_too_old: t("communitiesCopy.rejected.beacon_too_old", "Update your Beacon first: open Settings, then Your Beacon."),
    not_beacon_owner: t("communitiesCopy.rejected.not_beacon_owner", "Only the device you set your Beacon up on can do this."),
  },
  needsAction: {
    authorize_with_device: t("communitiesCopy.needsAction.authorize_with_device", "Use another authorized device to continue."),
    confirm_security_change: t("communitiesCopy.needsAction.confirm_security_change", "Review the security change to continue."),
    reauthenticate: t("communitiesCopy.needsAction.reauthenticate", "Unlock your account to continue."),
    update_client: t("communitiesCopy.needsAction.update_client", "Update the app to continue."),
  },
  action: {
    join_community: t("communitiesCopy.action.join_community", "Join Community"),
    request_community_join: t("communitiesCopy.action.request_community_join", "Request to join Community"),
    join_room: t("communitiesCopy.action.join_room", "Join Group"),
    request_room_join: t("communitiesCopy.action.request_room_join", "Request to join Group"),
    follow: t("communitiesCopy.action.follow", "Follow Publication"),
    unfollow: t("communitiesCopy.action.unfollow", "Unfollow Publication"),
  },
  community: {
    rooms: t("communitiesCopy.community.rooms", "Groups"),
    publications: t("communitiesCopy.community.publications", "Publications"),
    communities: t("communitiesCopy.community.communities", "Linked Communities"),
    noRooms: t("communitiesCopy.community.noRooms", "No Groups to show."),
    noPublications: t("communitiesCopy.community.noPublications", "No Publications to show."),
    affiliation: {
      linked: t("communitiesCopy.community.affiliation.linked", "Linked by both sides"),
      reference: t("communitiesCopy.community.affiliation.reference", "Listed as a reference"),
    },
    delegated: t("communitiesCopy.community.delegated", "This group has given the Community specific permissions."),
  },
  directoryObservation: t("communitiesCopy.directoryObservation", "The directory supplied this name and description."),
  admission: {
    observed: t("communitiesCopy.admission.observed", "The directory supplied these invitation details."),
    boundary: t("communitiesCopy.admission.boundary", "Joining the Community does not join its groups."),
    roomBoundary: t("communitiesCopy.admission.roomBoundary", "This group handles membership separately."),
    review: t("communitiesCopy.admission.review", "Review how to join"),
    reviewTitle: t("communitiesCopy.admission.reviewTitle", "Review admission"),
    membership: {
      community: {
        not_joined: t("communitiesCopy.admission.membership.community.not_joined", "You haven’t joined this Community."),
        pending: t("communitiesCopy.admission.membership.community.pending", "Your Community membership is pending."),
        joined: t("communitiesCopy.admission.membership.community.joined", "You’re a member of this Community."),
        denied: t("communitiesCopy.admission.membership.community.denied", "You can’t join this Community right now."),
      },
      room: {
        not_joined: t("communitiesCopy.admission.membership.room.not_joined", "You haven’t joined this group."),
        pending: t("communitiesCopy.admission.membership.room.pending", "Your group membership is pending."),
        joined: t("communitiesCopy.admission.membership.room.joined", "You’re a member of this group."),
        denied: t("communitiesCopy.admission.membership.room.denied", "You can’t join this group right now."),
      },
    },
    approval: t("communitiesCopy.admission.approval", "This invitation requires approval."),
    noApproval: t("communitiesCopy.admission.noApproval", "This invitation doesn’t require a separate approval."),
    useLabel: t("communitiesCopy.admission.useLabel", "Invitation uses"),
    uses: {
      one_time: t("communitiesCopy.admission.uses.one_time", "One use"),
      limited: t("communitiesCopy.admission.uses.limited", "Limited uses"),
      reusable: t("communitiesCopy.admission.uses.reusable", "Reusable"),
    },
    expires: t("communitiesCopy.admission.expires", "Invitation expires"),
    grants: t("communitiesCopy.admission.grants", "Permissions this invitation offers"),
    noGrants: t("communitiesCopy.admission.noGrants", "No permissions listed."),
    evidence: {
      community_membership: (community) => createElement(Fragment, null, "This group checks membership in ", community, " when you ask to join."),
      community_role: (community, role) => createElement(Fragment, null, "This group checks for the ", role, " role in ", community, " when you ask to join."),
    },
  },
  authority: {
    heading: t("communitiesCopy.authority.heading", "Roles and restrictions"),
    roles: t("communitiesCopy.authority.roles", "Assigned roles"),
    noRoles: t("communitiesCopy.authority.noRoles", "No roles assigned."),
    permissions: t("communitiesCopy.authority.permissions", "Why can they do this?"),
    restrictions: t("communitiesCopy.authority.restrictions", "Restrictions"),
    answer: {
      allowed: t("communitiesCopy.authority.answer.allowed", "Allowed"),
      restricted: t("communitiesCopy.authority.answer.restricted", "Blocked by a restriction"),
      not_granted: t("communitiesCopy.authority.answer.not_granted", "Permission hasn’t been granted"),
    },
    source: {
      direct: () => t("communitiesCopy.authority.source.direct", "Granted directly here"),
      governance: () => t("communitiesCopy.authority.source.governance", "Granted by the rules here"),
      role: (name) => createElement(Fragment, null, "Granted by the ", name, " role"),
      delegated: (name) => createElement(Fragment, null, "Granted through this group’s agreement with ", name),
    },
    restriction: {
      active: t("communitiesCopy.authority.restriction.active", "In effect until its lift is confirmed."),
      pending: t("communitiesCopy.authority.restriction.pending", "Waiting for the restriction to be confirmed."),
      lifted: t("communitiesCopy.authority.restriction.lifted", "The lift has been confirmed."),
    },
    intendedEnd: t("communitiesCopy.authority.intendedEnd", "Planned end"),
  },
  governance: {
    notice: {
      orphaned: t("communitiesCopy.governance.notice.orphaned", "Approvals are paused: no one can give them."),
      conflict: t("communitiesCopy.governance.notice.conflict", "Approvals are paused while decisions conflict."),
    },
    recovery: t("communitiesCopy.governance.recovery", "Everything else carries on."),
    fork: t("communitiesCopy.governance.fork", "If approvers can’t resolve it, members can start a successor. Joining it is your choice."),
    openSuccessor: (name) => createElement(Fragment, null, "Open successor ", name),
  },
  room: {
    mode: { chat: t("communitiesCopy.room.mode.chat", "Group chat"), forum: t("communitiesCopy.room.mode.forum", "Forum group"), announcement: t("communitiesCopy.room.mode.announcement", "Announcement group") },
    forum: t("communitiesCopy.room.forum", "Topics share this group’s members."),
    announcement: t("communitiesCopy.room.announcement", "Announcements only. See your permissions."),
    participation: t("communitiesCopy.room.participation", "Your permissions in this group"),
    topics: t("communitiesCopy.room.topics", "Topics"),
    noTopics: t("communitiesCopy.room.noTopics", "No topics to show."),
    topicStatus: { open: t("communitiesCopy.room.topicStatus.open", "Open"), resolved: t("communitiesCopy.room.topicStatus.resolved", "Resolved"), archived: t("communitiesCopy.room.topicStatus.archived", "Archived") },
    backToRoom: (name) => createElement(Fragment, null, "Back to ", name),
  },
  publication: {
    publicFeed: t("communitiesCopy.publication.publicFeed", "Public feed with posts signed by the publisher."),
    provenance: {
      confirmed: t("communitiesCopy.publication.provenance.confirmed", "Posts were checked against this Publication’s publisher."),
      checking: t("communitiesCopy.publication.provenance.checking", "Publisher details are still being checked."),
      conflict: t("communitiesCopy.publication.provenance.conflict", "Conflicting publisher changes are unresolved."),
    },
    following: t("communitiesCopy.publication.following", "Following"),
    notFollowing: t("communitiesCopy.publication.notFollowing", "You aren’t following this Publication."),
    followBoundary: t("communitiesCopy.publication.followBoundary", "Following saves the feed. It isn’t joining."),
    discussion: t("communitiesCopy.publication.discussion", "Discussion group"),
    discussionBoundary: t("communitiesCopy.publication.discussionBoundary", "The discussion group has its own members and rules."),
    noPosts: t("communitiesCopy.publication.noPosts", "No posts to show."),
    edited: t("communitiesCopy.publication.edited", "Edited by the publisher"),
    retracted: t("communitiesCopy.publication.retracted", "The publisher retracted this post."),
    copiesRemain: t("communitiesCopy.publication.copiesRemain", "Copies of this public post may still exist elsewhere."),
    richText: conversationCopy.richText,
  },
  formatTime: (atMs) => serviceTime.format(atMs),
};

export const pluginsCopy: PluginsCopy = {
  heading: t("pluginsCopy.heading", "Plugin settings"),
  loading: t("pluginsCopy.loading", "Checking plugin settings…"),
  changing: t("pluginsCopy.changing", "Waiting for OM to confirm the change…"),
  loadFailed: t("pluginsCopy.loadFailed", "Couldn’t check plugin settings."),
  changeUnknown: t("pluginsCopy.changeUnknown", "Not confirmed. Check the settings before retrying."),
  refresh: t("pluginsCopy.refresh", "Check again"),
  close: t("pluginsCopy.close", "Close"),
  empty: t("pluginsCopy.empty", "This plugin isn’t installed."),
  publisher: t("pluginsCopy.publisher", "Publisher"),
  version: t("pluginsCopy.version", "Version"),
  requested: t("pluginsCopy.requested", "Requested permissions"),
  granted: t("pluginsCopy.granted", "Granted"),
  disabled: t("pluginsCopy.disabled", "Disabled"),
  approvalRequired: t("pluginsCopy.approvalRequired", "This permission stays off until you approve it."),
  beyondCeiling: t("pluginsCopy.beyondCeiling", "New in this version. Off until you approve it."),
  noCapabilities: t("pluginsCopy.noCapabilities", "No permissions requested."),
  requestedOrigins: t("pluginsCopy.requestedOrigins", "Requested websites"),
  readDoesNotAllowEgress: t("pluginsCopy.readDoesNotAllowEgress", "Reading never allows sending. Websites and other services each need permission."),
  tainted: t("pluginsCopy.tainted", "This plugin has read chat content."),
  egress: {
    blocked: t("pluginsCopy.egress.blocked", "Blocked from sending data off this device."),
    policy_authorized: t("pluginsCopy.egress.policy_authorized", "This chat’s settings allow this plugin to send data off this device."),
    one_shot_selected: t("pluginsCopy.egress.one_shot_selected", "Allowed once: your selection, to the place you confirmed."),
    export_authorized: t("pluginsCopy.egress.export_authorized", "This chat has separately approved ongoing sharing outside this device."),
  },
  conversationPolicy: {
    one_to_one: t("pluginsCopy.conversationPolicy.one_to_one", "Sharing out needs both people’s permission, except a one-time share you confirm."),
    room: t("pluginsCopy.conversationPolicy.room", "Sharing out needs permission in chat settings, except a one-time share you confirm."),
  },
  runtime: {
    active: t("pluginsCopy.runtime.active", "Installed on this device"),
    isolation_unavailable: t("pluginsCopy.runtime.isolation_unavailable", "Off here: content plugins can’t run separately from OM."),
    revoked: t("pluginsCopy.runtime.revoked", "Plugin access revoked"),
  },
  capability: {
    "ui.composer_action": t("pluginsCopy.capability.ui.composer_action", "Add an action where you type messages"),
    "ui.message_action": t("pluginsCopy.capability.ui.message_action", "Add an action to a message menu"),
    "ui.panel": t("pluginsCopy.capability.ui.panel", "Show a plugin panel"),
    "ui.settings_page": t("pluginsCopy.capability.ui.settings_page", "Show plugin settings"),
    "content.read_selected": t("pluginsCopy.capability.content.read_selected", "Read the text of messages you select"),
    "content.read_current_conversation": t("pluginsCopy.capability.content.read_current_conversation", "Read the text of messages in the current chat"),
    "content.search_local_scope": t("pluginsCopy.capability.content.search_local_scope", "Search and read the text of messages in the approved scope on this device"),
    "content.read_attachment_selected": t("pluginsCopy.capability.content.read_attachment_selected", "Read the contents of attachments you select"),
    "compose.insert": t("pluginsCopy.capability.compose.insert", "Add text to a draft"),
    "compose.create_draft": t("pluginsCopy.capability.compose.create_draft", "Create drafts"),
    "conversation.send_message": t("pluginsCopy.capability.conversation.send_message", "Send messages with your approval. You confirm every send."),
    "conversation.set_reaction": t("pluginsCopy.capability.conversation.set_reaction", "React to messages"),
    "conversation.open": t("pluginsCopy.capability.conversation.open", "Open a chat"),
    "net.fetch_origin_scoped": t("pluginsCopy.capability.net.fetch_origin_scoped", "Connect to approved websites"),
    "storage.plugin_private": t("pluginsCopy.capability.storage.plugin_private", "Save its own data on this device"),
    "notifications.plugin_local": t("pluginsCopy.capability.notifications.plugin_local", "Show notifications on this device"),
    "service.invoke": t("pluginsCopy.capability.service.invoke", "Send requests to an approved service"),
  },
  review: { install: t("pluginsCopy.review.install", "Review install"), update: t("pluginsCopy.review.update", "Review update"), confirm_send: t("pluginsCopy.review.confirm_send", "Review message") },
  reviewGrant: (capability) => t("pluginsCopy.reviewGrant", "Review “{capability}”", { capability }),
  grantScope: t("pluginsCopy.grantScope", "Applies to"),
  title: {
    install: t("pluginsCopy.title.install", "Review plugin install"),
    update: t("pluginsCopy.title.update", "Review plugin update"),
    approve: t("pluginsCopy.title.approve", "Approve a plugin permission?"),
    revoke: t("pluginsCopy.title.revoke", "Revoke plugin access?"),
    remove: t("pluginsCopy.title.remove", "Remove this plugin?"),
    confirm_send: t("pluginsCopy.title.confirm_send", "Send this message?"),
  },
  action: {
    install: t("pluginsCopy.action.install", "Install plugin"),
    update: t("pluginsCopy.action.update", "Update plugin"),
    approve: t("pluginsCopy.action.approve", "Approve permission"),
    revoke: t("pluginsCopy.action.revoke", "Revoke access"),
    remove: t("pluginsCopy.action.remove", "Remove plugin"),
    confirm_send: t("pluginsCopy.action.confirm_send", "Send message"),
    cancel_send: t("pluginsCopy.action.cancel_send", "Cancel send"),
  },
  consequence: {
    install: t("pluginsCopy.consequence.install", "Permissions marked Disabled stay off until you approve them."),
    update: t("pluginsCopy.consequence.update", "Permissions marked Disabled stay off if you update."),
    confirm_send: t("pluginsCopy.consequence.confirm_send", "Check who gets it and what. You confirm every send."),
    revoke: t("pluginsCopy.consequence.revoke", "Ends its permissions. Recipients may keep shared data."),
    remove: t("pluginsCopy.consequence.remove", "Removes it and its access here. Recipients may keep shared data."),
  },
  destination: t("pluginsCopy.destination", "To"),
  message: t("pluginsCopy.message", "Message"),
  pluginControls: t("pluginsCopy.pluginControls", "Controls provided by the plugin"),
  pluginInput: t("pluginsCopy.pluginInput", "Plugin text field"),
  pluginButton: t("pluginsCopy.pluginButton", "Plugin action"),
  pluginSubmit: t("pluginsCopy.pluginSubmit", "Submit to plugin"),
  pluginControlUnavailable: t("pluginsCopy.pluginControlUnavailable", "The plugin hasn’t provided an action for this control."),
  outcome: {
    Committed: t("pluginsCopy.outcome.Committed", "Done."),
    PendingAuthorization: t("pluginsCopy.outcome.PendingAuthorization", "This change is waiting for approval."),
    PendingNetwork: t("pluginsCopy.outcome.PendingNetwork", "This change is waiting for a connection."),
    PendingReconciliation: t("pluginsCopy.outcome.PendingReconciliation", "OM is still checking whether this change went through."),
  },
  needsAction: {
    authorize_with_device: t("pluginsCopy.needsAction.authorize_with_device", "Use an authorized device to continue."),
    confirm_security_change: t("pluginsCopy.needsAction.confirm_security_change", "Review and confirm the change to continue."),
    reauthenticate: t("pluginsCopy.needsAction.reauthenticate", "Unlock OM again to continue."),
    update_client: t("pluginsCopy.needsAction.update_client", "Update OM to continue."),
  },
  errors: {
    1: t("pluginsCopy.errors.1", "OM couldn’t understand the plugin’s request."),
    2: t("pluginsCopy.errors.2", "It asked for a permission OM doesn’t know."),
    3: t("pluginsCopy.errors.3", "The plugin hasn’t been given this permission."),
    4: t("pluginsCopy.errors.4", "The plugin’s permission has expired."),
    5: t("pluginsCopy.errors.5", "Sharing rules blocked it from sending chat content."),
    6: t("pluginsCopy.errors.6", "OM needs your confirmation before the plugin can send this message."),
    7: t("pluginsCopy.errors.7", "Both people in this chat need to allow the plugin to share chat content off this device."),
    8: t("pluginsCopy.errors.8", "OM couldn’t verify where the plugin’s request came from."),
    9: t("pluginsCopy.errors.9", "The plugin reached a resource limit."),
    10: t("pluginsCopy.errors.10", "OM’s current settings blocked this plugin action."),
    11: t("pluginsCopy.errors.11", "OM couldn’t authorize this plugin version."),
    12: t("pluginsCopy.errors.12", "OM couldn’t show the controls this plugin provided."),
  },
};

/** Addresses like name@example.org (ADR-0290). */
const ADDRESS_INVALID: Readonly<Record<AddressErrorCode, string>> = {
  empty: t("ADDRESS_INVALID.empty", "Type an address first."),
  no_domain: t("ADDRESS_INVALID.no_domain", "An address has two parts, like name@example.org."),
  name_too_long: t("ADDRESS_INVALID.name_too_long", "That name is too long. Names can be up to 32 characters."),
  name_character: t("ADDRESS_INVALID.name_character", "Names can use letters, numbers, dots, dashes and underscores."),
  name_shape: t("ADDRESS_INVALID.name_shape", "No dot, dash or underscore at the ends or twice in a row."),
  mixed_script: t("ADDRESS_INVALID.mixed_script", "Mixed alphabets make look-alike names."),
  domain_shape: t("ADDRESS_INVALID.domain_shape", "The part after @ is not a web address."),
  domain_not_ascii: t("ADDRESS_INVALID.domain_not_ascii", "Use plain letters after @ (xn-- for other alphabets)."),
};
export const discoveryCopy: DiscoveryCopy = {
  find: {
    heading: t("discoveryCopy.find.heading", "Find someone by their address"),
    label: t("discoveryCopy.find.label", "Their address"),
    placeholder: t("discoveryCopy.find.placeholder", "name@example.org"),
    privacy: t("discoveryCopy.find.privacy", "That site sees your internet address, not who you are. They hear nothing until you ask."),
    search: t("discoveryCopy.find.search", "Look up"),
    searching: t("discoveryCopy.find.searching", "Looking them up…"),
    invalid: ADDRESS_INVALID,
    notFound: t("discoveryCopy.find.notFound", "No one has that address."),
    unreachable: t("discoveryCopy.find.unreachable", "Couldn’t reach that address. Check it."),
    ownAddress: t("discoveryCopy.find.ownAddress", "That is your own address."),
    failed: t("discoveryCopy.find.failed", "That did not work. Try again."),
    resultLabel: t("discoveryCopy.find.resultLabel", "Who answered"),
    labelNote: t("discoveryCopy.find.labelNote", "This is the name they gave themselves. OM has not checked it."),
    keyChanged: t("discoveryCopy.find.keyChanged", "Its key changed. If unexpected, check with them another way first."),
    looksLike: (a) => t("discoveryCopy.find.looksLike", "This looks like {a}, which you wrote to before, but it is a different address.", { a }),
    send: t("discoveryCopy.find.send", "Send request"),
    sent: t("discoveryCopy.find.sent", "Request on its way! They’ll see it next time they open OM"),
    queued: t("discoveryCopy.find.queued", "Request saved. It will be sent when you are back online."),
    rejected: { conflict: t("discoveryCopy.find.rejected.conflict", "You already asked this person."), expired: t("discoveryCopy.find.rejected.expired", "That lookup is too old. Look the address up again."), not_found: t("discoveryCopy.find.rejected.not_found", "That lookup is gone. Look the address up again.") },
  },
  mine: {
    heading: t("discoveryCopy.mine.heading", "Your address"),
    body: t("discoveryCopy.mine.body", "Anyone with your address can send a request; you decide. Take it down any time."),
    nameLabel: t("discoveryCopy.mine.nameLabel", "Pick a name"),
    publish: t("discoveryCopy.mine.publish", "Publish address"),
    addressLabel: t("discoveryCopy.mine.addressLabel", "Your address"),
    copy: t("discoveryCopy.mine.copy", "Copy"),
    copied: t("discoveryCopy.mine.copied", "Copied."),
    copyFailed: t("discoveryCopy.mine.copyFailed", "Could not copy. Select the address and copy it yourself."),
    wellKnownHelp: (d) => t("discoveryCopy.mine.wellKnownHelp", "For this address to work, {d} has to serve this text at /.well-known/om:", { d }),
    unpublish: t("discoveryCopy.mine.unpublish", "Take down"),
    unpublishConfirm: t("discoveryCopy.mine.unpublishConfirm", "Take down for good"),
    queued: t("discoveryCopy.mine.queued", "Saved. It goes out when you’re online."),
    failed: t("discoveryCopy.mine.failed", "That did not work. Try again."),
    rejected: { conflict: t("discoveryCopy.mine.rejected.conflict", "You already have that address."), quota: t("discoveryCopy.mine.rejected.quota", "You can have up to 4 addresses."), unavailable: t("discoveryCopy.mine.rejected.unavailable", "Finish setting up first."), stale_state: t("discoveryCopy.mine.rejected.stale_state", "Finish setting up this identity first.") },
    invalid: ADDRESS_INVALID,
  },
};

/**
 * The invitee's join screen (ADR-0354). No Cloudflare, GitHub, Beacon, relay or "delivery service" here: the one line behind the
 * info icon says what the inviter's side can see, in plain words (ADR-0130 rule 2 names the account only on the sign-in page).
 */
export const joinInviteCopy = {
  heading: (name: string | null): string => (name === null ? t("joinInviteCopy.heading", "You\u2019re invited") : t("joinInviteCopy.heading.2", "{name} invited you", { name })),
  /** Setup opened from a group link (ADR-0373): the link names nobody, so say what comes after setup. */
  groupHeading: t("joinInviteCopy.groupHeading", "You\u2019re invited to a group. Set up, then ask to join"),
  nameLabel: t("joinInviteCopy.nameLabel", "Your name"),
  namePlaceholder: t("joinInviteCopy.namePlaceholder", "Your name"),
  nameMissing: t("joinInviteCopy.nameMissing", "Type the name your friend should see."),
  nameTooLong: (max: number): string => t("joinInviteCopy.nameTooLong", "Please use at most {max} characters.", { max: String(max) }),
  join: t("joinInviteCopy.join", "Join"),
  infoLabel: t("joinInviteCopy.infoLabel", "What can they see?"),
  info: [
    t("joinInviteCopy.info.0", "Until you finish setting up, messages go through your friend\u2019s delivery service. It sees who and when, never what you write."),
    t("joinInviteCopy.info.1", "Finishing takes a minute and moves it all to yours."),
  ],
  otherDevice: t("joinInviteCopy.otherDevice", "Already use OM on another device?"),
  useExisting: t("joinInviteCopy.useExisting", "Use my existing OM"),
  joiningLabel: t("joinInviteCopy.joiningLabel", "Joining"),
  joiningLines: (name: string | null): readonly string[] => [name === null ? t("joinInviteCopy.joiningLines.0", "Saying hi") : t("joinInviteCopy.joiningLines.0.2", "Saying hi to {name}", { name }), t("joinInviteCopy.joiningLines.1", "Making your keys"), t("joinInviteCopy.joiningLines.2", "Almost there")],
  full: (name: string | null): string => t("joinInviteCopy.full", "This invite can’t add anyone now. Ask {value} for a new one.", { value: name ?? t("joinInviteCopy.full.2", "your friend") }),
  normalSetup: t("joinInviteCopy.normalSetup", "Set up on my own instead"),
  failed: t("joinInviteCopy.failed", "That didn\u2019t work. Check your connection."),
  retry: t("joinInviteCopy.retry", "Try again"),
} as const;

/** Joining through a group link before setting up, on the sharer's delivery service (ADR-0453). The name is the group's. */
export const joinGroupCopy = {
  ...joinInviteCopy,
  heading: (group: string | null): string => (group === null ? t("joinGroupCopy.heading", "You\u2019re invited to a group") : t("joinGroupCopy.heading.2", "Join {group}", { group })),
  nameMissing: t("joinGroupCopy.nameMissing", "Type the name the group should see."),
  info: [
    t("joinGroupCopy.info.0", "Until you finish setting up, messages go through the delivery service of whoever shared this link. It sees who and when, never what you write."),
    t("joinGroupCopy.info.1", "Finishing takes a minute and moves it all to yours."),
  ],
  joiningLines: (): readonly string[] => [t("joinGroupCopy.joiningLines.0", "Getting you ready"), t("joinGroupCopy.joiningLines.1", "Making your keys"), t("joinGroupCopy.joiningLines.2", "Almost there")],
  full: (): string => t("joinGroupCopy.full", "This link can\u2019t add anyone new right now. You can still join after setting up."),
};

/** "What is a Beacon?" under the setup heading, for everyone who reaches setup (ADR-0376). Plain enough for a child, and true. */
export const beaconExplainerCopy: BeaconExplainerCopy = {
  open: t("beaconExplainerCopy.open", "What is a Beacon?"),
  heading: t("beaconExplainerCopy.heading", "What is a Beacon?"),
  close: t("beaconExplainerCopy.close", "Close"),
  picture: t("beaconExplainerCopy.picture", "Your own mailbox, with your key"),
  lines: [
    t("beaconExplainerCopy.lines.0", "Phones aren\u2019t always on, so something holds your letters until you pick them up. That\u2019s your Beacon."),
    t("beaconExplainerCopy.lines.1", "Most apps send everyone\u2019s mail through one company. OM gives you your own mailbox."),
    t("beaconExplainerCopy.lines.2", "Friends drop in locked letters. Only your devices have the key."),
    t("beaconExplainerCopy.lines.3", "It\u2019s in your free Cloudflare account. We don\u2019t own it or have a key."),
    t("beaconExplainerCopy.lines.4", "Cloudflare runs it, so it can see when letters move, their size and origin, and maybe who writes to whom. It can\u2019t read them."),
  ],
  link: t("beaconExplainerCopy.link", "How OM works"),
  url: https("github.com/lonunjie/om/blob/main/docs/HOW_OM_WORKS.md"),
  opensNewTab: t("beaconExplainerCopy.opensNewTab", "(opens in a new tab)"),
};

/** The gentle bar a guest sees after an hour, and what replaces the writing box after a day (reading always works). */
export const guestCopy = {
  bar: t("guestCopy.bar", "Almost there, finish setup in a minute"),
  waits: t("guestCopy.waits", "Sending waits until you finish setting up. Reading still works."),
  /** The inviter's service said this guest place ends (R-266). `date` is the day new messages stop reaching this person. */
  closing: (date: string): string => t("guestCopy.closing", "Finish setting up by {date}. After that, new messages can’t reach you.", { date }),
  closed: t("guestCopy.closed", "New messages can\u2019t reach you until you finish setting up"),
  start: t("guestCopy.start", "Continue with Google or Apple"),
  later: t("guestCopy.later", "Not now"),
} as const;

/** Settings > Message delivery: the people using your Beacon as a first home (ADR-0354). A Beacon knows no names. */
export const guestsListCopy = {
  heading: t("guestsListCopy.heading", "People using your Beacon"),
  intro: t("guestsListCopy.intro", "Friends you invited, until they set up their own. Your Beacon sees who and when, never what."),
  none: t("guestsListCopy.none", "Nobody right now."),
  loadFailed: t("guestsListCopy.loadFailed", "Couldn't ask your Beacon. Try again soon."),
  joined: (when: string): string => t("guestsListCopy.joined", "Joined {when}", { when }),
  state: { live: t("guestsListCopy.state.live", "Using it now"), removed: t("guestsListCopy.state.removed", "Removed"), expired: t("guestsListCopy.state.expired", "Ended by itself") },
  remove: t("guestsListCopy.remove", "Remove"),
  removeLabel: (when: string): string => t("guestsListCopy.removeLabel", "Remove the guest who joined {when}", { when }),
  removeNote: t("guestsListCopy.removeNote", "They can still read, but can\u2019t start anything new here."),
  removeFailed: t("guestsListCopy.removeFailed", "That did not work. Try again."),
} as const;

/** The one early ask for notifications in first run (ADR-UIUX-0019 amendment): one big button, asked again at most once a week. */
export const alertsAskCopy = {
  heading: t("alertsAskCopy.heading", "Never miss a hi"),
  ask: t("alertsAskCopy.ask", "Hear about new messages, even when OM is closed"),
  yes: t("alertsAskCopy.yes", "Turn on notifications"),
  no: t("alertsAskCopy.no", "Not now"),
  install: t("alertsAskCopy.install", "On iPhone or iPad, first add OM to your Home Screen (Share, then Add to Home Screen)"),
  gotIt: t("alertsAskCopy.gotIt", "Got it"),
  label: t("alertsAskCopy.label", "Notifications"),
} as const;

/** OM's alerts at the top of the chat list (ADR-0359). One line each and no full stop; the rest sits behind the info button. */
export const systemAlertsCopy = {
  label: t("systemAlertsCopy.label", "From OM"),
  more: t("systemAlertsCopy.more", "More about this"),
  later: t("systemAlertsCopy.later", "Not now"),
  joinLine: (n: number, group: string) => (n === 1 ? t("systemAlertsCopy.joinLine", "Someone is waiting to join {group}", { group }) : t("systemAlertsCopy.joinLine.2", "{n} people are waiting to join your groups", { n: String(n) })),
  joinMore: t("systemAlertsCopy.joinMore", "An admin lets each new person into this group"),
  joinDeviceLine: (group: string) => t("systemAlertsCopy.joinDeviceLine", "A new device is waiting to join {group}", { group }),
  joinDeviceMore: t("systemAlertsCopy.joinDeviceMore", "In this group, an admin approves each new device"),
  joinAction: t("systemAlertsCopy.joinAction", "Review"),
  updateLine: t("systemAlertsCopy.updateLine", "Beacon update is ready"),
  updateAction: t("systemAlertsCopy.updateAction", "Update"),
  repairLine: t("systemAlertsCopy.repairLine", "Your Beacon isn't answering"),
  repairAction: t("systemAlertsCopy.repairAction", "Repair"),
  busyLine: t("systemAlertsCopy.busyLine", "Your Beacon is unusually busy"),
  busyBody: t("systemAlertsCopy.busyBody", "Today's free use may not last. It could be your chats or unwanted requests. If it keeps happening, move to another Beacon; today's use isn't returned."),
  busyWait: (resetsAt: number) => t("systemAlertsCopy.busyWait", "If it runs out, new messages wait with the sender until {value}, then arrive.", { value: new Date(resetsAt * 1000).toLocaleTimeString(timeLocale(), { hour: "numeric", minute: "2-digit" }) }),
  busyAction: t("systemAlertsCopy.busyAction", "Move"),
  busyBlock: t("systemAlertsCopy.busyBlock", "Block them before adding it, on every device, and leave shared groups or remove them. If already added, they may have its address."),
  spentLine: t("systemAlertsCopy.spentLine", "Today's free use has probably run out"),
  spentBody: (resetsAt: number) => t("systemAlertsCopy.spentBody", "Your Beacon was nearly out of free use and isn't answering. It restarts at {value}; your messages wait here until then.", { value: new Date(resetsAt * 1000).toLocaleTimeString(timeLocale(), { hour: "numeric", minute: "2-digit" }) }),
} as const;

/** Message requests from people who were not sent an invite (ADR-0360). */
export const requestsCopy = {
  title: t("requestsCopy.title", "Message requests"),
  row: (n: number) => (n === 0 ? t("requestsCopy.row", "Message requests") : t("requestsCopy.row.2", "Message requests ({n})", { n: String(n) })),
  dropping: t("requestsCopy.dropping", "Many strangers are asking. People you invited can still reach you"),
  none: t("requestsCopy.none", "No new requests, you’re all caught up"),
  ignored: (n: number) => t("requestsCopy.ignored", "Ignored ({n})", { n: String(n) }),
  showAgain: t("requestsCopy.showAgain", "Show again"),
  blockedName: (name: string) => t("requestsCopy.blockedName", "Blocked {name}", { name }),
  blocked: (n: number) => t("requestsCopy.blocked", "Blocked ({n})", { n: String(n) }),
  unblock: t("requestsCopy.unblock", "Unblock"),
} as const;

/** When the service that carries messages cannot be reached. Calm, no blame, nothing to do. */
export const beaconDownCopy = { waiting: t("beaconDownCopy.waiting", "Messages are waiting to send. OM keeps trying.") } as const;

const freeUseClock = (seconds: number): string => new Date(seconds * 1000).toLocaleTimeString(timeLocale(), { hour: "numeric", minute: "2-digit" });

/** Settings > Your Beacon: today's share of the Beacon's free daily allowance (ADR-0356). One-line text has no full stop. */
export const freeUseCopy: FreeUseCopy = {
  heading: t("freeUseCopy.heading", "Today's use"),
  today: (percent, cloudflare) => (cloudflare ? t("freeUseCopy.today", "Free Cloudflare account: {percent}% of today's limit used", { percent: String(percent) }) : t("freeUseCopy.today.2", "{percent}% of your Beacon's daily limit used", { percent: String(percent) })),
  loading: t("freeUseCopy.loading", "Checking today's use"),
  readFailed: t("freeUseCopy.readFailed", "Couldn't check today's use"),
  retry: t("freeUseCopy.retry", "Try again"),
  metric: { requests: t("freeUseCopy.metric.requests", "Requests to your Beacon"), storage: t("freeUseCopy.metric.storage", "Work inside your Beacon"), rows: t("freeUseCopy.metric.rows", "Changes your Beacon saved"), stored: t("freeUseCopy.metric.stored", "Stored on your Beacon") },
  storedOf: (used, ceiling) => t("freeUseCopy.storedOf", "{used} of {ceiling}", { used, ceiling }),
  storedNote: t("freeUseCopy.storedNote", "This doesn't reset daily"),
  ofCeiling: (used, ceiling) => t("freeUseCopy.ofCeiling", "{used} of {ceiling} free", { used, ceiling }),
  startsAgain: (resetsAt) => t("freeUseCopy.startsAgain", "Starts again at {resetsAt}", { resetsAt: freeUseClock(resetsAt) }),
  counted: t("freeUseCopy.counted", "Your Beacon counts this itself, so it can run a little behind"),
  nearTitle: t("freeUseCopy.nearTitle", "Close to today's limit"),
  nearBody: (resetsAt) => t("freeUseCopy.nearBody", "Resets at {resetsAt}. If it runs low, photos and files wait first, then new messages.", { resetsAt: freeUseClock(resetsAt) }),
  uploadsTitle: t("freeUseCopy.uploadsTitle", "Photos and files are waiting"),
  uploadsBody: (resetsAt) => t("freeUseCopy.uploadsBody", "Held until {resetsAt} so messages keep arriving.", { resetsAt: freeUseClock(resetsAt) }),
  fullTitle: t("freeUseCopy.fullTitle", "New messages are waiting"),
  fullBody: (resetsAt) => t("freeUseCopy.fullBody", "New messages to you and your guests wait with senders until {resetsAt}, then arrive. You can still read everything already here.", { resetsAt: freeUseClock(resetsAt) }),
  storedNearTitle: t("freeUseCopy.storedNearTitle", "Your Beacon is nearly out of space"),
  storedNearBody: t("freeUseCopy.storedNearBody", "Open OM on your devices to make room. Messages keep arriving."),
  storedFullTitle: t("freeUseCopy.storedFullTitle", "Your Beacon is out of space"),
  storedFullBody: t("freeUseCopy.storedFullBody", "Open OM on your devices to make room. Messages wait with senders."),
};

const setupSignIn = onboardingCopy.relay.cloudflare.signIn;
/**
 * Settings > Your Beacon: the update card (ADR-0358). It reuses the setup sign-in's words where they stay true, and keeps the
 * account-wide permission and the pass-through line behind the info button (ADR-0130 rule 2, ADR-0353 decision 8).
 */
export const beaconUpdateCopy: BeaconUpdateCopy = {
  heading: t("beaconUpdateCopy.heading", "A new version is ready"),
  body: t("beaconUpdateCopy.body", "Your chats and settings stay as they are"),
  done: t("beaconUpdateCopy.done", "Your Beacon is up to date"),
  working: t("beaconUpdateCopy.working", "Updating your Beacon"),
  signIn: {
    ...setupSignIn,
    heading: t("beaconUpdateCopy.signIn.heading", "Update your Beacon"),
    start: t("beaconUpdateCopy.signIn.start", "Update your Beacon"),
    line: t("beaconUpdateCopy.signIn.line", "Sign in once. It takes a minute"),
    intro: t("beaconUpdateCopy.signIn.intro", "OM checks the new version is signed, then installs it in your Cloudflare account. It may pause for a few seconds. Nobody independent has checked it yet."),
    permission: t("beaconUpdateCopy.signIn.permission", "While it updates, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. OM changes only your Beacon, then gives the permission back. Cloudflare talks only to OM's website, so the update passes through it; nothing is kept."),
    account: t("beaconUpdateCopy.signIn.account", "Use the account you set up your Beacon with"),
    steps: { ...setupSignIn.steps, deploying: t("beaconUpdateCopy.signIn.steps.deploying", "Updating your Beacon. This part takes a minute"), checking: t("beaconUpdateCopy.signIn.steps.checking", "Checking that it works") },
    notAnswering: t("beaconUpdateCopy.signIn.notAnswering", "Almost done. OM keeps checking that the new version answers."),
    failed: {
      ...setupSignIn.failed,
      declined: t("beaconUpdateCopy.signIn.failed.declined", "You didn't allow it. Your Beacon works as before."),
      refused: t("beaconUpdateCopy.signIn.failed.refused", "The sign-in turned OM down. That's on us. Your Beacon works as before."),
      sign_in: t("beaconUpdateCopy.signIn.failed.sign_in", "Sign-in didn't finish. Nothing changed; try again soon."),
      blocked: t("beaconUpdateCopy.signIn.failed.blocked", "This browser couldn't finish. Your Beacon works as before."),
      release: t("beaconUpdateCopy.signIn.failed.release", "Couldn't check the new version is signed, so nothing changed. Try later."),
      no_account: t("beaconUpdateCopy.signIn.failed.no_account", "That isn't your Beacon's account. Sign in with the one you set it up with."),
      cannot_update: t("beaconUpdateCopy.signIn.failed.cannot_update", "Can't update from here now. Your Beacon works as before."),
      deploy: t("beaconUpdateCopy.signIn.failed.deploy", "Update didn't finish. Your Beacon works as before; try again soon."),
    },
  },
};

/** Settings > Your Beacon while an up-to-date Beacon has no help for calls (ADR-0381). */
export const beaconCallsCopy: BeaconUpdateCopy = {
  heading: t("beaconCallsCopy.heading", "Help for calls"),
  body: t("beaconCallsCopy.body", "Group calls with more than 4 devices, on more networks, using your free Cloudflare account"),
  done: t("beaconCallsCopy.done", "Help for calls is on"),
  working: t("beaconCallsCopy.working", "Turning on help for calls"),
  signIn: {
    ...beaconUpdateCopy.signIn,
    heading: t("beaconCallsCopy.signIn.heading", "Turn on help for calls"),
    start: t("beaconCallsCopy.signIn.start", "Turn on help for calls"),
    intro: t("beaconCallsCopy.signIn.intro", "OM sets up call help in your Cloudflare account and puts its keys on your Beacon. The keys pass through OM's website, which keeps nothing. In direct calls, Cloudflare sees your internet address and when you call."),
    permission: t("beaconCallsCopy.signIn.permission", "While it does this, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. OM changes only your Beacon, then gives the permission back. Cloudflare talks only to OM's website, so this passes through it; nothing is kept."),
    steps: { ...beaconUpdateCopy.signIn.steps, deploying: t("beaconCallsCopy.signIn.steps.deploying", "Turning on help for calls. This part takes a minute") },
    notAnswering: t("beaconCallsCopy.signIn.notAnswering", "Almost done. OM keeps checking that help for calls is on."),
    failed: {
      ...beaconUpdateCopy.signIn.failed,
      cannot_update: t("beaconCallsCopy.signIn.failed.cannot_update", "Can't turn this on from here now. Your Beacon works as before."),
      deploy: t("beaconCallsCopy.signIn.failed.deploy", "Didn't finish. Your Beacon works as before; try again soon."),
    },
  },
};

export const beaconStorageCopy: BeaconUpdateCopy = {
  heading: t("beaconStorageCopy.heading", "Keep files on your Beacon"),
  body: t("beaconStorageCopy.body", "A place for files you keep, up to 7 GB, in your Cloudflare account. Cloudflare may ask for a payment card"),
  done: t("beaconStorageCopy.done", "Your Beacon can keep files"),
  working: t("beaconStorageCopy.working", "Setting up file storage"),
  signIn: {
    ...beaconUpdateCopy.signIn,
    heading: t("beaconStorageCopy.signIn.heading", "Set up file storage"),
    start: t("beaconStorageCopy.signIn.start", "Set up file storage"),
    intro: t("beaconStorageCopy.signIn.intro", "OM makes a storage bucket in your Cloudflare account and connects it to your Beacon. What you keep there is sealed; Cloudflare sees sizes and times. Free up to 10 GB; past that Cloudflare charges you"),
    permission: t("beaconStorageCopy.signIn.permission", "While it does this, Cloudflare lets OM manage every Worker (small online program) and every storage bucket in your account, not only OM's. OM makes one bucket and connects it to your Beacon, then gives the permission back. Cloudflare talks only to OM's website, so this passes through it; nothing is kept."),
    steps: { ...beaconUpdateCopy.signIn.steps, deploying: t("beaconStorageCopy.signIn.steps.deploying", "Setting up file storage. This part takes a minute") },
    notAnswering: t("beaconStorageCopy.signIn.notAnswering", "Almost done. OM keeps checking that file storage is ready."),
    failed: {
      ...beaconUpdateCopy.signIn.failed,
      storage_refused: t("beaconStorageCopy.signIn.failed.storage_refused", "Cloudflare gave no storage. Turn on R2 in your Cloudflare dashboard first, then try again. Your Beacon works as before"),
      cannot_update: t("beaconStorageCopy.signIn.failed.cannot_update", "Can't set this up from here now. Your Beacon works as before."),
      deploy: t("beaconStorageCopy.signIn.failed.deploy", "Didn't finish. Your Beacon works as before; try again soon."),
    },
  },
};

/** Settings > Your Beacon, on its second screen: the Beacons in the person's Cloudflare account (ADR-0470). */
export const beaconListCopy: BeaconListCopy = {
  heading: t("beaconListCopy.heading", "Beacons in your account"),
  signIn: {
    ...beaconUpdateCopy.signIn,
    start: t("beaconListCopy.signIn.start", "Show my Beacons"),
    line: t("beaconListCopy.signIn.line", "See how many there are and remove extra ones"),
    intro: t("beaconListCopy.signIn.intro", "OM reads the list of Beacons in your Cloudflare account. It removes one only when you ask and confirm."),
    permission: t("beaconListCopy.signIn.permission", "While the list is open, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. OM removes only what you confirm, then gives the permission back when you press Done. Cloudflare talks only to OM's website, so this passes through it; nothing is kept."),
    steps: { ...beaconUpdateCopy.signIn.steps, checking: t("beaconListCopy.signIn.steps.checking", "Reading your Beacons") },
    failed: {
      ...beaconUpdateCopy.signIn.failed,
      declined: t("beaconListCopy.signIn.failed.declined", "You didn't allow it, so nothing changed"),
      refused: t("beaconListCopy.signIn.failed.refused", "The sign-in turned OM down. That's on us. Nothing changed."),
      sign_in: t("beaconListCopy.signIn.failed.sign_in", "Sign-in didn't finish. Nothing changed; try again soon."),
      blocked: t("beaconListCopy.signIn.failed.blocked", "This browser couldn't finish, so nothing changed"),
      no_account: t("beaconListCopy.signIn.failed.no_account", "That sign-in has no Cloudflare account"),
      deploy: t("beaconListCopy.signIn.failed.deploy", "Couldn't read your Beacons, so nothing changed. Try again soon."),
    },
  },
  count: (n: number) => (n === 1 ? t("beaconListCopy.count.one", "This account has 1 Beacon") : t("beaconListCopy.count.other", "This account has {n} Beacons", { n: String(n) })),
  use: {
    main: t("beaconListCopy.use.main", "OM uses this one"),
    backup: t("beaconListCopy.use.backup", "OM also uses this one, as a backup"),
    unsure: t("beaconListCopy.use.unsure", "OM can't tell if this one is in use"),
  },
  mainElsewhere: t("beaconListCopy.mainElsewhere", "The Beacon OM uses isn't in this account"),
  remove: (name: string) => t("beaconListCopy.remove", "Remove {name}", { name }),
  confirm: {
    heading: (name: string) => t("beaconListCopy.confirm.heading", "Remove {name}?", { name }),
    body: t("beaconListCopy.confirm.body", "This can't be undone. Its undelivered messages, guests' mailboxes, channel pages and recovery record are destroyed. OM can't tell who else uses it: another device, profile or guest may, and it stops working for them."),
    yes: t("beaconListCopy.confirm.yes", "Delete it"),
    no: t("beaconListCopy.confirm.no", "Keep it"),
  },
  removing: t("beaconListCopy.removing", "Removing it"),
  removed: (name: string) => t("beaconListCopy.removed", "{name} is removed", { name }),
  unknown: (name: string) => t("beaconListCopy.unknown", "{name} may or may not be gone. Press Done, then look again.", { name }),
  notRemoved: (name: string) => t("beaconListCopy.notRemoved", "{name} wasn't removed. Press Done, then try again.", { name }),
  done: t("beaconListCopy.done", "Done"),
};

/** When the free daily allowance starts again (midnight UTC), on this device's clock. */
const freeUseRestart = freeUseClock((Math.floor(Date.now() / 86_400_000) + 1) * 86_400);
/** Settings > Your Beacon while the Beacon gives no answer (ADR-0358 amendment). OM cannot tell why, so the words name the causes a repair does not fix. */
export const beaconRepairCopy: BeaconUpdateCopy = {
  heading: t("beaconRepairCopy.heading", "Your Beacon isn't answering"),
  body: t("beaconRepairCopy.body", "It may recover by itself. If free use ran out, it restarts at {freeUseRestart} and a repair won't help. If it's been down a while, repair it. Your chats stay.", { freeUseRestart }),
  done: t("beaconRepairCopy.done", "Your Beacon is working again"),
  working: t("beaconRepairCopy.working", "Repairing your Beacon"),
  signIn: {
    ...beaconUpdateCopy.signIn,
    heading: t("beaconRepairCopy.signIn.heading", "Repair your Beacon"),
    start: t("beaconRepairCopy.signIn.start", "Repair your Beacon"),
    intro: t("beaconRepairCopy.signIn.intro", "OM checks its newest version is signed, then installs it in your Cloudflare account. Nobody independent has checked it yet."),
    permission: t("beaconRepairCopy.signIn.permission", "While it repairs, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. OM changes only your Beacon, then gives the permission back. Cloudflare talks only to OM's website, so the repair passes through it; nothing is kept."),
    steps: { ...beaconUpdateCopy.signIn.steps, deploying: t("beaconRepairCopy.signIn.steps.deploying", "Repairing your Beacon. This part takes a minute") },
    notAnswering: t("beaconRepairCopy.signIn.notAnswering", "Still not answering. OM keeps checking. Free use restarts at {freeUseRestart}.", { freeUseRestart }),
    failed: {
      ...beaconUpdateCopy.signIn.failed,
      declined: t("beaconRepairCopy.signIn.failed.declined", "You didn't allow it, so nothing changed"),
      refused: t("beaconRepairCopy.signIn.failed.refused", "The sign-in turned OM down. That's on us. Nothing changed."),
      blocked: t("beaconRepairCopy.signIn.failed.blocked", "This browser couldn't finish, so nothing changed"),
      cannot_update: t("beaconRepairCopy.signIn.failed.cannot_update", "Can't repair this safely, so nothing changed. It may be removed, or already newer."),
      deploy: t("beaconRepairCopy.signIn.failed.deploy", "Repair didn't finish. Try again soon."),
    },
  },
};

/**
 * iPhone and iPad in a browser (ADR-UIUX-0029): OM is set up only in the Home Screen app. Friendly, never scary; one-line text
 * has no full stop; the reason sits behind the info button (operator, 2026-12-19, -21 and -30).
 */
export const iosHomeScreenCopy: IosHomeScreenCopy = {
  heading: t("iosHomeScreenCopy.heading", "Put OM on your Home Screen"),
  invited: (name) => (name === null ? t("iosHomeScreenCopy.invited", "You\u2019re invited") : t("iosHomeScreenCopy.invited.2", "{name} invited you", { name })),
  line: t("iosHomeScreenCopy.line", "Three taps and you\u2019re in"),
  steps: [t("iosHomeScreenCopy.steps.0", "Tap Share, or \u22ef then Share"), t("iosHomeScreenCopy.steps.1", "Pick Add to Home Screen"), t("iosHomeScreenCopy.steps.2", "Open OM and say hi")],
  why: [
    t("iosHomeScreenCopy.why.0", "Your iPhone keeps Safari and the app apart. Set up in the app, so your chats stay with it."),
    t("iosHomeScreenCopy.why.1", "It\u2019s also how OM can let you know when someone writes."),
  ],
  whyLabel: t("iosHomeScreenCopy.whyLabel", "Why the Home Screen"),
  invite: {
    title: t("iosHomeScreenCopy.invite.title", "First, grab your invite"),
    line: t("iosHomeScreenCopy.invite.line", "Paste it once OM is on your Home Screen"),
    copy: t("iosHomeScreenCopy.invite.copy", "Copy my invite"),
    copied: t("iosHomeScreenCopy.invite.copied", "Got it, now add OM"),
    failed: t("iosHomeScreenCopy.invite.failed", "Couldn't copy. Press and hold the link to copy it"),
    linkLabel: t("iosHomeScreenCopy.invite.linkLabel", "Your invite link"),
  },
  inApp: {
    heading: t("iosHomeScreenCopy.inApp.heading", "Open me in Safari"),
    line: t("iosHomeScreenCopy.inApp.line", "This app\u2019s browser can\u2019t add OM to your Home Screen"),
    steps: [t("iosHomeScreenCopy.inApp.steps.0", "Tap \u22ef or the compass"), t("iosHomeScreenCopy.inApp.steps.1", "Pick Open in Safari")],
    copy: t("iosHomeScreenCopy.inApp.copy", "Copy the link"),
    copied: t("iosHomeScreenCopy.inApp.copied", "Copied, paste it in Safari"),
  },
  tooOld: { heading: t("iosHomeScreenCopy.tooOld.heading", "Time to update your iPhone"), line: t("iosHomeScreenCopy.tooOld.line", "OM needs iOS 16.4 or newer. Update in Settings, General, Software Update") },
};

/** The Home Screen app's first screen on iPhone and iPad: bring over the invitation copied in Safari (ADR-UIUX-0029). */
/** Review and tester links (ADR-0461): what stands where setup would, and the two notices. */
export const testerCopy = {
  start: { heading: t("testerCopy.start.heading", "Start a test"), body: t("testerCopy.start.body", "This link makes two throwaway test accounts on this device, Tester A and Tester B. They are only for trying out OM, not for real chats. If you did not expect a test, choose Not now."), action: t("testerCopy.start.action", "Start test"), other: t("testerCopy.start.other", "Not now") },
  making: { heading: t("testerCopy.making.heading", "Making two test accounts"), body: t("testerCopy.making.body", "Tester A and Tester B, already connected. Switch profile to read and reply as the other") },
  failed: { heading: t("testerCopy.failed.heading", "That didn\u2019t work"), body: t("testerCopy.failed.body", "Check your connection, then try again"), action: t("testerCopy.failed.action", "Try again") },
  gone: { heading: t("testerCopy.gone.heading", "This test link no longer works"), body: t("testerCopy.gone.body", "Ask for a new one") },
  notFresh: { heading: t("testerCopy.notFresh.heading", "OM is already set up here"), body: t("testerCopy.notFresh.body", "A test link works only where OM has not been used yet"), action: t("testerCopy.notFresh.action", "Back to chats") },
  ended: { heading: t("testerCopy.ended.heading", "This test account has ended"), body: t("testerCopy.ended.body", "Test accounts last a few days. A new one starts empty"), action: t("testerCopy.ended.action", "New test account") },
  outside: t("testerCopy.outside", "Test accounts can chat only with other test accounts"),
} as const;

export const iosPasteCopy = {
  button: t("iosPasteCopy.button", "I have an invite"),
  label: t("iosPasteCopy.label", "Paste your invite link"),
  open: t("iosPasteCopy.open", "Open it"),
  bad: t("iosPasteCopy.bad", "That isn\u2019t an OM invite. Copy it again and paste"),
} as const;

/** The Google Play offer for an Android browser (install/PlayOffer.tsx). The badge's own picture carries its words. */
export const playOfferCopy = {
  badge: t("playOfferCopy.badge", "Get it on Google Play"),
  keepLink: t("playOfferCopy.keepLink", "Your link doesn\u2019t travel to the app by itself. After installing, tap it again, or copy it now"),
  copy: t("playOfferCopy.copy", "Copy my link"),
  copied: t("playOfferCopy.copied", "Copied. In the app, tap \u201cI have an invite\u201d"),
  failed: t("playOfferCopy.failed", "Couldn\u2019t copy. After installing, tap the link you were sent again"),
  trademark: t("playOfferCopy.trademark", "Google Play and the Google Play logo are trademarks of Google LLC."),
} as const;

/** An Android browser tab, before setup (ADR-UIUX-0022). Both ways keep the same chats there, so it is an offer, not a warning. */
export const androidHomeScreenCopy: HomeScreenFirstCopy = {
  heading: t("androidHomeScreenCopy.heading", "Add OM to your Home Screen"),
  steps: [t("androidHomeScreenCopy.steps.0", "Tap the \u22ee menu"), t("androidHomeScreenCopy.steps.1", "Choose Add to Home screen or Install app"), t("androidHomeScreenCopy.steps.2", "Open OM from your Home Screen")],
  why: [
    t("androidHomeScreenCopy.why.0", "Full screen and one tap away, like any app."),
    t("androidHomeScreenCopy.why.1", "You can do this later; your chats are the same."),
  ],
  whyLabel: t("androidHomeScreenCopy.whyLabel", "Why the Home Screen"),
  continueAnyway: t("androidHomeScreenCopy.continueAnyway", "Not now"),
  install: t("androidHomeScreenCopy.install", "Install OM"),
};

/** A sign-in begun in the Android app came back to the browser (ADR-0364). */
export const appReturnCopy = {
  title: t("appReturnCopy.title", "Almost done"),
  open: t("appReturnCopy.open", "Back to OM"),
};

/** Inside the Android app OM listens to the person's Beacon itself, with no push service (ADR-0364). */
export const appAlertsCopy: AlertsCopy = {
  ...alertsCopy,
  privacy: t("appAlertsCopy.privacy", "A notification only says New message, with no Google or other push service. Your Beacon sees when this device is connected."),
  limit: t("appAlertsCopy.limit", "Uses some battery. Alerts can be late, and stop after a restart until you open OM. Nothing is lost."),
};
export const appAlertsAsk = t("appAlertsAsk", "Hear about new messages. Uses some battery");

/** Channels (ADR-0365): public posts from one writer, read by anyone with the link. */
export const channelsCopy = {
  kind: t("channelsCopy.kind", "Channel"),
  untitled: t("channelsCopy.untitled", "Channel"),
  newChannel: t("channelsCopy.newChannel", "New channel"),
  openLink: t("channelsCopy.openLink", "Open a channel link"),
  section: t("channelsCopy.section", "Channels"),
  sectionLine: t("channelsCopy.sectionLine", "Posts from one person or a team to many readers"),
  close: t("channelsCopy.close", "Close"),
  keywords: t("channelsCopy.keywords", "channel public posts broadcast announcements"),
  create: {
    name: t("channelsCopy.create.name", "Name"),
    description: t("channelsCopy.create.description", "What it is about (optional)"),
    submit: t("channelsCopy.create.submit", "Create channel"),
    working: t("channelsCopy.create.working", "Setting it up"),
    facts: [
      t("channelsCopy.create.facts.0", "Anyone with the link can read the channel. Posts are public"),
      t("channelsCopy.create.facts.1", "A post you take back, or a channel you delete, may still exist as copies others kept"),
      t("channelsCopy.create.facts.2", "It uses your delivery service, so contacts may guess it's yours"),
      t("channelsCopy.create.facts.3", "Only you can post, from this device, until you let others"),
    ],
  },
  open: {
    label: t("channelsCopy.open.label", "Channel link"),
    submit: t("channelsCopy.open.submit", "Open"),
    working: t("channelsCopy.open.working", "Opening it up"),
    follow: t("channelsCopy.open.follow", "Follow"),
    following: t("channelsCopy.open.following", "Following"),
    privacy: t("channelsCopy.open.privacy", "The channel's service sees your network address and the time of each check"),
    counted: t("channelsCopy.open.counted", "The owner sees how many follow, and your name only if you choose to show it"),
    posterServices: (n: number) => (n === 1 ? t("channelsCopy.open.posterServices", "Someone else posts here. Their delivery service sees the same when you follow") : t("channelsCopy.open.posterServices.2", "{n} others post here. Their delivery services see the same when you follow", { n: String(n) })),
    alertsOff: t("channelsCopy.open.alertsOff", "Alerts are off unless you turn them on in the channel's info"),
    latest: t("channelsCopy.open.latest", "Latest posts"),
  },
  page: {
    back: t("channelsCopy.page.back", "Back to chats"),
    log: t("channelsCopy.page.log", "Posts"),
    share: t("channelsCopy.page.share", "Share channel"),
    about: t("channelsCopy.page.about", "About this channel"),
    emptyOwn: t("channelsCopy.page.emptyOwn", "No posts yet, share your first. Posts are public: anyone with the link can read them, and copies may remain"),
    emptyFollowed: t("channelsCopy.page.emptyFollowed", "Nothing here yet, check back soon"),
    edited: t("channelsCopy.page.edited", "Edited"),
    takenBack: t("channelsCopy.page.takenBack", "Taken back by the channel"),
    takenBackNote: t("channelsCopy.page.takenBackNote", "Copies may remain"),
    edit: t("channelsCopy.page.edit", "Edit"),
    takeBack: t("channelsCopy.page.takeBack", "Take back"),
    actions: t("channelsCopy.page.actions", "Post"),
    waiting: t("channelsCopy.page.waiting", "Not sent yet. OM sends it when it can"),
    deleting: t("channelsCopy.page.deleting", "Not deleted yet. OM finishes when it can reach the delivery service"),
    retryAt: (time: string) => t("channelsCopy.page.retryAt", "Try again after {time}", { time }),
  },
  /** Photos in posts (ADR-0452). */
  photo: {
    add: t("channelsCopy.photo.add", "Add a photo"),
    remove: t("channelsCopy.photo.remove", "Remove photo"),
    chosen: t("channelsCopy.photo.chosen", "Chosen photo"),
    warning: t("channelsCopy.photo.warning", "Public. Anyone with the channel link can see this photo, and copies they save stay"),
    alt: t("channelsCopy.photo.alt", "Photo"),
    loading: t("channelsCopy.photo.loading", "Loading photo"),
    missing: t("channelsCopy.photo.missing", "Photo not available"),
    not_a_photo: t("channelsCopy.photo.not_a_photo", "That file can't be used. Choose a still photo"),
    heic_unsupported: t("channelsCopy.photo.heic_unsupported", "This browser can't open that photo. Save it as JPEG and try again"),
  },
  composer: {
    label: t("channelsCopy.composer.label", "New post"),
    placeholder: t("channelsCopy.composer.placeholder", "Write a post"),
    send: t("channelsCopy.composer.send", "Post"),
    save: t("channelsCopy.composer.save", "Save changes"),
    editing: t("channelsCopy.composer.editing", "Editing a post"),
    cancel: t("channelsCopy.composer.cancel", "Cancel editing"),
  },
  takeBack: {
    title: t("channelsCopy.takeBack.title", "Take back this post?"),
    body: t("channelsCopy.takeBack.body", "Shows as taken back; some may keep copies"),
    confirm: t("channelsCopy.takeBack.confirm", "Take back post"),
  },
  about: {
    unfollow: t("channelsCopy.about.unfollow", "Unfollow"),
    remove: t("channelsCopy.about.remove", "Delete channel"),
    posterServices: (n: number) => (n === 1 ? t("channelsCopy.about.posterServices", "Someone else posts here. Their delivery service sees your network address and the time of each check") : t("channelsCopy.about.posterServices.2", "{n} others post here. Their delivery services see your network address and the time of each check", { n: String(n) })),
  },
  /** Closed-app alerts and followers (ADR-0365 amendment). */
  alerts: {
    follow: t("channelsCopy.alerts.follow", "Alerts for new posts"),
    own: t("channelsCopy.alerts.own", "Alerts for posters' posts"),
    useSetting: (on: boolean) => (on ? t("channelsCopy.alerts.useSetting", "Use my setting (on)") : t("channelsCopy.alerts.useSetting.2", "Use my setting (off)")),
    on: t("channelsCopy.alerts.on", "On"),
    off: t("channelsCopy.alerts.off", "Off"),
    warn: t("channelsCopy.alerts.warn", "Your Beacon will check for new posts while OM is closed. If the owner or a poster altered their Beacon, they could learn your Beacon's web address, which may include your name"),
    turnOn: t("channelsCopy.alerts.turnOn", "Turn on"),
    warnPhone: t("channelsCopy.alerts.warnPhone", "Your phone will check for new posts about every half hour while OM is closed. The channel's service sees your network address each time"),
    keepOff: t("channelsCopy.alerts.keepOff", "Keep off"),
    notificationsOff: t("channelsCopy.alerts.notificationsOff", "Turn on notifications in Settings to get these"),
    none: t("channelsCopy.alerts.none", "These need your own updated Beacon"),
    unfinished: t("channelsCopy.alerts.unfinished", "Finish setting up first to get these"),
  },
  showName: {
    label: t("channelsCopy.showName.label", "Show my name to the owner"),
    hint: t("channelsCopy.showName.hint", "Off: you are only counted as a follower"),
  },
  followers: {
    count: (n: number) => (n === 0 ? t("channelsCopy.followers.count", "No followers yet, share the link") : n === 1 ? t("channelsCopy.followers.count.2", "About 1 follower") : t("channelsCopy.followers.count.3", "About {n} followers", { n: String(n) })),
    named: t("channelsCopy.followers.named", "Followers who show their name"),
    hint: t("channelsCopy.followers.hint", "Everyone else is only counted. Someone who follows on two devices counts twice"),
  },
  settings: {
    followAlerts: { heading: t("channelsCopy.settings.followAlerts.heading", "Channels you follow"), label: t("channelsCopy.settings.followAlerts.label", "Alert me about new posts"), hint: t("channelsCopy.settings.followAlerts.hint", "Each channel can be set differently in its info") },
    ownAlerts: { heading: t("channelsCopy.settings.ownAlerts.heading", "Your channels"), label: t("channelsCopy.settings.ownAlerts.label", "Alert me when posters post"), hint: t("channelsCopy.settings.ownAlerts.hint", "Each channel can be set differently in its info") },
    showName: { heading: t("channelsCopy.settings.showName.heading", "Your name in channels"), label: t("channelsCopy.settings.showName.label", "Show my name to channels I follow"), hint: t("channelsCopy.settings.showName.hint", "Off: owners only count you. Each channel can be set differently in its info") },
  },
  /** Several people posting (ADR-0444): the person asking to post. */
  ask: {
    open: t("channelsCopy.ask.open", "Ask to post"),
    title: t("channelsCopy.ask.title", "Ask to post here"),
    facts: [
      t("channelsCopy.ask.facts.0", "Your posts appear as the channel, without your name unless you add one"),
      t("channelsCopy.ask.facts.1", "They are kept on your delivery service. Readers can see its address and which posts came from it"),
      t("channelsCopy.ask.facts.2", "To post from another device too, follow the channel there and ask again"),
    ],
    publicName: t("channelsCopy.ask.publicName", "Name readers see (optional)"),
    submit: t("channelsCopy.ask.submit", "Make my request link"),
    working: t("channelsCopy.ask.working", "Making the link"),
    send: t("channelsCopy.ask.send", "Send this link to the channel's owner in a chat"),
    showLink: t("channelsCopy.ask.showLink", "Show my request link"),
    waiting: t("channelsCopy.ask.waiting", "Asked! Waiting for the owner to let you post"),
    listed: t("channelsCopy.ask.listed", "You can post in this channel"),
    removed: t("channelsCopy.ask.removed", "The owner removed you from posting"),
    full: t("channelsCopy.ask.full", "Ask to post again to keep posting"),
    unfollowKeeps: t("channelsCopy.ask.unfollowKeeps", "What you posted stays in the channel. Take it back first if you don't want that"),
    stop: t("channelsCopy.ask.stop", "Stop sharing my posts"),
    stopTitle: t("channelsCopy.ask.stopTitle", "Stop sharing your posts?"),
    stopBody: t("channelsCopy.ask.stopBody", "Your delivery service deletes them, so new readers won't see them. Some may keep copies. You can't post here again from this delivery service"),
    stopConfirm: t("channelsCopy.ask.stopConfirm", "Stop sharing"),
    qr: t("channelsCopy.ask.qr", "Request QR code"),
  },
  /** The owner's side of it. */
  posters: {
    title: t("channelsCopy.posters.title", "Who else can post"),
    how: t("channelsCopy.posters.how", "To add someone, they follow this channel, choose Ask to post and send you their link"),
    unnamed: t("channelsCopy.posters.unnamed", "Unnamed"),
    remove: t("channelsCopy.posters.remove", "Remove"),
    removeOf: (name: string) => t("channelsCopy.posters.removeOf", "Remove {name}", { name }),
    removeTitle: (name: string) => t("channelsCopy.posters.removeTitle", "Remove {name}?", { name }),
    removeBody: t("channelsCopy.posters.removeBody", "Their posts you have received stay. Any you haven't received won't show"),
    removeConfirm: t("channelsCopy.posters.removeConfirm", "Stop them posting"),
    working: t("channelsCopy.posters.working", "Working"),
    addTitle: (channel: string) => t("channelsCopy.posters.addTitle", "Let someone post in {channel}?", { channel }),
    addFacts: [
      t("channelsCopy.posters.addFacts.0", "Their posts appear as the channel, with their name if they asked for that"),
      t("channelsCopy.posters.addFacts.1", "Readers can see the address of their delivery service"),
      t("channelsCopy.posters.addFacts.2", "You can remove them, and take back any post"),
    ],
    name: t("channelsCopy.posters.name", "Name, only you see it (optional)"),
    showName: (name: string) => t("channelsCopy.posters.showName", "Show \"{name}\" to readers beside their posts", { name }),
    again: (name: string) => t("channelsCopy.posters.again", "This adds another device for {name}", { name }),
    devices: (count: number) => t("channelsCopy.posters.devices", "{count} devices", { count: String(count) }),
    add: t("channelsCopy.posters.add", "Let them post"),
    adding: t("channelsCopy.posters.adding", "Adding"),
    by: (name: string) => t("channelsCopy.posters.by", "Posted by {name}", { name }),
  },
  discussion: {
    title: t("channelsCopy.discussion.title", "Discussion group"),
    untitled: t("channelsCopy.discussion.untitled", "Group"),
    open: (name: string) => t("channelsCopy.discussion.open", "Discussion: {name}", { name }),
    linked: (name: string) => t("channelsCopy.discussion.linked", "Linked to {name}", { name }),
    elsewhere: t("channelsCopy.discussion.elsewhere", "The linked group is not on this device"),
    notMember: t("channelsCopy.discussion.notMember", "This channel has a discussion group you're not in. Ask the channel's owner for an invite"),
    add: t("channelsCopy.discussion.add", "Add a discussion group"),
    change: t("channelsCopy.discussion.change", "Change group"),
    remove: t("channelsCopy.discussion.remove", "Remove discussion group"),
    none: t("channelsCopy.discussion.none", "Make a group first, then link it here"),
    facts: [
      t("channelsCopy.discussion.facts.0", "Readers can't see the group's name or members"),
      t("channelsCopy.discussion.facts.1", "People in the group may guess the channel is yours"),
      t("channelsCopy.discussion.facts.2", "To let readers in, send them the group's invite link"),
    ],
    fixed: t("channelsCopy.discussion.fixed", "This channel can't change its discussion group any more"),
  },
  remove: {
    title: t("channelsCopy.remove.title", "Delete this channel?"),
    body: t("channelsCopy.remove.body", "Removed for new readers; some may keep copies. This cannot be undone"),
    confirm: t("channelsCopy.remove.confirm", "Delete channel"),
    working: t("channelsCopy.remove.working", "Deleting"),
  },
  share: {
    title: t("channelsCopy.share.title", "Share channel"),
    note: t("channelsCopy.share.note", "Anyone with this link can read the channel"),
    qr: t("channelsCopy.share.qr", "Channel QR code"),
    copy: t("channelsCopy.share.copy", "Copy link"),
    copied: t("channelsCopy.share.copied", "Link copied"),
    send: t("channelsCopy.share.send", "Share link"),
    unknown: t("channelsCopy.share.unknown", "The link is not known yet. It shows once OM has reached your delivery service"),
  },
  problems: {
    beacon_old: t("channelsCopy.problems.beacon_old", "The delivery service needs an update before it can hold channels"),
    held: t("channelsCopy.problems.held", "The delivery service is holding back for now"),
    offline: t("channelsCopy.problems.offline", "No connection to the channel right now"),
    not_found: t("channelsCopy.problems.not_found", "No channel at this link"),
    deleted: t("channelsCopy.problems.deleted", "This channel was deleted"),
    link_mismatch: t("channelsCopy.problems.link_mismatch", "This channel does not match its link, so it is not shown"),
    not_allowed: t("channelsCopy.problems.not_allowed", "This device cannot post to that delivery service"),
    no_beacon: t("channelsCopy.problems.no_beacon", "Set up a delivery service first"),
    limit: t("channelsCopy.problems.limit", "You have as many channels as can be kept"),
    full: t("channelsCopy.problems.full", "This channel is full"),
    too_long: t("channelsCopy.problems.too_long", "That is too long"),
    invalid: t("channelsCopy.problems.invalid", "That is not a channel link"),
    failed: t("channelsCopy.problems.failed", "That did not work. Try again"),
    not_listed: t("channelsCopy.problems.not_listed", "You can't post in this channel yet"),
    not_yours: t("channelsCopy.problems.not_yours", "This link asks to post in a channel you don't run"),
    posters_full: t("channelsCopy.problems.posters_full", "This channel has as many posters as it can. Remove one first"),
    stopped: t("channelsCopy.problems.stopped", "You stopped sharing your posts here, so you can't post in this channel from this delivery service again"),
    cannot_add: t("channelsCopy.problems.cannot_add", "This link can't be used. Ask them for a new one"),
  },
  /** For the Create sheet, where `invalid` is about what was typed. */
  invalidName: t("channelsCopy.invalidName", "Give the channel a name"),
};
export type ChannelsCopy = typeof channelsCopy;
