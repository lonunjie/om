// The only place user-visible English lives. Components take these as props; keys are machine reason codes, so a
// missing code is a compile error. Wording rules: plain language, no provider names, honest about limits.
import type { SettingKey, SettingsPageId } from "../core/settingsRegistry.ts";
import type { AddressErrorCode, ClientOriginChoiceCode, HomeObserverCode, LimitCode, RejectReason, SecurityNoticeCode, UserActionCode, VaultErrorReason, VaultStage, WrappingMethod, WrappingReason } from "@om/platform-api";
import { createElement, Fragment } from "react";
import type { BeaconExplainerCopy, PhotoPickerCopy, BeaconUpdateCopy, BridgeCopy, CommunitiesCopy, HomeScreenFirstCopy, IosHomeScreenCopy, ConversationCopy, DevicesCopy, ExpressiveCopy, FreeUseCopy, GroupCallCopy, GroupsCopy, HomeCopy, JoinCopy, OmnibarCopy, OnboardingCopy, OutcomeCopy, PluginsCopy, PortabilityCopy, ProfileSwitcherLabels, ProtectionCopy, AlertsCopy, RecoveryCopy, LostDevicesCopy, ApproveRecoveryCopy, DiscoveryCopy, ServicesCopy, ShellLabels, UnlockCopy } from "@om/ui";
import { liveEn, statusEn } from "./enLive";

/** Names of the offered disappearing timers (ADR-0318), by seconds. */
const DISAPPEAR_NAMES: Readonly<Record<number, string>> = { 300: "5 minutes", 3600: "1 hour", 28800: "8 hours", 86400: "1 day", 604800: "1 week", 2419200: "4 weeks" };

const REJECT: Readonly<Record<RejectReason, string>> = {
  invalid: "That was not valid.",
  unsupported: "This version of OM cannot do that yet.",
  unauthorized: "You are not allowed to do that here.",
  revoked: "That access was withdrawn.",
  expired: "That has expired.",
  stale_state: "Something changed. Try again.",
  conflict: "That clashes with an earlier change.",
  policy_denied: "The rules here don't allow that.",
  quota: "A usage limit was reached.",
  rate_limited: "Too many tries. Wait a moment.",
  integrity_failure: "A safety check failed, so this was stopped.",
  unavailable: "OM can't reach what it needs right now.",
  not_found: "OM could not find that anymore.",
  too_large: "This file is too big to send right now.",
  peer_recovering: "They're recovering their account. Message them once it finishes.",
  beacon_too_old: "Update your Beacon first: open Settings, then Your Beacon.",
  not_beacon_owner: "Only the device you set your Beacon up on can do this.",
};
const withPrefix = (prefix: string): Readonly<Record<RejectReason, string>> =>
  Object.fromEntries(Object.entries(REJECT).map(([k, v]) => [k, `${prefix} ${v}`])) as Record<RejectReason, string>;

const NEEDS_ACTION: Readonly<Record<UserActionCode, string>> = {
  authorize_with_device: "Approve on your other device, then try again.",
  confirm_security_change: "Review and confirm the security change first.",
  reauthenticate: "Unlock OM again to continue.",
  update_client: "Update OM, then try again.",
};

export const NOTICE_LABELS: Readonly<Record<SecurityNoticeCode, string>> = {
  safety_number_changed: "Their safety number changed. Check it in person before you trust this chat.",
  device_added: "A new device was added to this contact's account.",
  unverified_contact: "You have not verified this contact yet.",
  session_reset: "Couldn't open a message, so OM asked for it again.",
  message_not_recovered: "Couldn't get a message back. Ask them to send it again.",
  integrity_failure: "A safety check failed. Be careful with recent messages.",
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
  if (then.toDateString() === now.toDateString()) return "Today";
  if (then.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return "Yesterday";
  return (then.getFullYear() === now.getFullYear() ? headingDayFormat : headingYearFormat).format(then);
}
const shortDay = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
/** "at 3:04 PM" today, "Dec 3, 3:04 PM" before that (ADR-0403). */
const lastSeenWhen = (ms: number): string => (new Date(ms).toDateString() === new Date().toDateString() ? `at ${sentAt(ms)}` : sentAt(ms));
/** "0:07", "12:03": a duration for a recording or a voice note. */
const clock = (ms: number): string => { const s = Math.max(0, Math.round(ms / 1000)); return `${String(Math.floor(s / 60))}:${String(s % 60).padStart(2, "0")}`; };
/** "12 KB", "3.4 MB": decimal units, one digit only when it helps. */
function fileSize(bytes: number): string {
  if (bytes < 1000) return `${String(bytes)} bytes`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1000;
  let u = 0;
  while (v >= 1000 && u < units.length - 1) { v /= 1000; u += 1; }
  return `${v >= 100 || Number.isInteger(v) ? String(Math.round(v)) : v.toFixed(1)} ${units[u] ?? "KB"}`;
}
const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

export const conversationCopy: ConversationCopy = {
  list: {
    label: "Conversations",
    empty: "No chats yet, say hi to someone",
    noActivity: "Say the first hi",
    joinedByInvite: "Just joined with your invite",
    unread: (n) => `${String(n)} unread`,
    you: "You:",
    draft: "Draft:",
    backup: "Backup:",
    securityNotice: "Security notice",
    muted: "Muted", pinned: "Pinned", markedUnread: "Marked as unread", mentioned: "You were mentioned", actions: { close: "Close", pin: "Pin", unpin: "Unpin", markUnread: "Mark as unread", markRead: "Mark as read", folders: "Folders", block: "Block", unblock: "Unblock", archive: "Archive", unarchive: "Move back to chats", archived: "Archived" },
    showArchived: (count) => `Archived (${String(count)})`,
    archivedLabel: "Archived chats",
    hideArchived: "Back to chats",
  },
  view: {
    label: "Messages",
    empty: "Quiet in here, say hi",
    loadFailed: "Couldn't load these messages",
    incoming: "They said:",
    outgoing: "You said:",
    retry: "Try sending again",
    back: "Back to chats",
    formatTime: (ms) => sentAt(ms),
    jump: { newest: "Go to newest message", fresh: "New messages" },
    day: (ms) => dayOf(ms),
    backupStart: "From your backup file. Not verified",
    backupEnd: "End of backup",
    backupMark: "From backup",
    unread: "Unread messages",
    notHere: "A photo, file or voice message not on this device",
    byAgent: "AI agent",
    forwarded: "Forwarded",
    forwardedFrom: "Forwarded from",
  },
  reply: {
    action: "Reply",
    replyingTo: (name) => `Replying to ${name}`,
    replyingToSelf: "Replying to yourself",
    cancel: "Cancel reply",
    inReplyTo: (name) => `In reply to ${name}`,
    inReplyToSelf: "In reply to you",
    unavailable: "Original message unavailable",
    attachment: "Attachment",
    jump: "Go to the original message",
  },
  change: {
    edit: "Edit",
    editLabel: "Edit message",
    save: "Save",
    cancel: "Cancel",
    edited: "Edited",
    editFailed: "Couldn't send the edit",
    delete: "Delete",
    deleteTitle: "Delete this message?",
    deleteForMe: "Delete for me",
    deleteForMeBody: "This device only. Others keep theirs.",
    clear: "Clear chat",
    clearTitle: "Clear this chat?",
    clearBody: "This device only. Others keep theirs; anything still sending stays.",
    clearDone: "Chat cleared",
    clearFailed: "Couldn't clear the chat",
    deleteBody: "Delete for me removes it here only. Readers may keep a copy, even after delete for everyone.",
    deleteConfirm: "Delete for everyone",
    deleteFailed: "Couldn't delete the message",
  },
  report: {
    action: "Report",
    title: "Report messages",
    sends: "OM sends nothing. Save the report and give it to whoever you choose",
    proof: "It's a copy from your device, so it can't prove who wrote what",
    you: "You",
    someone: "Someone",
    idsDirect: "Includes their name and OM ID",
    idsGroup: "Includes the group's name, and writers' names and OM IDs",
    files: (n) => (n === 1 ? "Include the file" : `Include the ${String(n)} files`),
    filesHint: "Getting a file can show the sender when you did",
    getting: "Getting files…",
    filesFailed: (n) => (n === 1 ? "Couldn't get 1 file, so only its name is in the report" : `Couldn't get ${String(n)} files, so only their names are in the report`),
    disappearing: (n) => (n === 1 ? "Include 1 disappearing message" : `Include ${String(n)} disappearing messages`),
    disappearingHint: "The saved copy won't disappear",
    viewOnce: "View-once messages are never included",
    unclassified: (n) => `${String(n)} restored ${n === 1 ? "message" : "messages"} left out. OM can't tell if ${n === 1 ? "it was" : "they were"} set to disappear`,
    unavailable: (n) => (n === 1 ? "1 message can't be reported" : `${String(n)} messages can't be reported`),
    nothing: "None of these can go in a report",
    statement: "What happened (optional)",
    save: "Save report",
    share: "Share",
    cancel: "Cancel",
    saved: "Report saved",
    failed: "Couldn't make the report",
    file: {
      title: "OM report",
      made: (at) => `Made ${at}`,
      chat: (name) => `Chat with ${name}`,
      group: (name) => `Group: ${name}`,
      account: (id) => `Their OM ID: ${id}`,
      happened: "What happened",
      messages: "Messages",
      me: "Me",
      someone: "Someone",
      writer: (name, id) => `${name} (OM ID ${id})`,
      voice: "Voice note",
      video: "Video note",
      location: (place) => `Location: ${place}`,
      contact: (name) => `Shared contact: ${name}`,
      link: (url) => `Link: ${url}`,
      poll: (options) => `Poll: ${options}`,
      attached: (name, bytes) => `File: ${name}, ${String(bytes)} bytes`,
      edited: "Edited",
      agent: "Sent by their agent",
      notSent: "Not sent",
      savedWith: (names) => `Files saved with this report: ${names}`,
      fallback: "file",
      privacy: "This is a copy from the reporter's own device. Nothing in it is signed, so it can't prove who wrote a message or that nothing was changed. It holds only the messages they picked.",
      software: "--- The same report, for software ---",
    },
  },
  select: {
    action: "Select",
    open: "Select messages",
    message: (gist) => `Select: ${gist}`,
    count: (n) => `${String(n)} selected`,
    forward: "Forward",
    delete: "Delete for me",
    cancel: "Cancel",
    confirm: (n) => (n === 1 ? "Delete this message from this device?" : `Delete ${String(n)} messages from this device?`),
    failed: "Couldn't delete the messages",
  },
  forward: {
    action: "Forward",
    title: "Forward to",
    to: (n) => `Forward to ${n}`,
    none: "No other chat to forward to",
    cancel: "Cancel",
    preparing: "Getting the files ready…",
    mark: "Show “Forwarded from”",
    done: (n) => `Forwarded to ${n}`,
    failed: "Couldn't forward the message",
  },
  folders: { label: "Folders", all: "All", edit: "Edit folders", title: "Folders", chatTitle: (chat) => `Folders for ${chat}`, newName: "New folder name", create: "Create", rename: "Rename", nameOf: (f) => `Name of ${f}`, remove: (f) => `Delete ${f}`, removeAsk: (f) => `Delete ${f}? Its chats stay.`, removeConfirm: "Delete folder", keep: "Keep", close: "Close", empty: "No chats in this folder", line: "On this device only", more: ["A chat can be in several folders.", "Deleting a folder keeps its chats.", "Nobody is told. Each device has its own."], moreLabel: "About folders" },
  info: { from: "From", you: "You", edited: "Edited", disappears: "Disappears", action: "Info", title: "Message info", close: "Close", sent: "Sent", delivered: "Delivery receipt received", read: "Read receipt received", notKept: "Time not recorded", note: "Times show when this device got the receipt" },
  notes: {
    title: "Notes to self", back: "Back to chats", onlyHere: "This device only. Not sent, synced or backed up.", input: "Write a note", add: "Add",
    copy: (start) => `Copy note: ${start}`, copied: "Copied", copyFailed: "Couldn't copy the note",
    remove: (start) => `Delete note: ${start}`, deleteConfirm: "Delete", keep: "Keep", full: "Notes are full. Delete one to add more.",
  },
  star: { star: "Star", unstar: "Unstar", marked: "Starred", title: "Starred messages", back: "Back to chats", empty: "No starred messages" },
  messageActions: { title: "Message options", close: "Close", copyText: "Copy text", copySelected: "Copy selected", selectAll: "Select all", copied: "Copied", copyFailed: "Couldn't copy the message", keep: "Keep in my storage", kept: "Kept in your storage", keepFailed: "This file couldn't be kept" },
  react: {
    any: {
      more: "More emoji", title: "Pick an emoji", close: "Close", input: "Type any emoji", recent: "Recent", clear: "Clear recent emoji",
      groups: ["Smileys", "Hands and people", "Hearts", "Animals and nature", "Food and drink", "Activities", "Travel and places", "Objects", "Symbols"],
    },
    action: "React",
    picker: "Choose a reaction",
    list: "Reactions",
    set: (key) => `React with ${key}`,
    chip: (key, count, mine) => (mine ? `${key} ${String(count)}, including you. Remove your reaction` : `${key} ${String(count)}. Add yours`),
    failed: "Couldn't send the reaction",
  },
  joinedByInvite: (name) => `${name} joined with your invite. They chose that name`,
  lost: { line: (name) => `This chat can’t reach ${name} anymore. Send them a new invite to continue here.`, invite: "New invite" },
  closed: (name) => `${name} closed this profile. New messages can’t reach them.`,
  contact: {
    report: "Report this person",
    reportHint: "A private form on GitHub. Sends nothing from the chat and doesn't block them.",
    open: (name) => `About ${name}`,
    title: (name) => `About ${name}`,
    close: "Close",
    theirName: "Their name",
    nicknameLabel: "Your name for them",
    allowCalls: "Allow calls",
    allowCallsFailed: "Couldn’t change this setting.",
    nearby: {
      label: "Find each other on the same Wi-Fi",
      hint: "Send straight to each other, even offline. They can tell when you’re nearby.",
      on: "On for this person.",
      off: "Off.",
      notNow: "Needs an active chat and Recommended protection",
      platformUnavailable: "This device can’t do this.",
      partial: "May not find them every time",
      failed: "Couldn’t change this setting.",
      connect: {
        open: "Connect now",
        intro: "Side by side: one shows a code, the other scans, then swap",
        showFirst: "Show my code",
        scanFirst: "Scan their code",
        showHint: "They tap “Scan their code” and point at this",
        showBack: "Now they scan this",
        codeLabel: "Your code",
        copyCode: "Copy my code",
        copied: "Copied.",
        noCamera: "No camera? Send your code another way and paste theirs.",
        readTheirs: "Then scan their code",
        part: (n, total) => `Code ${String(n)} of ${String(total)}. Let them scan each one.`,
        nextPart: "Show the next code",
        gotPart: (have, total) => `Got ${String(have)} of ${String(total)}. Now scan the next code on their screen.`,
        scan: "Scan their code",
        pasteLabel: "Or paste their code",
        pasteUse: "Use this code",
        notACode: "Not an OM code. Copy all of it.",
        waiting: "Connecting…",
        connected: "Connected. Messages go straight across on this Wi-Fi.",
        wrongCode: "Wrong or old code. Start again with theirs.",
        connection: "Couldn’t connect. Check you’re on the same Wi-Fi.",
        notAllowed: "Turn on “Find each other on the same Wi-Fi” first.",
        tryAgain: "Try again",
        cancel: "Cancel",
        close: "Done",
      },
    },
    mute: {
      heading: "Mute this chat",
      hint: "This device only. Messages still arrive",
      hours: "For 8 hours",
      week: "For a week",
      always: "Until I turn it back on",
      mutedUntil: (until) => `Muted until ${new Date(until).toLocaleString("en", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.`,
      mutedAlways: "Muted until you turn it back on.",
      unmute: "Unmute",
    },
    agents: {
      theirs: (name: string) => `${name} uses an AI agent that can read this chat.`,
      theirsWrites: (name: string) => `${name} uses an AI agent that can read this chat and help write replies.`,
      theirsSends: (name: string) => `${name} uses an AI agent that can read this chat and send messages in it on its own.`,
      yoursSends: "Your AI agent can read this chat and send messages in it on its own.",
      yours: "Your AI agent can read this chat.",
      yoursWrites: "Your AI agent can read this chat and help write replies.",
    },
    disappearing: {
      heading: "Disappearing messages",
      hint: "Deleted for both, never backed up. They can still copy or photograph.",
      label: "Delete new messages after",
      off: "Off",
      after: (s: number) => DISAPPEAR_NAMES[s] ?? `${String(Math.round(s / 60))} minutes`,
      on: (s: number) => `Messages disappear after ${DISAPPEAR_NAMES[s] ?? `${String(Math.round(s / 60))} minutes`}.`,
      changed: (s: number) => (s === 0 ? "From here, messages no longer disappear." : `From here, messages disappear after ${DISAPPEAR_NAMES[s] ?? `${String(Math.round(s / 60))} minutes`}.`),
      failed: "Couldn’t change the timer.",
    },
    block: {
      heading: "Block",
      hint: "They aren’t told. Their messages are dropped.",
      block: "Block",
      prompt: "Block them? Messages sent while blocked are lost.",
      confirm: "Block",
      cancel: "Keep talking",
      blockedNow: "Blocked. You won’t see or send messages.",
      unblock: "Unblock",
      unblockHint: "Messages sent while blocked don’t come back",
      failed: "That didn’t go through. Try again.",
    },
    organize: {
      heading: "Pin and unread",
      hint: "Stays at the top of your list, on this device only",
      pin: "Pin to top",
      unpin: "Unpin",
      markUnread: "Mark as unread", folders: "Folders"
    },
    archive: {
      heading: "Archive this chat",
      hint: "A new message brings it back unless muted",
      archive: "Archive",
      unarchive: "Move back to chats",
      archivedNow: "This chat is archived on this device.",
    },
    typing: {
      heading: "Typing",
      scope: "All chats on this device. Shows only on a direct connection, so rarely.",
      sendLabel: "Let people see when I’m typing",
      sendHint: "They see you writing, even if you don't send",
      showLabel: "Show when someone is typing",
      showHint: "A short line while they write",
      maximumWarning: "You use Maximum Privacy. This shows them when you're active.",
      maximumConfirm: "Turn on anyway",
      keepOff: "Keep it off",
      failed: "Couldn’t change this setting.",
    },
    nicknamePlaceholder: "A nickname only you see",
    nicknameHint: "Only you see this",
    save: "Save",
    clear: "Remove nickname",
    saved: "Saved.",
    cleared: "Removed.",
    invalid: "Use 64 letters or fewer, no hidden characters",
    failed: "Not saved. Try again.",
    verification: {
      open: "Verify account",
      hint: "In person, ask them to open Verify account",
      theirAccount: "Their account ID",
      ownAccount: "Your account ID",
      input: "Account ID they give you",
      check: "Check account ID",
      invalid: "Enter the full account ID.",
      match: "The account IDs match.",
      mismatch: "IDs differ. Check with them before trusting this chat.",
    },
  },
  delivery: {
    pending: "Sending",
    pendingNetwork: "Waiting for a connection",
    pendingReconciliation: "Checking whether it arrived",
    waitingForPeerRecovery: "Waiting until their new device is confirmed",
    sent: "Sent",
    delivered: "Delivered",
    read: "Read",
    rejected: withPrefix("Not sent."),
  },
  contactCard: {
    title: "Shared contact",
    heading: (n) => `Shared contact: ${n}`,
    unchecked: "They chose this name. Check with the sender.",
    sameName: "A contact already has a similar name",
    connect: "Connect",
    requested: "Request sent",
    contact: "Already in your contacts",
    own: "This is your card",
    expired: "This card has expired. Ask for it again.",
    failed: "Couldn't connect. They may have turned sharing off.",
    share: "Share contact",
    shareTo: "Share with",
    introduce: (n) => `Tell ${n} it's from you`,
    introduces: (n) => `${n} will see who shared this`,
    to: (n) => `Share with ${n}`,
    none: "No other chat to share with",
    sent: (n) => `Shared with ${n}`,
    shareFailed: "Couldn't share the contact",
    setting: { heading: "Contact sharing", label: "Let contacts share my contact", hint: "Contacts can pass your card on", moreLabel: "About contact sharing", more: ["Only your name is on the card. Turning this off stops every card already shared."], failed: "Could not change this." },
  },
  forwardSettings: {
    showSender: {
      heading: "Forwarding",
      label: "Show “Forwarded from” on my forwards",
      hint: "You can change it for each forward",
      moreLabel: "About forwarding",
      more: ["The name is the one the first writer gave themselves, never your name for them.", "In a group, only people in your contacts are named."],
      failed: "OM could not change this. Try again.",
    },
    allowMyName: {
      heading: "Your name on forwards",
      label: "Let forwards of my messages show my name",
      hint: "Off asks others to leave your name out",
      moreLabel: "About your name on forwards",
      more: ["It is a request. An app that is not OM can ignore it.", "A name on a forward cannot be checked.", "Older messages are covered once you write in that chat again."],
      failed: "OM could not change this. Try again.",
    },
  },
  readReceipts: {
    heading: "Read receipts",
    label: "Send and see read receipts",
    hint: "Both ways, or not at all",
    moreLabel: "About read receipts",
    more: ["One-to-one chats only, when you both turn it on.", "Starts with new messages. This device only."],
    unavailable: "Off at your protection level. Choose Recommended.",
    failed: "OM could not change this. Try again.",
  },
  presence: {
    online: "Online",
    lastSeen: (at) => `Last seen ${lastSeenWhen(at)}`,
    setting: {
      heading: "Online and last seen",
      label: "Show when I'm online, and see others",
      hint: "Both ways, or not at all",
      moreLabel: "About online and last seen",
      more: ["One-to-one chats only, when you both turn it on.", "Your Beacon keeps your last seen time, and theirs can tell when you look.", "Older Beacons show nothing. This device only."],
      unavailable: "Off at your protection level. Choose Recommended.",
      failed: "OM could not change this. Try again.",
    },
  },
  typingNow: (name) => `${name} is typing`,
  composer: {
    label: "Message",
    placeholder: "Write a message",
    send: "Send",
    more: "More",
    moreClose: "Close",
    sendFailed: "Not sent. Your text is still here.",
    rejected: withPrefix("Not sent."),
    peerRecovering: (name) => `Not sent. ${name} is recovering their account; you can message them once it finishes.`,
    needsAction: NEEDS_ACTION,
  },
  relationship: {
    awaiting_acceptance: "Waiting for them to accept",
    accepted_unbound: "Setting up. Not verified yet; you can send once it's done.",
    establishing: "Almost ready",
    restored: "Restored copy: read-only, not verified. Ask for a new invite to chat.",
  },
  pressure: {
    notice: "Many strangers are asking. People you invited can still reach you.",
  },
  request: {
    heading: "Message request",
    unknownSender: "Not in your contacts",
    cardHint: "From a shared contact card. Accept only if you know them.",
    introducedBy: (n) => `Introduced by ${n}`,
    hint: "They opened your invite. Accept only if you know them.",
    unverified: "Unverified",
    accept: "Accept",
    ignore: "Ignore for now",
    block: "Block",
    added: "Added",
    undo: "Undo",
    addressHint: "From your public address. Accept only if you know them.",
    blockCancel: "Cancel",
    report: "Report",
    reportPrompt: "Report them? OM blocks them, then opens a private GitHub form with nothing from your chat.",
    reportConfirm: "Block and report",
    reportDone: "Blocked. You can now describe what happened.",
    reportLink: "Open the private report form",
    pending: "Working on it",
    done: "Done",
    rejected: withPrefix("Could not finish."),
    failed: "Something went wrong. Try again.",
  },
  notices: NOTICE_LABELS,
  attachments: {
    attach: "Attach a file",
    recordVoice: "Record a voice note",
    recordVideo: "Record a video message",
    shareLocation: "Share your location",
    live: liveEn,
    removeStaged: (name) => `Remove ${name}`,
    tray: "Ready to send",
    waiting: "Waiting to send the files",
    size: fileSize,
    fullQuality: "Send in full quality",
    fullQualityNote: "Includes hidden details, like where the photo was taken",
    heicAsFile: "HEIC goes as is, with hidden details like location",
    tooBig: (max) => (max === null ? "This file is too big to send" : `Too big. Send files up to ${fileSize(max)}.`),
    tooMany: (max) => `Up to ${String(max)} files at a time. Send these first`,
    refusal: (r) => {
      switch (r.error) {
        case "too_large": return r.max > 0 ? `Too big. Send files up to ${fileSize(r.max)}.` : "This file is too big to send";
        case "storage_full": return "No room for files right now. Try later.";
        case "no_blob_store": return "Files cannot be sent from here yet.";
        case "empty": return "That file is empty.";
        case "invalid": return "That file cannot be sent.";
        case "unsupported": return "This version of OM cannot send files here yet.";
        case "not_found": return "No longer available. Ask them to resend.";
        case "integrity_failure": return "Arrived damaged. Ask them to resend.";
        case "unavailable": return "Couldn't get the file. Check your connection.";
        case "asked_own_device": return "Asked your other device. Open OM there, then try again.";
      }
    },
    file: "File",
    uploading: "Uploading",
    keptUntil: (when) => `Kept for them until ${when}`,
    download: (name) => `Download ${name}`,
    downloading: "Downloading",
    photo: { open: "View", view: (name) => `View ${name}`, title: (n, total) => `Photo ${String(n)} of ${String(total)}`, previous: "Previous", next: "Next", zoom: "Zoom", save: "Save", close: "Close" },
    downloaded: "Download started",
    saved: "Saved",
    notSaved: "Not saved. Try again",
    formatDay: (ms) => shortDay.format(new Date(ms)),
    direct: {
      tooBigNotSent: (limit) => (limit === null || limit <= 0 ? "Not sent: too big" : `Not sent: too big. The limit is ${fileSize(limit)}.`),
      offer: "Send it straight to them while they're online. Nothing is kept.",
      send: "Send it straight to them",
      unavailable: "Direct sending isn't on this device yet",
      alone: "Send it on its own. Remove the other files.",
      waiting: "Waiting for them to be online",
      waitingNoWay: "Not sent. Direct sending isn't on this device yet.",
      sending: "Sending to them now",
      peerSaysReceived: "They say they have it. Waiting for their device to confirm.",
      delivered: "Their device has it. Nothing is kept.",
      notConfirmed: "They say they got it, but OM couldn't check. Resend if needed.",
      sendAgain: "Send again",
      notOffered: "No longer offered",
      withdraw: "Take it back",
      withdrawing: "Taking it back",
      availableWhileOnline: "Available while they are online",
      cannotGet: "This device can't receive direct files yet",
    },
    viewOnce: { toggle: "View once", hint: "Opens once. A screenshot can still keep it", groupHint: "Opens once each. A screenshot can still keep it", photo: "View once photo", video: "View once video", voice: "View once voice note", open: "Open once", opened: "Opened", closing: "You cannot open it again after you close this", noWords: "A view once message goes without words or a reply", failed: "It could not be opened. Try again" },
    gif: { play: "Play", stop: "Stop", playName: (name) => `Play ${name}`, stopName: (name) => `Stop ${name}` },
    voice: {
      recording: "Recording",
      elapsed: clock,
      stop: "Stop recording",
      discard: "Discard",
      note: "Voice note",
      review: "Listen before you send",
      play: "Play voice note",
      loading: "Opening voice note",
      denied: "Allow the microphone in your browser settings to record",
      failed: "Recording did not start. Try again.",
      nothing: "Nothing was recorded.",
      duration: clock,
    },
    videoNote: { recording: "Recording video", note: "Video message", review: "Watch before you send", play: "Play video message", loading: "Opening video message", denied: "Allow camera and microphone in your browser settings to record", failed: "Recording did not start. Try again." },
    linkPreview: { card: (host: string) => `Link preview from ${host}`, offer: "Add link preview", titleLabel: "Preview title", remove: "Remove preview", setting: { heading: "Link previews", label: "Offer a preview for links I send", hint: "OM never opens the link. Off in disappearing chats." } },
    location: {
      heading: "Share your location?",
      asking: "Finding where you are",
      confirm: "Sends where you are now, once",
      send: "Send location",
      cancel: "Cancel",
      denied: "Allow location in your browser settings",
      unavailable: "Couldn't find your location. Try again.",
      openInMaps: "Open in maps",
      card: "Location",
      accuracy: (m) => `About ${plural(m, "metre", "metres")}`,
      point: (lat, lon) => `${lat}, ${lon}`,
    },
  },
  richText: {
    opensExternally: "(opens a website outside OM)",
    unsupported: "[content this version cannot show]",
    truncated: "[message shortened]",
    attachment: "[attachment]",
    unsafeLink: "[link turned off]",
    showHidden: "Show hidden text",
    mentionsYou: "(mentions you)",
  },
  status: statusEn,
  schedule: {
    action: "Schedule for later", title: "Schedule this message", when: "Send at", confirm: "Schedule", cancel: "Cancel",
    deviceNote: "Sends while OM is open here, or next time you open it",
    pastTime: "Choose a time at least a minute from now.", tooMany: "You have too many scheduled messages. Cancel one first.", tooLong: "This message is too long to schedule.", listLabel: "Scheduled messages",
    item: (when) => `scheduled for ${when}`, cancelItem: (excerpt) => `Cancel scheduled message: ${excerpt}`, editItem: (excerpt) => `Edit scheduled message: ${excerpt}`,
    late: (excerpt) => `Sent late: ${excerpt}. This device was not open at the time.`, dropped: (excerpt) => `Not sent: ${excerpt}. The chat can no longer receive it.`, reply: "Reply", dismiss: "Dismiss",
    filesTooBig: "Too many files are waiting. Cancel one first.", filesWaiting: "Send or remove the files in the box first.", notHeld: "The files could not be kept on this device.",
  },
  mentions: {
    listLabel: "People you can mention",
    matches: (count) => (count === 1 ? "1 person matches" : `${String(count)} people match`),
    none: "No one matches",
    sameName: (name, index, of) => `${name} (${String(index)} of ${String(of)})`,
    everyone: "Everyone in this group",
    you: "(mentions you)",
  },
};

const METHOD: Readonly<Record<WrappingMethod, string>> = {
  "webauthn-prf": "Protected by a passkey: fingerprint, face, code or password manager.",
  "device-key": "Your chats open here without a fingerprint or code",
};
const WRAPPING_REASON: Readonly<Record<WrappingReason, string>> = {
  prf_verified: "Your passkey works for locking data.",
  device_key_requested: "A browser-held key was chosen.",
  webauthn_absent: "No passkeys here, so the browser holds the key.",
  prf_not_enabled: "Your passkey can't lock data, so the browser holds the key.",
  prf_no_output: "Your passkey couldn't lock data, so the browser holds the key.",
  webauthn_create_failed: "Couldn't make a passkey, so the browser holds the key.",
  webauthn_get_failed: "Couldn't check your passkey, so the browser holds the key.",
};
const LIMITS: Readonly<Record<LimitCode, string>> = {
  secure_surface_unavailable: "Screenshots and recording can't be blocked here.",
  backup_exclusion_unavailable: "OM data may be in device backups.",
  clipboard_sensitive_unsupported: "Other apps can read what you copy.",
  clipboard_unavailable: "Copying is not available here.",
  notification_removal_unavailable: "OM cannot remove notifications after they appear.",
  notification_removal_partial: "OM can only sometimes remove notifications after they appear.",
  input_privacy_partial: "This browser may learn from what you type.",
  input_privacy_unavailable: "This browser's suggestions can see your typing.",
  background_push_none: "OM cannot alert you while it is closed.",
  local_discovery_not_automatic: "Nearby devices are not found automatically.",
  local_discovery_unavailable: "Finding nearby devices is not available here.",
  call_system_integration_unavailable: "Calls will not show in your phone's call screen.",
};
const STAGE: Readonly<Record<VaultStage, string>> = {
  enroll_create: "Confirm once more to create your passkey.",
  enroll_verify: "Confirm once more to check your passkey.",
  unlock: "Confirm once more to unlock.",
  rotate_unwrap: "Confirm once more to change the lock.",
};
const VAULT_ERROR: Readonly<Record<VaultErrorReason, string>> = {
  invalid_profile_id: "That identity is not valid.",
  invalid_purpose: "That use of the lock is not valid.",
  invalid_key: "That key is not valid.",
  not_found: "No locked data was found for this identity.",
  corrupt: "Your chats on this device are damaged.",
  locked: "Your chats are locked. Open them first.",
  already_exists: "This browser already has chats saved for this person.",
  conflict: "Another OM window is doing this. Close it and try again.",
  needs_user_gesture: "Press the button again to continue.",
  ceremony_failed: "The passkey prompt didn't finish.",
  prf_unavailable: "Your passkey could not protect your chats.",
  unwrap_failed: "Your chats could not be opened.",
  unsupported_factor: "That way of opening your chats is not supported here.",
  passphrase_required: "Enter your password to open your chats.",
  wrong_passphrase: "That password is not right. Try again.",
  unsupported_platform: "This browser can't protect your chats. Try another one.",
  malformed: "Your protected chats could not be read.",
  unsupported_version: "Your chats were saved by a newer version of OM. Update OM to open them.",
  wrong_purpose: "The locked data was used in the wrong place.",
  integrity_failure: "A safety check failed, so OM didn't open your chats.",
  crypto_failed: "This browser could not finish protecting your chats.",
  storage_failed: "This browser could not save your chats.",
  delete_unverified: "OM could not confirm the data was removed.",
};
/** What a probe of a typed address can say, shared by Settings > Message delivery and the first-run setup page. */
const HOME_INVALID: HomeCopy["invalid"] = {
  malformed: "Not a web address. Start with https://.",
  not_https: "Start the address with https://.",
  credentials: "The address cannot contain a username or password.",
  query_or_fragment: "Remove the ? or # and what follows.",
};

const HOME_RESULT: HomeCopy["result"] = {
  ok: (id) => `This address answered and calls itself \u201c${id}\u201d.`,
  health: {
    healthy: "It reports that it is working normally.",
    degraded: "Reduced service: messages may be late.",
    unhealthy: "It says it isn't working. Try later.",
    unknown: "It doesn't say whether it's working.",
  },
  unreachable: "Couldn't reach it. Check the address and your connection.",
  failing: (status) => `Server error (${String(status)}). Try again later.`,
  notAHome: "This address answered, but it is not an OM Beacon.",
  wrongVersion: (offered) => `OM doesn't understand this Beacon's version${offered === "" ? "" : ` (it offers: ${offered})`}. Update OM or pick another.`,
  noMailbox: "This Beacon does not deliver messages, so it cannot be used here.",
};

const https = (hostAndPath: string): string => ["https", hostAndPath].join("://");
const OBSERVER: Readonly<Record<HomeObserverCode, string>> = {
  sponsor_sees_metadata: "Whoever runs your Beacon can see who talks to whom and when, never what is said",
  host_sees_metadata: "Your Beacon can see who talks to whom and when, never what is said",
  host_sees_ciphertext: "Your Beacon only ever holds your messages locked",
  no_third_party: "Nobody else sits between you and your Beacon",
};
const ORIGIN: Readonly<Record<ClientOriginChoiceCode, string>> = {
  default_origin: "You use OM from its usual web address",
  independent_origin_available: "You can also run OM from your own web address",
  independent_origin_active: "You run OM from your own web address",
};

/** The optional photo circle (ADR-0357), on the setup name screen and in Settings > Profile. */
const PHOTO_PICKER = {
  add: "Add a photo",
  change: "Change your photo",
  remove: "Remove photo",
  notAPicture: "OM can\u2019t open that file. Choose a JPG, PNG or WebP",
  heicUnsupported: "HEIC photos don\u2019t open here. Use a JPG, PNG or screenshot",
  tooLarge: "Too big. Choose a picture under 60 MB",
  crop: { title: "Move and zoom", area: "Your picture. Drag it or use the arrow keys, and plus or minus to zoom", zoom: "Zoom", use: "Use photo", cancel: "Cancel" },
} as const;

const onboardingBase: OnboardingCopy = {
  frame: { brand: "OM", beta: "Beta", step: (n, total) => `Step ${String(n)} of ${String(total)}` },
  welcome: {
    heading: "Welcome to OM",
    body: "Private chats, ready in seconds",
    start: "Get started",
  },
  protect: {
    heading: "What should we call you?",
    action: "Let's chat",
    actionHint: "You may be asked to confirm next, to lock your chats",
    working: "Setting things up",
    passkeyUser: { name: "OM", displayName: "OM" },
    defaultProfileLabel: "Me",
    name: {
      label: "Your name",
      missing: "Type your name first.",
      tooLong: (max) => `Use ${String(max)} letters or fewer.`,
    },
    photo: PHOTO_PICKER,
    resultHeading: "How your chats are protected",
    moreOptions: "More options",
    method: METHOD,
    reason: WRAPPING_REASON,
    reducedAtRest: "Weaker here: whoever gets into your passkey\u2019s sync account could open your chats",
    deviceKeyLimit: "No fingerprint or code here, so a copy of this browser's data could open your chats",
    nativeRecommended: "The OM app, when it\u2019s out, protects more",
    limitsHeading: "What this browser cannot do",
    limits: LIMITS,
    needsGesture: STAGE,
    continueCeremony: "Continue",
    waiting: {
      body: "Confirm on this device",
      slow: "No prompt? Skip it",
      skip: "Skip the prompt",
    },
    errors: VAULT_ERROR,
    retry: "Try again",
    existing: {
      already_exists: "This browser already has OM chats. Open them with your safety code.",
      corrupt: "The OM chats here are damaged. Try your safety code.",
    },
    openRecovery: "Use my safety code",
    profileFailed: "Your OM account could not be set up.",
    retryProfile: "Try again",
    passphrase: {
      toggle: "Also add a password of my own",
      hint: "A second lock, typed each time you open OM",
      warning: "Forget it and these chats can't be opened. Your safety code still gets your account back.",
      label: "Password",
      confirmLabel: "Type it again",
      tooShort: (min) => `At least ${String(min)} characters. A few random words work well.`,
      mismatch: "The passwords don\u2019t match",
      slowNote: "Opens a bit slower, and copied browser data stays locked",
    },
  },
  recovery: {
    heading: "Your safety code",
    body: "Gets your account back if you lose this device. Write it on paper; it shows only once.",
    shownAnnouncement: "Your safety code is now on screen.",
    keyLabel: "Safety code",
    group: (n, total) => `Group ${String(n)} of ${String(total)}`,
    loading: "Preparing your code",
    unavailable: "The code is no longer available. Go back and start again.",
    copy: "Copy code",
    copied: "Copied. Save it, then clear your clipboard.",
    copyUnavailable: "This browser can't copy. Write the code down.",
    copiedOpen: "Copied. Save it, then clear your clipboard: other apps can read it.",
    copyFailed: "Couldn't copy. Write the code down.",
    toVerify: "I wrote it down",
    verifyHeading: "Check what you wrote",
    second: {
      step: (n) => `Code ${String(n)} of 2`,
      heading: "Relationship code (contacts only)",
      body: "Brings your contacts back. Write it on a second paper and keep it apart; it shows only once.",
      shownAnnouncement: "Your Relationship code is now on screen.",
      keyLabel: "Relationship code (contacts only)",
    },
    verifyBody: "Type these groups from your written copy",
    verifyField: (n) => `Group ${String(n)}`,
    showAgain: "Show the code again",
    saved: "Confirm",
    confirming: "Checking",
    confirmFailed: "That didn't match. Check your copy and try again.",
  },
  invite: {
    heading: "Invite someone to chat",
    share: "Share invite link",
    shareTitle: "Chat with me on OM",
    shareText: "Open this to chat with me privately",
    shareFailed: "Couldn't share. Copy the link instead.",
    copyLink: "Copy link",
    copied: "Link copied, go share it",
    copyFailed: "Couldn't copy. Select the link and copy it.",
    sharedByCopy: "Link copied, go share it",
    linkLabel: "Your invite link",
    autoAdd: "Add them without asking",
    autoAddHint: "First to open it, within a day. Turn off if others might see it",
    expires: (ms) => `Expires ${timeFormat.format(ms)}`,
    showQr: "Show my QR",
    qrLabel: "QR code for your invite",
    qrScreen: {
      title: "My QR code", making: "Making your code", share: "Share image", save: "Save image",
      askFirst: "Pictures get shared, so OM asks before adding whoever scans this", imageFailed: "That did not work. Try again", retry: "Try again",
    },
    scan: "Scan QR code",
    scanDenied: "Camera not allowed. Paste a link instead.",
    scanNothing: "No code found. Try again or paste a link.",
    acceptHeading: "Accept an invitation",
    acceptLabel: "Invitation link",
    haveInvite: "Have an invite?",
    accept: "Accept invitation",
    parseError: {
      empty: "Paste a link first.",
      too_long: "Too long to be an OM invitation",
      malformed: "That isn't an OM invitation",
    },
    rejected: withPrefix("Invitation not accepted."),
    failed: "Something went wrong. Try again.",
    queued: "Saved here, not sent yet. It goes out when OM reconnects.",
    skip: "Skip for now",
  },
  incoming: {
    heading: "Accept this invite?",
    body: "Accept only if you know who sent it",
    accept: "Accept invite",
    decline: "Not now",
    accepting: "Sending your answer",
    parseError: "This link doesn't work. Ask for a new one.",
    rejected: {
      invalid: "This link doesn't work. If it isn't your own invite, ask for a new one.",
      unsupported: "This version of OM can't use that invite",
      unauthorized: "This invite isn't for you. Ask for a new one.",
      revoked: "They cancelled this invite. Ask for a new one.",
      expired: "This invite expired. Ask for a new one.",
      stale_state: "Something changed. Try again.",
      conflict: "Already accepted. The chat appears once they approve.",
      policy_denied: "This invite can't be used here. Ask for a new one.",
      quota: "Busy right now. Try again soon.",
      rate_limited: "Too many tries. Wait a minute and try again.",
      integrity_failure: "This link is damaged. Ask them to send it again.",
      unavailable: "Can't reach the service. Check your connection.",
      not_found: "Invite not found. It may be used or cancelled. Ask for a new one.",
      too_large: "This invite is too big. Ask for a new one.",
      peer_recovering: "They're recovering their account. Try again later.",
      beacon_too_old: "Update your Beacon first: open Settings, then Your Beacon.",
      not_beacon_owner: "Only the device you set your Beacon up on can do this.",
    },
    failed: "Something went wrong. Try again.",
    queued: "Still sending. Keep this open.",
  },
  home: {
    toggle: "What is a Beacon?",
    heading: "About your Beacon",
    loading: "Loading",
    loadFailed: "Couldn't load these facts",
    intro: "A Beacon passes your locked messages along. It can't read them.",
    tier: (tier) => (tier === "none" ? "No Beacon yet, so OM can't send anything" : "A Beacon is set up"),
    observers: OBSERVER,
    migrationAvailable: "You can move to a different Beacon later",
    migrationUnavailable: "Moving to a different Beacon isn't available yet",
    origin: ORIGIN,
  },
  relay: {
    // Operator, 2026-12-19: "the onboarding should be clean": a title and big choices, explanations only behind each choice's info button.
    heading: "Let\u2019s set up your Beacon",
    otherWays: "Other ways",
    useExisting: {
      choice: "I already use OM",
      line: "Add this device to your account",
      checking: "Looking for your Beacon\u2026",
      failed: {
        not_a_link: "This link doesn't work here. Show a new code on your other device.",
        unreachable: "Your Beacon didn't answer. Check your connection.",
        too_old: "On your other device, update your Beacon in Settings, then try again",
        failed: "Couldn't save your Beacon. Try again.",
      },
    },
    learnMore: "Learn more",
    advancedIntro: "Coming later",
    later: { items: ["Install on your own server"] },
    // ADR-0186 decision 2: the only place a vendor is named. The copy test (en.test.ts) allows provider names in this group and nowhere else.
    cloudflare: {
      steps: [
        "Copy your setup value.",
        "Open Cloudflare setup and sign in. Connect GitHub or GitLab if it asks.",
        "Paste your OM setup value in the OM_ADMISSION box, then deploy.",
        "Copy the address that ends in workers.dev and paste it below.",
      ],
      addressExample: "The address looks like https://om-relay.your-name.workers.dev",
      protect: "Add a passkey to that Cloudflare account: whoever gets in can change your Beacon.",
      open: "Open Cloudflare setup",
      opensNewTab: "(opens in a new tab)",
      openAgain: "Stuck? Open Cloudflare setup again. Check what the new tab asks you to do. Your setup value stays the same.",
      help: {
        heading: "If setup stops",
        repositoryAccess: "Stopped after picking repositories? Check the access, or use a separate GitHub account.",
        gitLabUnavailable: "No GitLab choice? See Before you start.",
        quota: "Free plan limit? Check Cloudflare, wait for the reset and try again.",
        failed: "Deploy failed? Fix Cloudflare's last error and try again.",
        wrongValue: "Value rejected? Copy it again from OM.",
      },
      accounts: {
        heading: "Before you start",
        intro: "You need two free accounts.",
        cloudflare: {
          heading: "1. A Cloudflare account",
          body: "Make a free one at cloudflare.com, or sign in. Stop if it asks for payment details.",
        },
        git: {
          heading: "2. A GitHub or GitLab account",
          body: "Sign in to GitHub, or GitLab if Cloudflare offers it.",
          shareAdvice: "To keep your other projects separate, use a new free GitHub account just for this. If you grant access to all repositories, do it on that separate account. GitLab has not been tested yet.",
        },
        unverified: "Other companies run these pages; we have not yet walked through every screen.",
        confirm: "I have it",
        confirmed: "Confirmed",
        next: "Continue",
        nextWaiting: "Press I have it for both.",
        back: "Back",
      },
      // ADR-0349: setup with a Cloudflare sign-in and no GitHub or GitLab account. ADR-0130 rule 2: the permission is described as
      // covering every Worker in the account; operator 2026-12-20: that goes behind the info button, the card stays short.
      signIn: {
        heading: "Continue to Cloudflare",
        line: "Free. You can sign in there with Google or Apple",
        intro: "OM sets up your Beacon in your free Cloudflare account. No GitHub needed.",
        permission: "During setup, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. OM changes nothing you have, then gives the permission back. The steps pass through OM's website, which keeps nothing.",
        account: "No account? Make a free one there. Stop if Cloudflare asks for payment details.",
        calls: "OM also turns on help for calls, so big group calls work on more networks. 1,000 GB a month is free; OM stops at 900. In direct calls, Cloudflare sees your internet address and when you call. The keys pass through OM's website, which keeps nothing. The permission covers all your Cloudflare Realtime; OM changes only what it makes.",
        callsOff: "Help for calls stayed off, so some calls may fail. Try again under Your Beacon in Settings.",
        storage: "OM also makes space for your files, if your account has Cloudflare's R2 storage. You can switch that off on Cloudflare's screen. The permission covers all your storage buckets; OM touches only its own.",
        learnMore: "More about this sign-in",
        start: "Continue to Cloudflare",
        // Shown on the loading screen while it works (operator, 2026-12-20): light wording, one line per real step, no jargon.
        opening: "Taking you to the sign-in page",
        steps: {
          signing_in: "Signing you in",
          release: "Making sure it's the real deal",
          deploying: "Setting up your spot. This takes a minute",
          checking: "Checking that it works",
          saving: "Locking it in. Almost done",
        },
        chooseHeading: "Your accounts",
        chooseIntro: "Choose the account to use",
        use: (name: string) => `Use ${name}`,
        notAnswering: "Set up, not answering yet. Give it a minute or two.",
        address: (baseUrl: string) => `Its address: ${baseUrl}`,
        checkAgain: "Check again",
        failed: {
          declined: "You didn't allow it, so nothing was set up. Try again or use Other ways.",
          refused: "The sign-in turned OM down. That's on us, not yours. Use Other ways.",
          expired: "Sign-in didn't finish. Sign in again.",
          sign_in: "Sign-in didn't finish. Try again soon, or use Other ways.",
          blocked: "This browser couldn't finish, so nothing changed. Use Other ways.",
          release: "OM couldn't check its files are signed, so nothing was set up. Try later.",
          no_account: "No account found. Sign in at cloudflare.com once, then try again.",
          no_free_name: "Too many OM Beacons. Remove one at cloudflare.com, then try again.",
          not_confirmed: "Nothing changed. Sign in with the account you want.",
          wrong_account: "Wrong account. Sign in with the one your Beacon is in.",
          cannot_update: "Can't update from here. Nothing changed.",
          same_account: "Your main Beacon is in this account, so use another for a backup.",
          calls_refused: "Cloudflare kept call help off, so nothing changed. It may want payment details; OM never adds them.",
          storage_refused: "Cloudflare gave no storage, so nothing changed.",
          maybe_changed: "Lost the answer; your Beacon may have changed. Sign in again to finish.",
          deleted_not_made: "Old Beacon deleted, new one unfinished. Sign in again.",
          deploy: "Setup didn't finish. Nothing you had changed. Try again soon.",
          save: "Set up, but not saved on this device. Try again.",
          start: "Couldn't open the sign-in page. Try again.",
        },
        revokeFailed: "OM couldn't give the permission back. Remove OM from your Cloudflare connected apps.",
        ready: "Your Beacon is all set",
        continue: "Continue",
        again: "Try signing in again",
        back: "Back",
        details: "Details",
        // ADR-0376: the account already has an OM Beacon this device did not make.
        existing: {
          heading: "You already use OM",
          body: "Nothing new was made. Add this device to your OM instead.",
          addHint: "On your other device: Settings, Devices, Add a device",
          add: "Add this device",
          lost: "I lost my other device",
          startOver: "Start over on this Beacon",
          separate: "Someone else uses this Cloudflare account",
          guestBody: "Your Cloudflare account already has an OM Beacon. This new OM can\u2019t join it as it is. Use the old one, or keep this one separate.",
          guestFinish: "Finish this one separately",
          guestUseExisting: "Use my existing OM instead",
          confirm: {
            recover: {
              heading: "Get back into your Beacon",
              body: "This device takes over, and your other devices lose control. Data stays.",
              yes: "Take over this Beacon",
              no: "Back",
            },
            start_over: {
              heading: "Delete this Beacon and start over",
              body: "Everything on it is lost: undelivered messages, guests' mailboxes, channel pages and your recovery record. Other devices stop working with it. No undo.",
              yes: "Delete and start over",
              no: "Keep it",
            },
          },
          choose: {
            heading: "Which Beacon?",
            body: { recover: "Your account has more than one. Pick the one to take over.", start_over: "Your account has more than one. Pick the one to delete." },
            changed: (at: number) => `Last changed ${dayFormat.format(at)}`,
            nth: (n: number) => `Beacon ${String(n)}`,
            pick: { recover: "Take over this one", start_over: "Delete and start over" },
            back: "Back, change nothing",
            all: {
              button: "Delete all and start new",
              heading: "Delete all of these?",
              body: "Everything on them is lost: undelivered messages, guests' mailboxes, channel pages and your recovery records. Devices that use them stop working. No undo.",
              yes: "Delete all and start new",
              no: "Keep them",
            },
          },
          act: { recover: (script: string) => `Take over ${script}`, start_over: (script: string) => `Delete ${script} and start over` },
          // The second sign-in is for another account or Beacon than the one confirmed: both are named, and nothing happened yet.
          other: {
            heading: "This is a different Beacon",
            body: (here: { readonly account: string; readonly script: string }, before?: { readonly account: string; readonly script?: string }) =>
              `You are now signed in to ${here.account}, and the Beacon there is ${here.script}. ${before === undefined ? "OM can\u2019t tell which one you chose before." : `Before, you chose ${before.script === undefined ? "a Beacon" : before.script} in ${before.account}.`} Nothing was changed.`,
            no: "Stop, change nothing",
          },
        },
      },
      otherWay: "Set up with Cloudflare and GitHub",
      otherWayLine: "Free. Needs a free GitHub account too.",
      otherWayInfo: [
        "Cloudflare copies OM's Beacon to your GitHub and runs it. You paste one value.",
        "GitLab may work too, but we have not tried it yet.",
      ],
      otherWayMore: "More about setting up with GitHub",
      notReady: "Not ready yet. Have a Beacon? Type its address below.",
      fixValue: "Fix in Cloudflare: Workers & Pages, your Beacon, Settings, Variables and Secrets. Set OM_ADMISSION to your OM setup value above, save, wait a minute and check again.",
    },
    setup: {
      heading: "Set up your Beacon",
      valueLabel: "Your setup value",
      valueNote: "Not a secret. It lets only you add to your Beacon.",
      preparing: "Making your setup value",
      prepareFailed: "Couldn't make your setup value. Go back and try again.",
      copy: "Copy setup value",
      copied: "Setup value copied",
      copyFailed: "Couldn't copy. Select the value and copy it.",
      addressLabel: "Address of your Beacon",
      addressHint: "OM checks it first",
      setupValueInAddress: "That's your setup value. Paste the workers.dev address.",
      check: "Check and continue",
      checking: "Checking the address",
      saveFailed: "Couldn't save this address. Nothing changed.",
      notLocked: "This Beacon doesn't check your setup value, so anyone with its address could use it",
      justDeployed: "Just deployed? Give it a minute, then check again.",
      wrongPageInAddress: "That's a setup page. Paste your Beacon's address, ending in workers.dev.",
      welcomeBack: "Welcome back. Same setup value. Once deployed, paste its address below.",
      back: "Back",
    },
    invalid: HOME_INVALID,
    result: HOME_RESULT,
  },
};

export const shellLabels: ShellLabels = {
  navigation: "Main navigation",
  list: "Conversations",
  detail: "Open conversation",
  skipToContent: "Skip to content",
};

export const switcherLabels: ProfileSwitcherLabels = { group: "Identities", current: "current" };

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
  };
  /** Settings > Your Beacon > What your Beacon can see. Plain facts from the metadata design; no security claims. */
  readonly beaconSees: { readonly heading: string; readonly cannot: string; readonly sees: readonly string[]; readonly runner: string; readonly beta: string };
  /** Settings > Chats and storage > Space used. */
  readonly storageUsed: { readonly heading: string; readonly used: (amount: string) => string; readonly unknown: string; readonly kept: string; readonly mayClear: string; readonly where: string };
  readonly settingsAdvanced: {
    readonly diagnostics: { readonly heading: string; readonly intro: string; readonly copy: string; readonly copied: string; readonly copyFailed: string; readonly lines: { readonly version: string; readonly build: string; readonly platform: string; readonly installed: string; readonly online: string; readonly offlineReady: string; readonly storage: string; readonly theme: string }; readonly yes: string; readonly no: string; readonly unknown: string };
    readonly editAll: { readonly heading: string; readonly warning: string; readonly search: string; readonly none: (query: string) => string; readonly current: string; readonly default: string; readonly noValue: string; readonly actionKind: string; readonly reset: string; readonly isDefault: string; readonly open: string; readonly tier: (n: number) => string; readonly onPage: (page: string) => string };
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
  not_authorized: "You are not allowed to do that in this group.",
  group_full: "This group is full.",
  bot_link_invalid: "That is not a bot link OM can read.",
  bot_link_expired: "That bot link has ended. Ask for a new one.",
  bot_link_unavailable: "OM can't reach the bot's link now. Try again in a moment.",
  bot_needs_main_device: "Add or withdraw bots from your main device.",
  bot_changed: "This bot's keys differ from the ones this group knows, so OM did not add it.",
  room_uses_queue: "Turn off Beacon delivery before adding a bot.",
  no_beacon: "This needs your own Beacon.",
  beacon_too_old: "Update your Beacon first.",
  beacon_full: "Your Beacon has no room for another group.",
  unavailable: "Your Beacon didn’t answer. Try again in a moment.",
  large_rooms_off: "This version can’t do this yet.",
  group_profile_small: "This group is too old for this.",
  bad_title: "Choose a different title.",
  no_rights_chosen: "Choose at least one thing they can do.",
  relationship_not_active: "Add people you already chat with.",
  already_member: "Already in the group or invited.",
  unknown_group: "This group is not here anymore.",
  unknown_invite: "That invitation is not here anymore.",
  unknown_relationship: "Add people you already chat with.",
  not_a_member: "That person is not in this group.",
  last_admin: "A group needs at least one admin.",
  role_exceeds_ceiling: "Only an owner can do that.",
  target_in_charge: "Only an owner can do that to an owner.",
  target_is_self: "You cannot do that to yourself.",
  bad_time: "Choose a later time, at most a year from now.",
  bad_timer: "That time is not available.",
  governance_all_timed_out: "End the pause of another owner first.",
  banned: "They are blocked from this group. Unblock them first.",
  links_not_allowed: "You cannot send links in this group right now.",
  slow_mode: "People wait between messages here. Try again in a moment.",
  invite_expired: "That invitation ran out. Invite them again.",
  inviter_not_authorized: "Whoever invited them can no longer add people.",
  removed_since_consent: "They were removed after they said yes. Invite them again.",
  key_package_expired: "Their answer is too old to use. Invite them again.",
  governance_would_empty: "Choose who takes over before you leave.",
  invalid_name: "Give the group a different name.",
  empty_message: "Write something to send.",
  commit_in_flight: "The group is being updated. Try again in a moment.",
  group_leaving: "You are leaving this group, so you cannot send to it.",
  journal_busy: "The group is being updated. Try again in a moment.",
  groups_unavailable: "Groups are not available on this device yet.",
  loosening_needs_confirmation: "Confirm first: it makes the group less strict. Nothing changed.",
  quorum_not_supported: "Needs several admins to agree, which OM can't collect yet. Nothing changed.",
  room_too_large: "This group is full. Nothing changed.",
  setting_not_reachable: "That setting cannot be changed here. Nothing changed.",
  security_profile_reserved: "That protection level is not available.",
  unsupported: "That is not available on this device yet.",
  // Group links (ADR-0373).
  bad_name: "Give the link a shorter, plain name.",
  bad_limit: "Enter a whole number of people, or leave it empty.",
  no_home: "Finish setting up OM on this device first, then try again.",
  too_many_links: "Too many links here. End one first.",
  // Communities (ADR-0415).
  in_another_community: "Already in another community. Take it out first.",
  maker_not_here: "Its admin is not in this group, so you cannot ask from here",
  already_joined: "You are already in it",
  too_many: "That is as many as this community can hold.",
  room_has_service_member: "Not possible while the group has a bot or a bridge.",
  no_controller_head: "Open OM on your main device first.",
  link_unknown: "That link has ended.",
  already_answering: "You already answer this link.",
  bad_link: "This is not a group link that OM can read. Ask for a new one.",
  link_expired: "This link has ended.",
  already_asked: "You already asked to join. Waiting for an admin.",
  too_many_waiting: "Too many pending requests. Withdraw one first.",
  profile_unsupported: "Update OM to join this group, then open the link again.",
};
/** "about 6 PM", or "about Tue 6:30 PM" on another day: an end is never promised to the minute it says (ADR-0371). */
const aboutWhen = (ms: number): string => {
  const at = new Date(ms);
  const sameDay = at.toDateString() === new Date().toDateString();
  return `about ${new Intl.DateTimeFormat("en", { ...(sameDay ? {} : { month: "short", day: "numeric" }), hour: "numeric", ...(at.getMinutes() === 0 ? {} : { minute: "2-digit" }) }).format(at)}`;
};
const listAnd = (list: readonly string[]): string => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${String(list.at(-1))}`);
const listOr = (list: readonly string[]): string => { const items = [list].flat(); return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${String(items.at(-1))}`; };
const duration = (seconds: number): string => {
  const [n, unit] = seconds % 604800 === 0 ? [seconds / 604800, "week"] : seconds % 86400 === 0 ? [seconds / 86400, "day"] : seconds % 3600 === 0 ? [seconds / 3600, "hour"] : [Math.max(1, Math.round(seconds / 60)), "minute"];
  return `${String(n)} ${unit}${n === 1 ? "" : "s"}`;
};
/** The wait and the failure when groups are loaded for the first time on a device (the module is fetched on demand, ADR-0187). */
/** Settings > Chats and storage > Your own storage (ADR-0419). */
export const storagePoolCopy = {
  heading: "Your own storage",
  intro: "Keep files from your chats in storage you own. It only ever holds them sealed",
  recoveryKey: "Recovery key",
  turnOn: "Turn on",
  working: "Copying…",
  back: { summary: "Get my files back", secret: "Recovery key or files code", beacon: "From my Beacon", action: "Get files back" },
  code: { heading: "Write this code down. Without it your files cannot be got back", done: "I wrote it down" },
  places: {
    heading: "Where files are kept",
    beacon: "My Beacon",
    useBeacon: "Use my Beacon",
    beaconNote: "Needs R2 turned on in your Cloudflare account. Cloudflare may ask for a payment card",
    needTwo: "Add two places so every file has two copies",
    unreachable: "Can't reach it",
    full: "Full",
    remove: "Remove",
    removeNamed: (name: string): string => `Remove ${name}`,
  },
  s3: {
    summary: "Add S3 storage or a NAS",
    address: "Address, like https://host/bucket",
    accessKey: "Access key",
    secretKey: "Secret key",
    region: "Region (if it has one)",
    note: "The keys stay on this device. The storage must allow this app to reach it (CORS)",
    add: "Add",
  },
  cap: "Use at most (GB)",
  drive: {
    use: "Use Google Drive",
    note: "Google gets only sealed files, and OM sees only the files it makes there",
    back: "From Google Drive",
    signedOut: "Signed out",
    signIn: "Sign in",
    signInNamed: "Sign in to Google Drive",
    elsewhere: "Can't be used in this app",
    returned: "Done. You can close this window",
  },
  files: {
    heading: "Kept files",
    none: "Open a chat, hold a message with a file and choose Keep in my storage",
    unnamed: "File",
    copies: (n: number): string => (n >= 2 ? `${String(n)} copies` : n === 1 ? "Only 1 copy" : "Not copied yet"),
    removeNamed: (name: string): string => `Remove ${name} from my storage`,
  },
  off: { summary: "Turn off", note: "This device forgets your storage. What is stored there stays", action: "Turn off on this device" },
  problems: {
    unreachable: "Can't reach that storage",
    unauthorized: "The storage did not accept those keys",
    invalid: "Check the address, keys and size",
    declined: "Google sign-in didn't finish",
    other_account: "That is a different Google account",
    wrong_key: "That key does not match",
    not_found: "Nothing of yours was found there",
    off: "Storage is off",
    already_on: "Storage is already on",
    no_recovery_key: "This account has no recovery key",
    not_kept: "This file can't be kept",
    full: "That storage is full",
  },
} as const;

export const groupsLoadCopy = {
  title: "Getting groups ready",
  loading: "Getting groups ready",
  loadingNote: "Once per device. Your chats stay.",
  failedHeading: "Groups could not start",
  failed: {
    unavailable: "Couldn't download. Check your connection.",
    refused: "Wrong version. Reload and try again.",
  },
  retry: "Try again",
  close: "Close",
} as const;
export const groupsCopy: GroupsCopy = {
  agents: {
    theirs: (name) => `${name} uses an AI agent that can read this group.`,
    theirsWrites: (name) => `${name} uses an AI agent that can read this group and help write replies.`,
    theirsSends: (name) => `${name} uses an AI agent that can read this group and send messages in it on its own.`,
    yours: "Your AI agent can read this group.",
    yoursWrites: "Your AI agent can read this group and help write replies.",
    yoursSends: "Your AI agent can read this group and send messages in it on its own.",
  },
  poll: {
    create: "Create a poll", title: "New poll", question: "Question", questionPlaceholder: "Ask the group", option: (n) => `Option ${String(n)}`, addOption: "Add an option", removeOption: (n) => `Remove option ${String(n)}`,
    duplicate: "Each option must be different.", multiple: "People can choose more than one answer", visibilityLabel: "Show the results",
    visibility: { immediate: "At once", after_vote: "After a person has voted", after_close: "When the poll is closed" },
    notSecret: "Votes aren't secret: the group's devices can read them", submit: "Create poll", cancel: "Cancel", close: "Close poll",
    chooseOne: "Choose one", chooseMany: (n) => `Choose up to ${String(n)}`, vote: "Vote", changeVote: "Change vote", takeBack: "Take back my vote", votes: (n) => (n === 1 ? "1 vote" : `${String(n)} votes`),
    voters: (n) => (n === 1 ? "1 person has voted" : `${String(n)} people have voted`), hiddenUntilVote: "Results show after you vote.", hiddenUntilClose: "Results show when the poll is closed.",
    closed: "Poll closed", closeConfirm: "Close this poll for everyone?", closeNow: "Close for everyone", keepOpen: "Keep open", yourChoice: "(your choice)", failed: "That didn't go through. Try again.",
  },
  mentions: conversationCopy.mentions,
  richText: conversationCopy.richText,
  list: { mark: (n) => `Group, ${String(n)} ${n === 1 ? "person" : "people"}`, noActivity: "Say the first hi" },
  newGroup: {
    action: "New group", close: "Close", nameLabel: "Group name (optional)", namePlaceholder: "For example, Family",
    unnamed: (names) => { const n = Array.from(names); return n.length === 0 ? "New group" : n.length === 1 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1] ?? ""}`; },
    pick: "Choose people", nobody: "Invite someone to chat first",
    selected: (n) => `${String(n)} chosen`, create: "Create group", creating: "Creating…",
    consent: "People are added only if they say yes",
    adminsOnly: "Only admins can send messages",
  },
  protection: {
    legend: "Protection", summary: (level) => `Protection: ${level}`,
    levels: {
      1: { label: "Recommended", line: "Anyone can add people, who join right away" },
      2: { label: "Hardened", line: "Only admins add people, and approve each one" },
      3: { label: "Maximum Privacy", line: "Hardened, plus admins approve each member's new device" },
    },
    custom: "Custom",
    later: "Stricter any time. Less strict is asked first, and everyone is told.",
  },
  rejoin: {
    ask: "Ask to rejoin",
    contact: "Who is in the group?",
    choose: "Choose a contact",
    room: "Group name",
    send: "Send request",
    pending: (room) => `Waiting for an invitation to ${room}`,
    review: (name) => `${name} wants to rejoin`,
    invite: "Invite again",
    decline: "Not now",
    working: "Getting the invitation ready…",
    sendFailed: "The request couldn’t be sent. Try again.",
    inviteFailed: "The request is still here. Try again later.",
    policyPending: "Needs someone who can invite",
  },
  invites: {
    heading: "Group invitations",
    from: (who, group) => (who === "" ? `You are invited to ${group}` : `${who} invited you to ${group}`),
    hint: "Everyone will see you joined.",
    join: "Join", decline: "No thanks", joining: "Joining…", declined: "Declined. Nobody was told.", joined: "You\u2019re in, welcome to the group",
    waiting: {
      title: (g) => `Waiting to join ${g}`, body: "It appears once you're let in",
      remove: "Remove", removeLabel: (g) => `Remove the card for ${g}`, removeAsk: "Remove this card?",
      removeNote: "Clears it here only. If let in later, the group still appears.", keep: "Keep",
    },
  },
  held: {
    heading: "Group invitations waiting",
    title: (n) => (n === 1 ? "You have a group invitation" : `You have ${String(n)} group invitations`),
    from: (who, group) => (who === "" ? `You are invited to ${group}` : `${who} invited you to ${group}`),
    received: (ms) => `Received ${sentAt(ms)}`,
    body: "You're not in the group yet; nobody there has been told anything",
    open: (n) => (n === 1 ? "Open invitation" : "Open invitations"),
    more: (n) => `and ${String(n)} more`,
    overflow: {
      title: "Some group invitations couldn't be kept",
      invites: "Ask them to invite you again.",
      repliesTitle: "Some answers to group invitations couldn't be kept",
      replies: "If someone hasn't joined, invite them again",
      dismiss: "Got it",
    },
  },
  chat: {
    byAgent: "AI agent",
    forwarded: "Forwarded",
    forwardedFrom: "Forwarded from",
    label: "Group messages", back: "Back to chats", people: (n) => `${String(n)} ${n === 1 ? "person" : "people"}`, openPeople: (g, count) => `People in ${g}, ${count}`,
    empty: "Quiet in here, say hi", incoming: "From someone in the group", outgoing: "You said", formatTime: (ms) => sentAt(ms),
    jump: { newest: "Go to newest message", fresh: "New messages" },
    day: (ms) => dayOf(ms),
    unread: "Unread messages",
    composerLabel: "Message the group", placeholder: "Message", send: "Send", more: "More", moreClose: "Close", sendFailed: "That was not sent. Try again.",
    paused: "Updating. You can write in a moment.", adminsOnly: "Only admins can send messages", notSent: "Not sent to everyone",
    thread: {
      action: "Reply in thread",
      title: "Thread",
      placeholder: "Reply in thread",
      replies: (n: number, fresh: number) => `${n === 1 ? "1 reply" : `${String(n)} replies`}${fresh === 0 ? "" : `, ${String(fresh)} new`}`,
      fresh: "New replies in a thread",
      all: "Threads",
      followNote: "While OM is open, Follow alerts you even in a muted group and Mute silences the thread",
    },
    star: { star: "Star", unstar: "Unstar", marked: "Starred" },
    pin: { pin: "Pin for everyone", unpin: "Unpin for everyone", label: "Pinned messages", pinned: "Pinned", attachment: "Attachment", all: (n) => `All pinned (${String(n)})`, failed: "That pin did not change. Try again." },
    removed: "Removed by a moderator",
    remove: { action: "Remove for everyone", ask: "Remove this message for everyone?", note: "Removed from the group. Someone may already have read or copied it.", confirm: "Remove", failed: "That message was not removed. Try again." },
    notMember: "You are not in this group.", loadFailed: "This group could not be opened.",
    reply: conversationCopy.reply, react: conversationCopy.react, change: conversationCopy.change, select: conversationCopy.select, report: conversationCopy.report, messageActions: conversationCopy.messageActions, info: conversationCopy.info,
  },
  sameName: {
    of: (name, index, of) => `${name} (${String(index)} of ${String(of)})`,
    here: (name, count) => `${String(count)} people here are named ${name}. A name does not show who someone is.`,
    contacts: (name, count) => `${String(count)} of your contacts are named ${name}.`,
    alike: (name, count) => `${String(count)} people here have names that look similar to ${name}. A name does not show who someone is.`,
  },
  members: {
    title: (g) => `People in ${g}`, close: "Close", listLabel: "People in this group", you: "You", someone: (n) => `Someone ${String(n)}`,
    invited: "Invited, no answer yet", waiting: "Waiting for an admin",
    invitation: { waiting_for_admin: "Waiting for an admin", needs_admin_invite: "Only an admin can invite them", expired: "The invitation ran out" },
    remove: (n) => `Remove ${n} from the group`,
    removeAsk: (n, g) => `Remove ${n} from ${g}?`, removeConfirm: "Remove", removeKeep: "Keep them",
    add: "Add someone", addNobody: "Everyone you chat with is here", addLabel: (n) => `Invite ${n}`, adding: "Inviting…",
    leave: "Leave group", leaveAsk: (g) => `Leave ${g}?`, leaveConfirm: "Leave", leaveStay: "Stay",
    leaveNote: "No more new messages. Others keep what they have, yours too.",
    takeOver: "Choose who takes over",
    takeOverNote: "You're the only owner. Choose another before you leave.",
    takeOverAsk: (n) => `Make ${n} an owner?`,
    takeOverAskNote: "They can do all you can. Everyone sees this.",
    takeOverConfirm: "Make owner",
    removeNote: "No more new messages for them. They keep what they got.",
    historyNote: "New members see only new messages",
    historyShownNote: "New members also get messages sent since the group allowed it",
    earlier: { heading: (name: string) => (name === "" ? "Earlier messages you sent" : `Earlier messages from ${name}`), note: "Not checked. Names and times are as they gave them.", someone: "Someone" },
    proofNote: "Members can prove who wrote a message",
    makeAdminAsk: (n) => `Make ${n} an admin?`,
    makeAdminNote: "Admins change settings and manage people, not other admins", makeAdminConfirm: "Make admin",
    removeAdminShort: "Remove as admin", removeAdminAsk: (n) => `Remove ${n} as admin?`, removeAdminConfirm: "Remove as admin",
    cancel: "Cancel",
    membersSeeNote: "Everyone here can see the members",
    mute: {
      heading: "Mute this group",
      hint: "This device only. Nobody is told",
      hours: "For 8 hours",
      week: "For a week",
      always: "Until I turn it back on",
      mutedUntil: (until) => `Muted until ${new Date(until).toLocaleString("en", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.`,
      mutedAlways: "Muted until you turn it back on.",
      unmute: "Unmute",
    },
    organize: {
      heading: "Pin and unread",
      hint: "Stays at the top of your list, on this device only",
      pin: "Pin to top",
      unpin: "Unpin",
      markUnread: "Mark as unread", folders: "Folders"
    },
    archive: {
      heading: "Archive this group",
      hint: "You stay in. A new message brings it back unless muted",
      archive: "Archive",
      unarchive: "Move back to chats",
      archivedNow: "This group is archived on this device.",
    },
  },
  moderation: {
    about: aboutWhen,
    until: (a) => `Until ${a}`,
    pausedUntil: (a) => `Paused until ${a}`,
    limited: (w, a) => `Cannot ${listOr(w)}${a === null ? "" : ` until ${a}`}`,
    youLimited: (w, a) => `An admin limited you: you cannot ${listOr(w)}${a === null ? "" : ` until ${a}`}`,
    youPaused: (a) => `You are paused until ${a}, so you cannot write here. You can still read and leave`,
    limit: { post: "send messages", upload: "send photos and files", react: "react", links: "send links" },
    cannot: { post: "Cannot send messages or polls", upload: "Cannot send photos and files", react: "Cannot react or vote", links: "Cannot send links" },
    pause: "Pause", endPause: "End pause", pauseAsk: (n) => `Pause ${n}?`,
    pauseNote: "Paused people can read and leave, nothing else",
    length: "For how long", span: duration, custom: "Until a time I choose", customLabel: "Until", untilLifted: "Until an admin lifts it",
    addLimits: "Limit what they can do", changeLimits: "Change limits", limitsAsk: (n) => `Limit what ${n} can do`, limitsLegend: "What they cannot do",
    linksNote: "Stops web addresses and linked words, not bare names like example.org", saveLimits: "Save limits",
    block: "Block from group", blockAsk: (n, g) => `Block ${n} from ${g}?`,
    blockNote: "They're removed and can't be invited until unblocked. A new account is a new person.",
    everyoneSees: "Everyone sees who is blocked, paused or limited",
    blockedHeading: "Blocked from this group", unblock: "Unblock", unblockLabel: (n) => `Unblock ${n}`,
    slowTitle: "Slow mode", slowOff: "People can send messages one after another.", slowOn: (s) => `People wait ${duration(s)} between messages`, slowLabel: "Wait between messages", off: "Off",
    slowLeft: (s) => `You can send again in ${String(s)} s`,
  },
  profile: { heading: "Name and description", nameLabel: "Group name", descriptionLabel: "Description (optional)", save: "Save", saved: "Saved", photo: { ...PHOTO_PICKER, add: "Add a group photo", change: "Change group photo" } },
  community: {
    title: "Community", list: "Communities", listNone: "You are not in a community", intro: "Group related groups. Members see each group's name",
    none: "This group is not in a community", name: "Community name", create: "Create community",
    addTo: (n) => `Add to ${n}`, useForAnnouncements: "Show it as the announcements group", announcements: "Announcements",
    joined: "You are in it", askToJoin: "Ask to join", askToJoinLabel: (n) => `Ask to join ${n}`, asked: "Waiting for an admin",
    askAdmin: "Ask an admin to add you", addMore: "To add a group: open it, More controls, Community", rename: "Rename", saveName: "Save",
    remove: "Remove", removeLabel: (n) => `Remove ${n} from the community`, removeAsk: (n) => `Remove ${n} from the community?`,
    removeNote: "The group and its messages stay", leave: "Leave community", leaveAsk: "Leave this community?", keep: "Keep it",
    joinNote: "Join to see its other groups", join: "Join community", joinAsked: "Asked. You're in once its admin is online",
    takeOut: "Take group out", takeOutAsk: "Take this group out of the community?", quitNote: "Your groups and messages stay",
    people: "People", unnamedPerson: (n) => `Someone ${String(n)}`, removePersonNote: "They stay in its groups, and can't rejoin unless you add them back", alsoRemove: (g) => `Also remove them from ${g}`, removePersonAllNote: "They can't rejoin unless you add them back", stillIn: (g) => `They are still in ${g}. Remove them on the group's page`,
    removed: "Removed", addBack: "Add back", addBackLabel: (n) => `Add ${n} back`,
  },
  links: {
    title: "Group links", intro: "Anyone with a link can ask to join",
    none: "There is no link yet", make: "Make a link", makeTitle: "Make a link",
    name: "Name shown to people who open it", ends: "Works for",
    lasting: (s) => (s === 31_536_000 ? "1 year" : s === 604_800 ? "1 week" : s === 2_592_000 ? "30 days" : "1 day"),
    custom: "Until a time I choose", customLabel: "Works until", maxUses: "How many people may join", maxUsesHint: "Leave empty for any number", create: "Make link",
    olderNote: "People on an older OM lose this group until they update",
    approvalNote: "A link turns on admin approval",
    openNote: "Anyone with the link joins without approval",
    by: (n) => (n === null ? "Your link" : `Link made by ${n}`),
    endsOn: (ms) => `Works until ${new Intl.DateTimeFormat("en", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms))}`,
    used: (n, max) => (max === null ? (n === 1 ? "1 person joined with it" : `${String(n)} people joined with it`) : `${String(n)} of ${String(max)} people joined with it`),
    answeredBy: (names) => `Requests go to ${[names].flat().join(", ")}`, you: "you",
    beingMade: "Making the link",
    notReady: "Not ready here yet. If you made it elsewhere, share it from there",
    notHere: "Only the people who answer this link can share it",
    copy: "Copy link", copied: "Link copied", copyFailed: "That did not work. Try again", share: "Share", showQr: "Show QR code", hideQr: "Hide QR code", qr: "QR code for this group link",
    help: "Help answer", helpAsk: "Help answer this link?",
    helpNote: "Adds your delivery address to the link, so people get in while the maker is offline. Older copies don't include you.",
    helpAsked: "Waiting for the maker’s device",
    end: "End link", endAsk: "End this link?", endNote: "No one new can join with it. Members stay.", keep: "Keep link",
    claimed: "Asked via a link. Self-chosen name", claimedSpoken: (n) => `${n}, calls themselves this and asked through a group link`,
    joinTitle: "Join a group", joinName: (n) => `The link says this group is called ${n}`,
    joinUnchecked: "Nobody has checked that name.",
    joinSeen: "Admins will see your name, account and this device",
    ask: "Ask to join", notNow: "Not now", asked: "Waiting for an admin",
    askedNote: "It appears in your chats once you're let in",
    ended: "This link has ended", member: "You are already in this group", open: "Open group",
    invalid: "Not a group link OM can read. Ask for a new one", close: "Close",
    waitingTitle: (n) => `Waiting to join ${n}`, waiting: "Waiting for an admin",
    unanswered: "Nobody answered in 14 days. Open the link to ask again",
    withdraw: "Withdraw", withdrawLabel: (n) => `Withdraw your request to join ${n}`, clear: "Clear", clearLabel: (n) => `Clear the card for ${n}`,
  },
  page: {
    back: "Back", people: "People", more: "More controls", requests: "Waiting to join",
    letIn: (n) => `Let in ${n}`, letInShort: "Let in", dontLetIn: (n) => `Decline ${n}`, dontLetInShort: "Decline", newPerson: "A new person", invitedBy: (n) => `Invited by ${n}`,
    deviceRequest: "Wants to use this group on another device",
    ownDevice: {
      title: "Your other device",
      adding: "It'll appear on your other device. Open OM there to speed it up.",
      apps: (names, you) => {
        const all = [names].flat();
        const who = all.length > 3 ? [...all.slice(0, 2), `${String(all.length - 2)} others`] : all;
        const people = who.length === 0 ? "" : ` Ask ${listAnd(who)} to update OM and open it.`;
        return `Not on your other device yet: not everyone has the newest OM.${people}${you ? " Update yours too." : ""}`;
      },
      admin: "An admin must approve your other device first",
      service: "A connected service keeps this group off your other device",
      device: "Update and open OM on your other device",
    },
    secondOwner: "Add a second owner as a backup",
    admins: "Admins", membersCan: "What members can do", joining: "Joining", safety: "Safety", recent: "Recent changes", noRecent: "No changes yet", nameAndDescription: "Name, photo and description",
  },
  person: {
    owner: "Owner", admin: "Admin", member: "Member",
    right: { change_info: "Change the name", delete_messages: "Remove messages", remove_people: "Remove, block and pause people", add_people: "Add people", pin: "Pin messages", disappearing_messages: "Set disappearing messages", topics: "Manage topics", add_admins: "Make admins" },
    canList: (r) => (r.length === 0 ? "Choose at least one thing they can do" : `Can ${[r].flat().join("; ").toLowerCase()}`),
    choose: "Choose what they can do", titleLabel: "Title (optional)", changeRights: "Change what they can do", changeAsk: (n) => `What can ${n} do?`, makeAdmin: "Make admin", save: "Save",
    makeOwner: "Make owner", makeOwnerAsk: (n) => `Make ${n} an owner?`,
    makeOwnerNote: "Owners can do anything, even remove you",
    removeOwner: "Remove as owner", removeOwnerAsk: (n) => (n === null ? "Stop being an owner?" : `Remove ${n} as owner?`), removeOwnerNote: "Everyone in the group will see this.",
    removeMessages: "Remove recent messages", removeMessagesAsk: (n) => `Remove recent messages from ${n}?`, since: "From",
    window: (ms) => (ms === 0 ? "Everything on this device" : ms === 3_600_000 ? "The last hour" : ms === 86_400_000 ? "The last 24 hours" : "The last 7 days"),
    removeMessagesNote: "Removed for everyone. Some may have kept a copy.",
    messagesRemoved: "Messages removed", remove: "Remove from group",
  },
  settings: {
    level: "Protection level", current: "Current", useLevel: (l) => `Use ${l}`,
    rows: {
      send: {
        title: "Who can send messages", everyone: "Everyone can send messages.", admins: "Only admins can send. Others can react.",
        restrict: "Only admins can send messages", restrictCost: "Others can read and react, not write",
        open: "Let everyone send messages",
      },
      add: {
        title: "Who can add people", anyone: "Anyone can add people.", admins: "Only admins can add people.",
        tighten: "Only admins can add people", tightenCost: "Adding people may take longer",
        loosen: "Let anyone in the group add people",
      },
      join: {
        title: "Do new people need an admin's OK?", auto: "No. People join when they tap Join.", approval: "Yes. An admin approves each one.", open: "No. Anyone who reaches the group joins.",
        tighten: "An admin approves each new person", tightenCost: "Joining may take longer",
        loosen: "Joining is automatic once they tap Join",
      },
      device: {
        title: "A member's new device", auto: "New devices join automatically.", approval: "An admin approves each new device.",
        tighten: "An admin approves new devices", tightenCost: "New devices will need an admin's OK",
        loosen: "New devices join automatically",
      },
      may: {
        upload: { title: "Who can send photos and files", everyone: "Everyone in the group can send photos and files.", admins: "Only admins can send photos and files.", allow: "Let everyone send photos and files", restrict: "Only admins can send photos and files" },
        react: { title: "Who can react", everyone: "Everyone in the group can react.", admins: "Only admins can react.", allow: "Let everyone react", restrict: "Only admins can react" },
        pin: { title: "Who can pin messages", everyone: "Everyone in the group can pin messages.", admins: "Only admins can pin messages.", allow: "Let everyone pin messages", restrict: "Only admins can pin messages" },
        change_info: { title: "Who can change the name", everyone: "Everyone in the group can change its name and description.", admins: "Only admins can change its name and description.", allow: "Let everyone change the name", restrict: "Only admins can change the name" },
      },
    },
    history: "New people see only new messages.",
    earlierRow: { title: "Earlier messages", shared: "New people also get messages sent since this was turned on.", share: "Show them to new people", stop: "Show only new messages" },
    timerOff: "Messages stay until they are deleted.",
    timerOn: (s) => `Messages disappear after ${duration(s)}.`,
    timer: {
      title: "Disappearing messages",
      hint: "Deletes new messages for everyone after this time. Anyone can still copy them first.",
      label: "Delete new messages after",
      off: "Off",
      after: (s) => DISAPPEAR_NAMES[s] ?? duration(s),
    },
    confirm: {
      heading: "Make this group less strict?", lead: "This will change:",
      lines: {
        add: "Anyone in the group will be able to add people.",
        join: "New people join without approval.",
        device: "New devices of people in the group will join automatically.",
        history: "People added later will get messages sent from now on.",
        timer: "New messages will stay longer, or stop disappearing.",
      },
      level: (l) => (l === "Custom" ? "The protection level goes down." : `The protection level goes down to ${l}.`),
      generic: "This makes the group less strict.",
      announce: "Everyone in the group will see this change and who made it.",
      confirm: "Make less strict", keep: "Keep it as it is",
    },
    applied: "Changed. Everyone in the group will see a notice.", saving: "Saving",
  },
  notices: {
    label: "Group setting changed",
    line: (who, field, value) => (value === null ? `${who} changed ${field}.` : `${who} changed ${field}: now ${value}.`),
    loosened: "Less strict",
    field: {
      name: "the group name", photo: "the group photo", description: "the description", members_may_invite: "who can add people", members_may_send: "who can send messages", join_rule: "how new people join", new_device_policy: "how new devices of members join",
      history_policy: "earlier messages for new people", members_may_upload: "who can send photos and files", members_may_react: "who can react", members_may_pin: "who can pin messages", members_may_change_info: "who can change the name", disappearing_timer: "disappearing messages", security_profile: "the protection level", _: "a group setting",
    },
    value: (field, code) => {
      switch (field) {
        case "name": return code;
        case "members_may_send": case "members_may_upload": case "members_may_react": case "members_may_pin": case "members_may_change_info": return code === "everyone" ? "everyone" : code === "admins_only" ? "only admins" : null;
        case "members_may_invite": return code === "anyone" ? "anyone in the group" : code === "admins_only" ? "only admins" : null;
        case "join_rule": return code === "invite_only" ? "automatic once they tap Join" : code === "admin_approval" ? "an admin approves each person" : code === "open" ? "anyone can join" : null;
        case "new_device_policy": return code === "automatic" ? "automatic" : code === "admin_approval" ? "an admin approves each one" : null;
        case "history_policy": return code === "since_join" ? "new people see only what is said after they join" : code === "recent_window" ? "new people see recent messages" : code === "full_shared_history" ? "new people also get messages sent from now on" : null;
        case "disappearing_timer": return code === "off" ? "off" : /^\d+$/.test(code) ? `after ${duration(Number(code))}` : null;
        case "security_profile": return code === "recommended" ? "Recommended" : code === "hardened" ? "Hardened" : code === "maximum_privacy" ? "Maximum Privacy" : null;
        default: return null;
      }
    },
    memberAdded: (who, whom) => `${who} added ${whom ?? "you"}`,
    memberRemoved: (who, whom) => `${who} removed ${whom ?? "you"} from the group`,
    botAdded: (who) => `${who} added a bot. It can read everything said here.`,
    botRemoved: (who) => `${who} removed a bot`,
    adminRights: (who, whom) => `${who} changed what ${whom ?? "you"} can do as admin`,
    person: {
      person_blocked: (who, whom) => `${who} blocked ${whom ?? "you"} from the group`,
      person_unblocked: (who, whom) => `${who} unblocked ${whom ?? "you"}`,
      person_paused: (who, whom) => `${who} paused ${whom ?? "you"}`,
      person_unpaused: (who, whom) => `${who} ended ${whom === null ? "your" : `${whom}’s`} pause`,
      person_limits: (who, whom) => `${who} changed what ${whom ?? "you"} may do`,
    },
    linkAdded: (who) => `${who} made a group link`,
    linkEnded: (who) => `${who} ended a group link`,
    slowMode: (who, s) => (s === null ? `${who} turned off slow mode` : `${who} set slow mode: people wait ${duration(s)} between messages`),
    inCharge: (who, whom) => `${who} made ${whom ?? "you"} an owner`,
    ownerRemoved: (who, whom) => `${who} removed ${whom ?? "you"} as owner`,
    notKept: "Your change was not kept, because the group changed at the same time",
    admin: (who, whom, added) => (added ? `${who} made ${whom ?? "you"} an admin` : `${who} removed ${whom ?? "you"} as admin`),
    youChanged: "You", someone: "Someone",
    timer: (who, s) => (s === null ? `${who} turned off disappearing messages` : `${who} set messages to disappear after ${DISAPPEAR_NAMES[s] ?? duration(s)}`),
  },
  states: {
    label: "Group status",
    held: { title: "Waiting for a group update", body: "OM will try again on its own" },
    undeliverable: {
      title: (n) => `${String(n)} group ${n === 1 ? "message" : "messages"} could not be delivered`,
      body: "OM stopped trying. Send them again.",
      dismiss: "OK",
    },
    settingBlocked: { title: (g) => (g === "" ? "A settings change could not be made" : `A settings change in ${g} could not be made`), dismiss: "OK" },
    deliveryDown: { title: (g) => (g === "" ? "A group’s Beacon isn’t responding" : `${g}’s Beacon isn’t responding`), direct: "Messages go to each person directly for now.", waiting: "Your messages wait for Wi-Fi.", sendAnyway: "Send anyway" },
    admitBlocked: { title: (who) => `${who === "" ? "Someone" : who} said yes but is not in the group yet`, dismiss: "OK" },
    reason: (code, kind) => {
      if (code === "room_too_large") return "This group is full. Nothing changed.";
      if (code === "join_needs_approval") return "Waiting for an admin's yes.";
      const known = ["invite_expired", "inviter_not_authorized", "removed_since_consent", "key_package_expired", "banned"].includes(code) ? GROUP_REFUSED[code] : undefined;
      if (known !== undefined) return known;
      if (kind === "admit") return code === "not_authorized" ? "Waiting for an admin to be online." : "They are not added yet. Their yes still counts.";
      return code === "not_authorized" ? "You can no longer change this group's settings. Nothing changed." : "Nothing changed. You can try again from the group's settings.";
    },
  },
  topics: {
    label: "Topics", all: "All", create: "New topic", createButton: "Create topic", name: "Topic name", tooLong: "That name is too long. Use a shorter one.",
    options: (t) => `Change topic ${t}`, rename: "Save name", resolve: "Mark resolved", reopen: "Reopen", resolved: "Resolved:", archive: "Archive",
    archiveNote: "Archiving hides the topic. Its messages stay in All.", close: "Close", openTopic: (t) => `Open topic ${t}`,
    view: (t) => `Topic ${t}`, follow: "Follow", mute: "Mute", followNote: "While OM is open, Follow alerts you even in a muted group and Mute silences the topic", mutedMark: "Muted:", moderators: "Moderators", moderatorsNote: "They can rename this topic and remove its messages", addModerator: "Add moderator", removeModerator: (n) => `Remove ${n} as moderator`,
    move: "Move to topic", noTopic: "No topic", moveFailed: "The message was not moved. Try again.", empty: "No messages in this topic yet.",
    placeholder: (t) => `Message in ${t}`,
  },
  scope: {
    title: "Bots", titleWithBridges: "Bots and bridges",
    noServices: "No bots in this group.", bridges: "Bridges",
    version: (n) => `Version ${String(n)}`,
    frozen: "Paused. Two different updates arrived, so OM uses neither until its owner publishes a new one.",
    endpoints: (n) => (n === 1 ? "1 address in use" : `${String(n)} addresses in use`),
    mappings: (n) => (n === 1 ? "1 linked chat" : `${String(n)} linked chats`),
    bot: {
      mark: "Bot", unnamed: "Unnamed bot", listTitle: "Bots in your groups", listEmpty: "No bots in your groups.", inGroup: (g) => `In ${g}`, addedBy: (who, date) => `Added by ${who} on ${date}`, here: (n) => (n === 1 ? "A bot reads everything said here." : `${String(n)} bots read everything said here.`), reads: "Reads everything said here.", posts: "Can post here.", silent: "Can't post here.", withdrawn: "Its keys were withdrawn, so it reads and posts nothing.",
      withdraw: "Withdraw key", withdrawAsk: (name) => `Withdraw the key of ${name}?`, withdrawNote: "For a lost or unsafe bot. It stops reading and posting in this group. To use it again, remove it and add it with a new link.",
      add: "Add a bot", link: "Bot link", linkHint: "Whoever runs the bot gives you this link. It starts with om:bot/.", check: "Check link",
      confirm: (name) => `Add ${name}?`,
      warning: "Whoever runs this bot can read everything said in this group from now on, and it can post here. Only add a bot from someone you trust.",
      yes: "Add bot", added: "Bot added.", remove: "Remove", removeAsk: (name) => `Remove ${name}?`, removeNote: "It can't read new messages after that.", cancel: "Cancel",
    },
  },
  delivery: {
    title: "How messages are sent", direct: "Directly", beacon: "Through a Beacon",
    offer: "In a group this big, messages send faster through your Beacon. It can see how many devices are in the group and when they read, but not what anyone says or who they are.",
    use: "Use your Beacon",
    via: (host) => `Messages in this group go through ${host}. It can see how many devices are in the group and when they read, but not what anyone says or who they are.`,
    stop: "Send directly instead", stopCost: "Sending gets slower and uses more data.",
    alerts: "Alerts when OM is closed", alertsHint: "The Beacon above learns your Beacon’s address.",
  },
  refused: (code) => GROUP_REFUSED[code] ?? "That did not work. Try again in a moment.",
  done: { created: (g) => `Group ${g} created.`, invited: "Invitation sent.", removed: "Removed from the group.", left: "You left the group." },
};
export const groupsKeywords = "group chat gc room people team family friends create start";

/**
 * Waiting lines for the loading screen, one set per loader style (the theme picks the set; "calm" is the default, "fun" and "hitech" are
 * ready for when those styles get their own animation). Playful, original, never a claim about security and never a promise about timing.
 */
export const loadingLines = {
  // The first new ones also lead the setup wait's few playful lines (operator, 2026-12-28: more, warmer and some fun).
  calm: [
    "Feeding the carrier pigeons",
    "Sharpening pencils for your love letters",
    "Tip: a thumbs up is not a love letter",
    "Saving a seat for grandma",
    "Dusting off the inside jokes",
    "Tip: your mom would like a call",
    "Rounding up stray hearts",
    "Looking under the sofa for the perfect GIF",
    "Ironing the speech bubbles",
    "Asking the cat to get off the keyboard",
    "Tip: send the photo of the dog",
    "Chasing a runaway emoji",
    "Putting the kettle on for a long chat",
    "Warming up your thumbs",
    "Tip: a voice note is a hug you can replay",
    "Polishing a very shiny hello",
    "Untangling the weekend plans",
    "Tip: someone is waiting to hear from you",
    "Warming up the circle",
    "Asking the ring to ripple politely",
    "Teaching your messages to whisper",
    "Folding very small envelopes",
    "Polishing the lock until it squeaks",
    "Tucking your chats in",
    "Letting the quiet settle",
    "Untangling the string between two cups",
    "Counting to one, carefully",
    "Brewing something warm",
    "Smoothing out the ripples",
    "No rush, we like it slow",
  ],
  fun: [
    "Herding the emoji",
    "Bribing the pixels with snacks",
    "Doing the thing with the other thing",
    "Waking up the group chat (gently)",
    "Practising our best typing dots",
    "Locating your good vibes",
    "Rehearsing the perfect reply",
    "Stretching before the big load",
  ],
  hitech: [
    "Aligning the wavefront",
    "Negotiating with the Fresnel zones",
    "Spooling the silence",
    "Tuning the ring to your frequency",
    "Compiling a very small universe",
    "Calibrating the quiet",
    "Phasing in",
    "Syncing with the circle",
  ],
} as const;

/**
 * Short true lines about OM, for the waits (operator, 2026-12-21). No full stops, no security claims, no other app named. The emoji sit only on the
 * lines where they add something; the loader hides the whole line from screen readers. Setup is the long wait, so it leans on these.
 */
export const ownershipLines: readonly string[] = [
  "Who owns OM? You \u{1FAF5}",
  "The messenger you own",
  "No company owns your chats",
  "Built so only you and them can read it",
  "Your space, your rules",
  "Your chats live on your devices",
  "Open source, so anyone can peek inside \u{1F440}",
  "Made by volunteers \u2764\uFE0F, owned by you \u{1F91D}",
  "Say hi to the people you love",
  "Your account, your chats",
  "No ads, nothing to sell you",
  "Groups, calls, photos and files",
  "No phone number needed",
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
  chats: "Chats",
  back: "Back to chats",
  omnibar: "Search",
  profile: "Identity",
  loading: "Loading",
  loadFailed: "Couldn't load. Try again soon.",
  requestsHeading: "People who want to reach you",
  conversationOpened: "Conversation opened",
  notConnected: {
    heading: "Not connected yet",
    body: "Messages can't move until OM connects",
  },
  vaultUnavailable: {
    heading: "This browser cannot protect your data",
    body: "Use an up-to-date browser, not a private window",
  },
  requests: (n) => plural(n, "request", "requests"),
  settings: "Settings",
  addProfile: "Add another profile",
  providerStatus: {
    none: "Not connected. Nothing leaves this device yet.",
    loopback: "TEST LOOPBACK PROVIDER, NOT PRODUCTION. Messages never leave this page.",
  },
  coreLoading: "Getting OM ready",
  toastDismiss: "Dismiss",
  coreFailed: {
    heading: "OM could not start",
    body: "Reload the page. Your data is safe.",
  },
  otherWindow: { heading: "OM is open in another window", here: "Use OM here" },
  appName: "OM",
  settingsHeading: "Settings",
  settingsSearch: { label: "Search settings", none: (query) => `Nothing matches “${query}”.` },
  settingsRows: {
    devices: "Phones and computers with your chats",
    recovery: "If you lose this device",
    protection: "When a contact recovers their account",
    backup: "Save or restore a file",
    alerts: "New messages while OM is closed",
    delivery: "Carries your messages",
    lock: "Ask before OM opens",
    display: "Theme, text size, spacing and motion",
    help: "Report a problem or idea",
    addProfile: "A second identity on this device",
    deleteIdentity: "Close it for good and remove it",
    plugins: "Add-ons and what they may do",
    history: "Move history to or from other apps",
  },
  settingsKeywords: {
    devices: "phone computer linked sessions",
    recovery: "safety code backup restore lost",
    protection: "privacy level recommended hardened maximum privacy protection careful security",
    backup: "backup restore export import download save file history chats copy move new phone drive usb password",
    alerts: "notifications push notice wake closed background badge sound",
    delivery: "relay server network connection messages",
    lock: "password passcode pin passkey fingerprint face biometric privacy security",
    display: "dark mode light theme appearance text size font bigger larger zoom spacing compact density motion animation wallpaper chat background pattern accessibility tabs calls people files",
    help: "bug problem issue report feedback idea suggestion feature request support github version",
    addProfile: "account second identity profile new",
    deleteIdentity: "delete remove close account identity erase leave deregister",
    plugins: "plugin plugins add-on addon extension mini app permissions",
    history: "export import archive move history transcript readable copy other app",
    diagnostics: "diagnostics debug logs version build troubleshoot technical",
    rawEditor: "edit all settings raw key value config about:config expert advanced reset default",
    about: "about version build install licenses what's new",
    madeOf: "what is om made of how it works pieces parts app beacon keys explained",
    support: "support om help spread the word share tell friends invite post donate contribute heart",
    beaconSees: "what your beacon can see privacy metadata",
    storageUsed: "storage space used size",
    pool: "storage own files keep copies nas s3 r2 cloud drive videos",
    agent: "ai agent bot assistant mcp api connected services",
    bots: "bot bots group connected services reads remove",
  },
  settingsPages: {
    profile: { title: "Profile", hint: "Name, address and profiles", words: "me my name address account identity profile photo picture avatar switch" },
    notifications: { title: "Notifications", hint: "Alerts for new messages", words: "alerts notice push sound badge closed background group chats" },
    privacy: { title: "Privacy and safety", hint: "Lock, recovery and protection", words: "lock recovery protection safety code security password passkey privacy" },
    storage: { title: "Chats and storage", hint: "Backups, import and export", words: "backup file history import export archive save storage" },
    devices: { title: "Devices", hint: "Phones and computers", words: "phone computer linked add device" },
    appearance: { title: "Appearance", hint: "Theme, text size and motion", words: "display theme dark light text size motion look tabs" },
    beacon: { title: "Your Beacon", hint: "Carries your locked messages", words: "beacon message delivery service relay server connection guests" },
    help: { title: "Help and about", hint: "Help, problems and version", words: "help feedback about version support bug diagnostic log made of share invite donate" },
    advanced: { title: "Advanced", hint: "Plugins and technical settings", words: "advanced plugins add-ons extensions technical expert" },
  },
  photo: {
    picker: PHOTO_PICKER,
    card: (inviter) => (inviter === undefined ? "Add a photo so they know you" : `Add a photo so ${inviter} knows you`),
    cardLabel: "Your photo",
    cardAdd: "Add photo",
    cardLater: "Not now",
    failed: "Your photo did not save, try again",
  },
  settingsWords: {
    "profile.photo": "photo picture avatar face image profile change remove",
    "profile.addProfile": "add another profile identity account second new",
    "profile.delete": "delete remove close profile identity account erase leave",
    "notifications.closedAppAlerts": "alerts notifications push notice when closed turn on off",
    "notifications.sound": "notifications message sound chime tone ding silent quiet noise",
    "notifications.chats": "notifications chats one to one people which",
    "notifications.rooms": "notifications group chats groups rooms which",
    "notifications.followedChannels": "notifications channels follow new posts alerts",
    "notifications.ownChannels": "notifications my channels posters alerts",
    "privacy.lockMethod": "lock password passkey fingerprint face pin how this device opens",
    "privacy.idleLock": "lock when away idle minutes timeout auto lock",
    "privacy.protectionLevel": "protection level recommended hardened maximum privacy careful",
    "privacy.readReceipts": "read receipts seen ticks check marks",
    "privacy.presence": "online last seen presence active status",
    "privacy.contactSharing": "share my contact card introduce forward profile",
    "privacy.forwardSender": "forward forwarded from sender name",
    "privacy.forwardMyName": "forward forwarded from my name hide link",
    "privacy.channelName": "channels follow show my name owner followers",
    "privacy.linkPreviews": "link previews cards links title",
    "privacy.recoveryKey": "recovery key get my chats back lost device help another device",
    "privacy.safetyCode": "safety code paper copy recovery",
    "storage.backupFile": "backup file save restore password chats",
    "storage.importExport": "import export archive history move another app",
    "devices.linked": "devices add link remove suspend phone computer",
    "devices.agent": "ai agent assistant bot mcp api claude chatgpt connect connected services automation access",
    "devices.bots": "bot bots group connected services reads posts remove",
    "devices.useExisting": "already use om existing account other device switch connect",
    "appearance.theme": "theme dark light auto mode",
    "appearance.textSize": "text size font bigger larger",
    "appearance.density": "spacing density compact comfortable",
    "appearance.motion": "motion animation reduce",
    "appearance.feel": "feel focus balanced playful lively calm quiet effects animation stickers",
    "appearance.wallpaper": "wallpaper chat background colour color pattern",
    "appearance.tabs": "tabs bottom bar calls people contacts files media navigation reorder",
    "beacon.service": "beacon message delivery service address relay setup",
    "beacon.moreServices": "backup beacon move another delivery service more than one",
    "beacon.guests": "guests people using my beacon invited",
    "beacon.repair": "repair fix broken beacon down not answering not working reinstall",
    "beacon.update": "update upgrade new version beacon outdated old release",
    "beacon.calls": "calls group call video call large more people help forward relay turn not connecting strict network",
    "beacon.files": "files keep storage bucket r2 beacon space",
    "beacon.freeUse": "free use today usage limit quota allowance ring requests storage full paused cloudflare",
    "help.report": "help report problem feedback idea bug version",
    "help.diagnosticLog": "diagnostic log logs debug report problem bug troubleshoot copy",
    "advanced.plugins": "plugins add-ons extensions permissions",
    "help.madeOf": "what is om made of how does it work pieces app beacon keys explained",
    "help.support": "support om share invite post tell others spread the word social media other ways to help contribute translate test donate donation money sponsor fund give",
    "help.version": "version build number about which copy site served",
    "help.install": "install app home screen add window desktop",
    "help.whatsNew": "what's new whats new changes update release notes changelog",
    "help.licenses": "licenses licences open source third party notices credits legal",
    "beacon.whatItSees": "what can it see privacy metadata visible who knows beacon relay delivery",
    "storage.used": "storage space used size disk full clear quota",
    "storage.pool": "own storage files keep copies nas s3 r2 cloud videos backup",
    "advanced.diagnostics": "diagnostics debug version build troubleshoot technical copy",
    "advanced.editAll": "edit all settings raw key value config expert reset default",
  },
  settingsNames: {
    "profile.photo": "Your photo",
    "profile.addProfile": "Add another profile",
    "profile.delete": "Delete this profile",
    "notifications.closedAppAlerts": "Notifications on this device",
    "notifications.sound": "Sound for new messages",
    "notifications.chats": "Chats",
    "notifications.rooms": "Group chats",
    "notifications.followedChannels": "Alerts for channels you follow",
    "notifications.ownChannels": "Alerts for posters' posts",
    "privacy.lockMethod": "How this device opens OM",
    "privacy.idleLock": "Lock when away",
    "privacy.protectionLevel": "Protection level",
    "privacy.readReceipts": "Read receipts",
    "privacy.presence": "Online and last seen",
    "privacy.contactSharing": "Contact sharing",
    "privacy.forwardSender": "Forwarding",
    "privacy.forwardMyName": "Your name on forwards",
    "privacy.channelName": "Your name in channels",
    "privacy.linkPreviews": "Link previews",
    "privacy.recoveryKey": "Recovery key",
    "privacy.safetyCode": "Safety code",
    "storage.backupFile": "Backup file",
    "storage.importExport": "Import and export",
    "devices.linked": "Your devices",
    "devices.agent": "Agent access",
    "devices.bots": "Bots in your groups",
    "devices.useExisting": "Use my existing OM instead",
    "appearance.theme": "Light or dark",
    "appearance.textSize": "Text size",
    "appearance.density": "Spacing",
    "appearance.motion": "Motion",
    "appearance.feel": "Feel",
    "appearance.wallpaper": "Chat wallpaper",
    "appearance.tabs": "Tabs",
    "beacon.service": "Your Beacon",
    "beacon.moreServices": "More than one Beacon",
    "beacon.guests": "Guests",
    "beacon.repair": "Repair your Beacon",
    "beacon.update": "Update your Beacon",
    "beacon.calls": "Help for calls",
    "beacon.files": "Files on your Beacon",
    "beacon.freeUse": "Free use today",
    "help.report": "Report a problem",
    "help.diagnosticLog": "Add a diagnostic log",
    "advanced.plugins": "Plugin settings",
    "help.madeOf": "What OM is made of",
    "help.support": "Support OM",
    "help.version": "Version and build",
    "help.install": "Install OM",
    "help.whatsNew": "What's new",
    "help.licenses": "Open-source licenses",
    "beacon.whatItSees": "What your Beacon can see",
    "storage.used": "Space used",
    "storage.pool": "Your own storage",
    "advanced.diagnostics": "Diagnostics",
    "advanced.editAll": "Edit all settings",
  },
  settingsMoreTitles: {
    profile: "Delete this profile", notifications: "Which chats notify you", privacy: "Visibility and auto-lock",
    storage: "Import, export and space", devices: "Agent access", appearance: "Tabs, spacing, motion and wallpaper",
    beacon: "Calls, extra Beacons and privacy", help: "Version and licenses", advanced: "Advanced",
  },
  settingsAbout: {
    heading: "About this app",
    version: (version, build) => `OM web ${version}, build ${build}`,
    copyVersion: "Copy version",
    copied: "Copied",
    copyFailed: "Couldn't copy. Select the text.",
    servedBy: (host) => `This app is served by ${host}`,
    install: {
      title: "Install OM",
      hint: "OM in its own window",
      iosTitle: "Install OM on this iPhone or iPad",
      iosHint: "In Safari: Share, then Add to Home Screen",
    },
    whatsNew: {
      title: "What's new",
      hint: "Changes in this version",
      heading: (version) => `What's new in OM ${version}`,
      none: "No notes for this version yet",
    },
    licenses: {
      title: "Open-source licenses",
      hint: "OM's license and libraries",
      close: "Close",
      retry: "Try again",
      loading: "Loading",
      failed: "Couldn't load the licenses. Check your connection.",
      label: "Open-source licenses",
    },
  },
  beaconSees: {
    heading: "What your Beacon can see",
    cannot: "It can't read your messages, photos or files",
    sees: [
      "When messages move and roughly their size",
      "A locked file's size, never its name or contents",
      "Each device's internet address, like any website",
      "From timing, maybe who talks to whom, never what's said",
    ],
    runner: "Whoever runs it could see the same",
    beta: "OM is in beta. It has not been independently audited, and we make no security claims.",
  },
  storageUsed: {
    heading: "Space used",
    used: (amount) => `OM uses about ${amount} on this device`,
    unknown: "This browser doesn't say how much space OM uses",
    kept: "Received files stay in their chats, locked",
    mayClear: "If space runs low, this browser may clear OM's data. Keep a backup file.",
    where: "This browser only",
  },
  settingsAdvanced: {
    diagnostics: {
      heading: "Diagnostics",
      intro: "No names, chats or addresses. Nothing leaves unless you copy it.",
      copy: "Copy diagnostics",
      copied: "Copied",
      copyFailed: "Couldn't copy. Select the text above.",
      lines: { version: "Version", build: "Build", platform: "Browser", installed: "Installed as an app", online: "Online now", offlineReady: "Works offline", storage: "Space used on this device", theme: "Light or dark" },
      yes: "yes",
      no: "no",
      unknown: "unknown",
    },
    editAll: {
      heading: "Edit all settings",
      warning: "Change one only if you know what it does",
      search: "Search all settings",
      none: (query) => `No setting matches "${query}"`,
      current: "Now",
      default: "Default",
      noValue: "set on its page",
      actionKind: "an action, no value",
      reset: "Reset to default",
      isDefault: "Default",
      open: "Open its page",
      tier: (n) => (n === 1 ? "top of its page" : n === 2 ? "its page, second screen" : n === 3 ? "Advanced" : "only here"),
      onPage: (page) => `On ${page}`,
    },
  },
  settingsProfile: {
    open: (name, detail) => `${name} ${detail}, open your profile`,
    noAddress: "No OM address yet",
    addAnother: "Add another profile",
    addAnotherHint: "A second profile on this device",
    danger: "Delete this profile",
  },
  settingsLock: "Lock",
  settingsNeedsAttention: "needs attention",
  settingsDevices: "Devices",
  settingsRecovery: "Recovery",
  settingsProtection: "Protection",
  settingsBackup: "Backup file",
  settingsAlerts: "Notifications",
  settingsHome: "Message delivery",
  settingsHelp: "Get help",
  settingsDisplay: "Display",
  settingsDeleteIdentity: "Delete this profile",
  settingsPlugins: "Plugins",
  settingsHistory: "Import and export",
  backToChats: "Back to chats",
  shareIn: {
    title: "Choose a chat to share to",
    what: (files, text) => {
      const parts = [...(text ? ["text"] : []), ...(files === 0 ? [] : [files === 1 ? "1 file" : `${String(files)} files`])];
      return parts.length === 0 ? "Nothing here can be shared." : `Adds ${parts.join(" and ")} to your message. Nothing sends until you press Send.`;
    },
    skipped: (n) => (n === 1 ? "Left out 1 file: too big or unreadable" : `Left out ${String(n)} files: too big or unreadable`),
    cancel: "Cancel",
  },
  backToSettings: "Back to settings",
  backTo: (place) => `Back to ${place}`,
  safetyCode: {
    reminder: "Lose this device and only your safety code gets you back",
    action: "Save my safety code",
  },
  newConversation: { action: "New conversation", title: "New conversation", close: "Close" },
  switchProfile: { title: "Switch profile", close: "Close" },
  omniNameCue: { same: "Same name as another contact", alike: "Name looks similar to another contact’s" },
  tabs: { calls: "Calls", people: "People", files: "Files" },
  omniActions: {
    invite: "Invite someone to chat", scan: "Scan QR code", showQr: "Show my QR", useLink: "Use this invite link", chats: "Chats", settings: "Settings",
  },
  omniKeywords: {
    invite: "new conversation message start add contact friend share link send",
    scan: "camera invite code accept qr",
    showQr: "invite code share my qr",
    useLink: "accept invitation",
    chats: "home conversations messages back",
    settings: "preferences options account",
    calls: "missed call audio video phone history",
    people: "contacts friends address book",
    files: "photos videos documents media shared attachments",
  },
};

export const omnibarCopy: OmnibarCopy = {
  name: "Omnibar",
  triggerText: "Search",
  openAction: "Open Omnibar",
  placeholder: "Search",
  close: "Close Omnibar",
  results: "Results",
  suggested: "Suggested",
  kinds: { conversation: "Chat", action: "Action", setting: "Setting", message: "Message", file: "File" },
  none: (query) => `Nothing matches “${query}”.`,
  count: (n) => (n === 0 ? "No results" : n === 1 ? "1 result" : `${String(n)} results`),
};

export const scannerCopy = {
  heading: "Scan a contact’s OM QR",
  cancel: "Cancel",
  cameraFailed: "The camera did not start. Paste the invite link instead",
  videoLabel: "Camera view",
} as const;

export const unlockCopy: UnlockCopy = {
  heading: "Welcome back!",
  body: "Confirm on this device to open your chats.",
  bodyPassphrase: "Type your password to open your chats.",
  passphraseLabel: "Password",
  unlock: "Open my chats",
  working: "Opening",
  workingSlow: "Opening your chats. This takes a few seconds.",
  continueCeremony: "Continue",
  needsGesture: STAGE,
  errors: VAULT_ERROR,
  openRecovery: "Use my safety code",
};

const dayFormat = new Intl.DateTimeFormat("en", { year: "numeric", month: "short", day: "numeric" });
const durationText = (ms: number): string => {
  const hours = Math.round(ms / 3_600_000);
  return hours >= 48 && hours % 24 === 0 ? plural(hours / 24, "day", "days") : plural(hours, "hour", "hours");
};

const outcomeCopy = (prefix: string): OutcomeCopy => ({
  working: "Working on it",
  pendingAuthorization: "Waiting for approval from your other devices. Nothing changes until then.",
  pendingNetwork: "Waiting for a connection. OM will keep trying.",
  pendingReconciliation: "Checking whether this went through. Do not repeat it; OM will tell you.",
  needsAction: NEEDS_ACTION,
  rejected: withPrefix(prefix),
  failed: "This could not be started, so nothing changed. Try again.",
});

/** Settings > Devices > Agent access (ADR-0421). */
export const agentCopy = {
  title: "Agent access",
  intro: "Let an AI agent on this computer read the chats you pick, write drafts and send messages.",
  disclosure: "Anyone you send a message to can keep it, have software or AI process it, or report it. Your agent can read the chats you pick and send them to the AI you use.",
  mainDeviceOnly: "Only a main device can connect an agent. Make this one a main device in Your devices first.",
  code: "Connect code",
  codeHint: "Start the om-agent program on this computer, then paste what “om-agent code” prints.",
  name: "Name",
  defaultName: "My agent",
  duration: "Stays connected for",
  days: (n: number): string => (n === 1 ? "1 day" : `${String(n)} days`),
  connect: "Connect",
  useCode: "Use this code",
  connected: (name: string, until: string): string => `${name}, until ${until}`,
  link: {
    none: "Paste the connect code to use it on this computer.",
    connecting: "Connecting to the program…",
    connected: "Connected. It works while OM is open.",
    not_running: "Can't reach the program. Start om-agent on this computer. If your browser asks to let OM reach it, allow that.",
    wrong_code: "That code doesn't match the program. Paste it again.",
  },
  chats: "What it may do",
  every: {
    open: "Give it every chat",
    title: "Give your agent every chat?",
    warning: [
      "It reads every chat and group, new ones too, and sends on its own without asking you.",
      "Anyone who messages you could try to trick it into sharing what is in your other chats.",
      "Everyone you chat with sees that you use an AI agent.",
      "It still cannot change your devices, recovery or security settings.",
    ],
    yes: "Give it every chat",
    no: "Cancel",
    on: "It has every chat, new ones too, and sends on its own.",
    off: "Go back to choosing chats",
  },
  noChats: "No chats yet.",
  accessFor: (chat: string): string => `Access to ${chat}`,
  access: { none: "No access", read: "Read", draft: "Read and draft", ask: "Read, draft and ask to send", send: "Read, draft and send on its own" },
  mark: "Mark what it sends on its own",
  markHint: "Contacts see “AI agent” on those messages.",
  sendHint: "It can send without asking you, up to 60 messages an hour.",
  disconnect: "Disconnect",
  activity: "What it did",
  noActivity: "Nothing yet.",
  aChat: "a chat",
  did: {
    list: (): string => "Listed its chats",
    read: (chat: string): string => `Read ${chat}`,
    draft: (chat: string): string => `Wrote a draft for ${chat}`,
    sent: (chat: string): string => `Sent to ${chat} after your yes`,
    sent_alone: (chat: string): string => `Sent to ${chat} on its own`,
    refused: (chat: string): string => `You said no to a message for ${chat}`,
  },
  elsewhere: "On your other devices",
  other: (name: string, device: string, since: string, until: string): string => `${name}, connected on ${device === "" ? "another device" : device} ${since}, until ${until}`,
  remove: "Remove",
  removing: "Removing when that device is online",
  approve: {
    title: (chat: string): string => `Send this to ${chat}?`,
    yes: "Send",
    no: "Don't send",
  },
  loading: "Loading",
  failed: "Didn't go through.",
  help: "Anyone you send a message to can keep it, have software or AI process it, or report it. An AI agent you connect can read the chats you pick and send them to the AI you use.",
} as const;

export const devicesCopy: DevicesCopy = {
  controller: {
    promote: "Make this a main device",
    remove: "Remove with approval",
    promotionBody: "Main devices approve account changes and help with recovery",
    newCodeFirst: "Make a new safety code first. Nothing changed.",
    removalBody: "Both main devices must approve. It stops getting messages and can't come back.",
    removalHere: "This will remove the device you're using from your account for good.",
    join: "Open a device approval",
    open: "Open approval link",
    scan: "Scan approval code",
    link: "Private approval link",
    linkHelp: "On that device: Devices, Open a device approval. Keep this link private.",
    waiting: "Waiting for your other device.",
    compare: "Check that both devices show the same code.",
    confirm: "The codes match",
    cancel: "Cancel approval",
  },
  heading: "Devices",
  loading: "Loading your devices",
  loadFailed: "Couldn't load your devices. Try again.",
  controlState: {
    control_conflict: "Your devices disagree, so device and recovery changes wait",
    safety_freeze: "Safety Freeze: devices disagree, so changes wait. Messaging works.",
    fork_detected: "Account history split. Changes wait until your devices agree.",
  },
  noticesLabel: "New devices on your account",
  deviceLinkedNotice: (label, ms) => `New device: ${label}, ${timeFormat.format(ms)}. Not you? Open it and remove it.`,
  agentNotice: (label) => `An AI agent is connected on ${label === "" ? "another device" : label}. Not you? Remove it in Settings, under Devices.`,
  linkRequestsHeading: "Devices asking to join",
  linkRequestRow: (label) => `${label} is asking to join your account`,
  currentHeading: "This device",
  otherHeading: "Your other devices",
  noOtherDevices: "No other devices are linked.",
  historyDegraded: {
    sender: "Some older chats didn't copy. They're still here.",
    receiver: "Some older chats didn't copy. Your other devices have them.",
  },
  linkLater: "Set up OM on each device and invite each one",
  removedHeading: "Removed devices",
  role: { control: "Main device", messaging: "Can send and read messages" },
  state: { active: "Active", quarantined: "Suspended", revocation_pending: "Removal waiting for approval", revoked: "Removed for good" },
  lastSeen: {
    now: "In use now", recent: "Used recently", this_week: "Used this week", this_month: "Used this month",
    long_ago: "Not used for a long time", never: "Never used",
  },
  cautions: {
    suspend_would_freeze: "Suspending it would pause account changes, so remove it instead",
    last_voting_controller: "It's your only other main device, so it can't be removed here",
    history_sync_unavailable: "A different OM app, so history can't be shared",
    long_idle: "Unused for a long time. Remove it if you don't have it.",
  },
  enrolled: (ms) => `Added ${dayFormat.format(ms)}`,
  thisDevice: "You are using this device now",
  back: "Back to devices",
  detailsHeading: (label) => label,
  noActions: "Nothing to change from here",
  frozenNoActions: "Paused during Safety Freeze",
  suspend: {
    action: "Suspend this device",
    heading: (label) => `Suspend ${label}?`,
    consequences: [
      "It stops getting messages and keys right away.",
      "It stays on your list as suspended.",
      "Anything already on it stays on it. OM cannot erase it from a distance.",
    ],
    confirm: "Suspend it now",
    cancel: "Keep it",
    done: "Suspended. It no longer gets new messages.",
  },
  revoke: {
    action: "Remove permanently",
    heading: (label) => `Remove ${label} for good?`,
    consequences: [
      "It can't be used again unless linked as new.",
      "It stops getting messages once removal is final.",
      "Anything already on it stays on it. OM cannot erase it from a distance.",
      "Other devices may need to approve.",
    ],
    confirm: "Remove it for good",
    cancel: "Keep it",
    done: "Removed for good.",
  },
  pendingHeading: "Still in progress",
  pendingKind: {
    OfferDeviceLink: "Preparing a code for a new device",
    ApproveDeviceLink: "Approving a new device",
    RejectDeviceLink: "Turning down a new device",
    SuspendDevice: "Suspending a device",
    RevokeDevice: "Removing a device",
  },
  notice: {
    notTold: "Not told yet",
    notToldDetail: (label) => `OM will tell ${label} when it connects`,
    lastTried: (ms) => `Last tried ${timeFormat.format(ms)}.`,
    held: (label) => `${label} is paused. It will be told when you turn it back on.`,
    tryNow: "Try now",
    strictOffAsk: "Turn off? New devices get added even if another can't be told yet.",
    strictOffConfirm: "Yes, turn it off",
    strictOffCancel: "Keep it on",
    strictOption: "Only add a device when all my other devices can be told right away",
    strictHelp: "Off: add even if a device is offline; OM tells it later. On: add only when all can be told now.",
    notSetUp: "Not set up yet",
    notSetUpDetail: (label) => `${label} never finished setting up. Remove it and add it again.`,
    tooManyOwed: "Reconnect or remove a device that missed earlier changes",
    accountTooLarge: "Too large to add a device now. Nothing changed.",
    recoveredAlone: "A safety-code recovery can't add devices yet. Nothing changed.",
    historyNotCheckable: "A new device couldn't check this account yet. Nothing changed.",
  },
  link: {
    start: "Add a device",
    notControl: "Add devices from a main device",
    heading: "Add a device",
    body: "On your new device, choose \u201cI already use OM\u201d and scan or type what shows here. Check both codes match.",
    show: "Show the code and link",
    cancel: "Cancel",
    qrLabel: "QR code that adds a device to your account",
    qrBadge: "Adds a device to your account",
    qrNotInvite: "Not a chat invite. Don't share it; show it only to your own device.",
    linkLabel: "Link to type on the new device",
    copyLink: "Copy link",
    copied: "Link copied",
    copyFailed: "Couldn’t copy the link. You can select and copy it yourself.",
    expires: (ms) => `Works until ${timeFormat.format(ms)}`,
    nextStep: "On the new device, choose \u201cI already use OM\u201d, then scan this code or type the link.",
    offerState: {
      waiting_for_scan: "Waiting for the new device",
      awaiting_approval: "Check the codes below",
      linked: "The new device is linked.",
      rejected: "You turned this down. The device was not linked.",
      expired: "Expired. Show a new code.",
    },
    tryAgain: "Show a new code",
    reviewHeading: "Check the new device",
    who: (label) => `${label} is asking to join your account.`,
    codeLabel: "Security code",
    codeHint: "Link only if both devices show the same code",
    warning: "Only link a device you hold. It reads new messages and copies older chats, not photos or files.",
    announce: "Your other devices are always told",
    sharesBeacon: "It uses your Beacon. Removing it later cuts it off there too.",
    beaconFull: "Too many devices. Remove one you don't use.",
    approve: "The codes match. Link it",
    reject: "This is not my device",
    requestState: {
      awaiting_approval: "Waiting for your decision",
      pending_authorization: "Waiting for approval from your other devices",
      approved: "Linked",
      rejected: "Turned down",
      expired: "Request expired. Show a new code.",
    },
    linked: "The new device is linked.",
    rejectedDone: "Turned down. The device was not linked.",
    done: "Back to devices",
  },
  outcome: outcomeCopy("Not done."),
};
/** The same for an invited person on a friend's Beacon, which takes no devices from them (ADR-0377). */
export const guestDevicesCopy: DevicesCopy = {
  ...devicesCopy,
  outcome: { ...devicesCopy.outcome, rejected: { ...devicesCopy.outcome.rejected, not_beacon_owner: "Set up your own Beacon first, then add devices" } },
};

/** The new device's side of linking (deviation D24): reached from \u201cI already use OM\u201d on first run. */
export const joinCopy: JoinCopy = {
  heading: "Link to your account",
  body: "On your other device: Settings, Devices, Add a device. Scan its code or type the link.",
  scan: "Scan the code",
  scanNothing: "No code found. Try again or type the link.",
  pasteLabel: "Link from your other device",
  pasteHint: "It starts with om:link/",
  open: "Continue",
  parseError: {
    empty: "Type the link first.",
    too_long: "Too long to be a device link",
    malformed: "That does not look like an OM device link. An invitation to chat will not work here.",
  },
  cancel: "Start over",
  codeLabel: "Security code",
  codeHint: "Approve there only if both codes match",
  state: {
    awaiting_approval: "Waiting for you to approve this on your other device.",
    pending_authorization: "Waiting for approval from your other devices.",
    approved: "Linked. Copying older chats; photos and files stay there.",
    rejected: "Your other device turned this down. Nothing was linked.",
    expired: "Expired. Show a new code on your other device.",
  },
  joined: "You are linked. Opening OM.",
  tryAgain: "Start over",
  outcome: outcomeCopy("Could not start."),
};

/** First run, extended with \u201cI already use OM\u201d (deviation D24). Declared here because it uses the join copy, which uses the shared outcome wording. */
/** "I lost my devices" (ADR-0200, ADR-0202, ADR-0203). Plain words: no pins, heads, epochs or technical names of the delivery service. */
export const reconnectCopy = {
  heading: "Reconnect with your contacts",
  reconnect: (name: string) => `Reconnect with ${name}`,
  link: (name: string) => `Invitation link for ${name}`,
  share: "Send them this link, then accept their request",
  copyLink: "Copy link",
  copied: "Link copied",
  copyFailed: "Couldn’t copy the link. You can select and copy it yourself.",
  waiting: "Waiting to reconnect",
  locked: "Type your Relationship code to get your contacts back",
  ready: "Ready when you are",
  open: (name: string) => `Open chat with ${name}`,
  outcome: outcomeCopy("Could not reconnect."),
};

export const lostDevicesCopy: LostDevicesCopy = {
  heading: "Get your account back",
  intro: "Enter your saved recovery key. Nothing is sent until you ask.",
  keyLabel: "Your recovery key",
  keyHint: "Capitals, spaces and dashes don't matter",
  placeLabel: "Where it is saved (only if your key does not say)",
  placeHint: "Only if your saved sheet gave an address",
  scan: "Scan the recovery code",
  scanNothing: "No code found. Type or paste your key.",
  find: "Find my account",
  cancel: "Back",
  looking: "Looking for your account",
  stage: {
    needs_place: "This key doesn't say where your account is. Add the address from your sheet.",
    not_found: "No account found for this key. Check it.",
    cant_read: "This key can't open it. Check the key.",
    out_of_date: "Found an old copy, so it wasn't used. Try later.",
    conflict: "Doesn't match your sheet, so nothing was sent",
    floor_table_full: "This device has saved as many recovery attempts as it can.",
  },
  foundHeading: "Your saved account was found",
  foundBody: "Ask for it back. Your other devices can stop it; otherwise you wait unless one approves.",
  evidence: {
    pinned: "Your sheet lets this device finish after the wait",
    other: "Finishing needs another device's approval or your saved sheet",
  },
  ask: "Ask for my account back",
  waitingHeading: "Waiting to get your account back",
  waitingBody: "Keep OM open while you wait",
  remaining: (ms) => {
    if (ms <= 0) return "The wait is over. Making sure nothing changed.";
    const hours = Math.ceil(ms / 3_600_000);
    if (hours >= 36) return `About ${String(Math.round(hours / 24))} days left.`;
    if (hours >= 2) return `About ${String(hours)} hours left.`;
    return "Less than an hour left.";
  },
  waitDone: "Your account is back on this device.",
  checkAgain: "Check again now",
  sendAgain: "Send again",
  vetoCheckIncomplete: "Can't confirm no device objected. Wait, or approve on another.",
  stop: "Stop asking",
  approval: {
    heading: "Do you still have another device?",
    body: "A working device can approve now: Settings, Recovery, help another device. Enter its link.",
    linkLabel: "Link from your other device",
    linkHint: "It starts with om:recover-approve/. This is not a link to add a device.",
    join: "Continue",
    state: {
      waiting_for_controller: "Compare the six digits, then approve on the other device",
      receiving: "Approved. Checking.",
      done: "Approved and checked. Finishing now.",
      failed: "Didn't work; your request stands. Get a new link.",
      expired: "Link expired; your request stands. Get a new link.",
    },
    codeLabel: "Check code",
    codeHint: "These six digits must match the ones on your other device.",
    parseError: "That does not look like a recovery link from your other device.",
  },
  ended: {
    vetoed: "A device said this wasn't you. Nothing changed.",
    stale: "Your account changed while waiting. Start over.",
    cancelled: "You stopped asking. Nothing changed on this device.",
  },
  startOver: "Start over",
  forgetAttempt: "Forget this attempt",
  forgetEffect: "Forgets what this attempt checked",
  contacts: {
    label: "Relationship code (contacts only)",
    add: "Add code",
    entryHint: "Only if you have one. It brings your contacts back",
    mismatch: "Check both codes. The second must be the one made with this safety code",
    wrong: "That code wasn't made with your safety code",
    unreadable: "The saved contacts can't be opened with that code",
    locked: "Your contacts are locked with your Relationship code. Added later, they hear about your new device only then",
    open: "Your contacts will come back",
  },
  outcome: joinCopy.outcome,
};

/** A new safety code from Settings > Recovery (ADR-0205). */
export const replaceRecoveryCopy = {
  action: "Make a new safety code",
  pausedBody: "Recovery updates paused after a device change. Make a new code to resume.",
  body: "The old code works until the new one is active",
} as const;

/** A device that still works helps another device get the account back (ADR-0203). */
export const approveRecoveryCopy: ApproveRecoveryCopy = {
  action: "Help another device get the account back",
  heading: "Help another device get the account back",
  body: "Only for your own new device. Never use it for someone else.",
  show: "Show the link and code",
  back: "Back",
  linkHeading: "Link for the new device",
  notInvitation: "This is not an invitation to chat and not a link to add a device.",
  waiting: "Waiting for the new device (5 minutes)",
  codeLabel: "Check code",
  codeHint: "Approve only if the digits match and it's you",
  confirm: "Yes, this is me",
  confirmNote: "This removes the account from every old device, including this one.",
  decline: "No, stop this",
  state: {
    waiting_for_device: "Waiting for the new device.",
    awaiting_confirmation: "The new device is asking. Compare the digits.",
    approved: "Approved. The new device now has the account.",
    declined: "Stopped. Nothing was approved.",
    failed: "Didn't work; nothing approved. Start again.",
    expired: "Link expired. Start again.",
  },
  outcome: joinCopy.outcome,
};

/** The words on the invite QR card, which also travel with the saved picture. */
export const inviteCardCopy = {
  caption: "Scan to message me on OM",
  detail: (expiresAt: number): string => `Works once, until ${new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(expiresAt)}`,
  fileName: "OM-QR.png",
} as const;

export const onboardingCopy: OnboardingCopy = {
  ...onboardingBase,
  // "I already use OM" (deviation D24): offered only when this install can reach a delivery service for the linking ceremony.
  join: {
    choiceHeading: "How would you like to start?",
    startNew: "Start new",
    startNewHint: "A new account on this device",
    useExisting: "I already use OM",
    useExistingHint: "Link to your OM on another device",
    protectHeading: "Secure this device first",
    protectBody: "OM locks itself here before joining your account",
    protectAction: "Next: Secure this device",
    back: "Back",
    link: joinCopy,
    recover: {
      choice: "I lost my devices",
      hint: "With the recovery key you saved",
      protectHeading: "Secure this device first",
      protectBody: "OM locks itself here before finding your account",
      protectAction: "Next: Secure this device",
      lost: lostDevicesCopy,
    },
  },
};

/** The one notice shown for a push while OM is closed: no name, count, chat or text (ADR-0210). Stored for the service worker when alerts are turned on. */
export const alertsNotice = { title: "OM", body: "New message" } as const;
/** The Android app's own standing notice while it listens (ADR-0364). */
export const alertsListening = "Waiting for new messages";
export const alertsCopy: AlertsCopy = {
  heading: "Notifications",
  intro: "Get notified on this device when someone writes, even when OM is closed",
  infoLabel: "More about notifications",
  privacy: "A notification only says New message. Your browser's push service (Google, Apple or Mozilla) learns when this device is woken, never who wrote or what.",
  ios: "On iPhone and iPad (iOS 16.4+), add OM to your Home Screen first (Share, then Add to Home Screen) and open it there.",
  limit: "Notifications can be late, for example in power saving. Nothing is lost.",
  calls: "Calls ring only while OM is open",
  loading: "Loading",
  loadFailed: "Notifications could not be loaded. Try again in a moment.",
  unavailable: {
    no_browser: "This browser cannot show notifications while OM is closed.",
    needs_install: "Add OM to your Home Screen first, then open it from there and come back here.",
    no_home: "Your Beacon doesn't offer notifications",
    many_profiles: "Notifications work only with one profile on this device",
    unfinished: "Finish setting up first to get these",
  },
  failure: {
    denied: "Blocked. Allow notifications in your browser or phone settings.",
    refused: "Your Beacon did not accept this device. Notifications stay off.",
    full: "Too many devices. Turn notifications off on another one.",
    unreachable: "OM could not reach your Beacon. Notifications stay off; try again in a moment.",
    failed: "Notifications could not be turned on. Nothing was changed.",
    unavailable: "Notifications are not available here.",
  },
  off: "Off on this device",
  on: "On for this device",
  turnOn: "Turn on notifications",
  turnOff: "Turn off",
  maximum: {
    title: "Turn on notifications at Maximum Privacy?",
    body: "Notifications let your browser's push service see when each one arrives. Maximum Privacy keeps that off.",
    confirm: "Turn on anyway",
    keepOff: "Keep off",
  },
  paused: { body: "Maximum Privacy pauses new sign-ups. Existing ones can last 30 days unless turned off.", keep: "Keep notifications on" },
  turnedOn: "Notifications are on for this device.",
  turnedOff: "Notifications are off for this device.",
};

/** Settings > Notifications > More: which chats may wake this device. Applied at your Beacon, like muting a chat. */
export const messageSoundCopy = {
  label: "Sound for new messages",
  hint: "A short chime on this device. Muted chats stay silent",
} as const;

export const notifyTypesCopy = {
  heading: "Which chats notify you",
  hint: "Off means quiet, like a muted chat",
  chats: "Chats",
  rooms: "Group chats",
} as const;

export const protectionCopy: ProtectionCopy = {
  heading: "Protection",
  intro: "All levels use the same strong encryption",
  scope: "For now it only changes recovery: how long yours waits, whether OM asks before a contact's finishes, and how your contacts are saved.",
  loading: "Loading protection",
  loadFailed: "Protection could not be loaded. Try again in a moment.",
  levelsLabel: "Protection levels",
  level: {
    recommended: { name: "Recommended", body: "Accepts a contact's recovery by itself after a wait" },
    hardened: { name: "Hardened", body: "Asks you to confirm it's them" },
    maximum: { name: "Maximum Privacy", body: "Most careful. Asks too, and your contacts need a second code" },
  },
  custom: "Custom: changed one by one. Pick a level to reset.",
  inUse: "In use",
  use: (name) => `Use ${name}`,
  cost: {
    hardened: "You will be asked each time a contact gets their account back. Make a new safety code to have getting yours back wait 7 days, not 3.",
    maximum: "You will be asked each time a contact gets their account back. Your contacts aren't saved for recovery until you make a new safety code, which comes with a second one. With that code, getting your account back waits 7 days, not 3.",
  },
  loosen: {
    title: (name) => `Use ${name} instead?`,
    body: {
      recommended: "OM will accept a contact's account recovery by itself after its waiting time, without asking you. This is less careful.",
      hardened: "OM will ask you to confirm a contact's account recovery, but this level is less careful than the one you use now.",
      maximum: "This level is less careful than the one you use now.",
    },
    confirm: (name) => `Yes, use ${name}`,
    keep: "Keep what I have now",
  },
  applied: (name) => `Now using ${name}.`,
  refused: "Nothing changed. Try again in a moment.",
};

export const recoveryCopy: RecoveryCopy = {
  heading: "Recovery",
  loading: "Loading recovery",
  loadFailed: "Recovery details could not be loaded. Try again in a moment.",
  back: "Back to recovery",
  policy: {
    on: "Recovery is on. If you lose your devices, you can get your account back.",
    pending: "Save your safety code to finish recovery. Until then, losing this device could lose the account.",
    off_explicit: "Recovery is off. If you lose all your devices, this account is gone.",
  },
  custodiansHeading: "Where your recovery is kept",
  custodian: {
    synced_passkey: "Your passkeys",
    recovery_key: "Your safety code",
    trusted_contacts: "People you trust",
    spare_device: "A spare device or security key",
  },
  distributionBound: "(works only with this version of OM)",
  scopesHeading: "What recovery can bring back",
  scope: {
    identity: { title: "Your account", body: "Who you are on OM and control of your devices." },
    history: { title: "Your messages", body: "Past messages from an encrypted backup." },
    provider: { title: "Your delivery service", body: "How OM reaches your delivery service and contacts." },
  },
  delay: (ms) => `To keep a thief out, getting your account back on a new device takes ${durationText(ms)} unless one of your devices approves it sooner. Any of your devices can stop it.`,
  recoveryKeySaved: "You have a safety code.",
  recoveryKeyNone: "You do not have a safety code.",
  recoveryKeyOnce: "OM showed your safety code once, when you made it. For your safety it cannot be shown again.",
  incomingAlert: "Someone is trying to get into your account on a new device. If it was not you, stop it.",
  earlierCodeAlert: "Someone tried to use an earlier safety code for your account.",
  alertsNeedAttention: "Recovery alerts need attention.",
  recordNeedsNewKey: "Recovery needs a new safety code.",
  recordFinishing: "OM is finishing your recovery setup. You do not need to do anything.",
  recordNeedsAttention: "Recovery is not up to date. OM could not confirm that your latest changes are saved.",
  recordTooLarge: "Recovery information is too large to save, so recovery is not up to date.",
  reconnectionLimited: "Your contacts aren't saved. Make a new safety code to save them under a second code",
  relationshipCode: "After losing every device, your contacts come back only with your Relationship code",
  recordRetry: { action: "Try again", done: "OM is trying again" },
  review: "Review it",
  requestsHeading: "Recoveries",
  direction: { incoming: "On another device", outgoing: "Started on this device" },
  requestState: { waiting: "Waiting", completed: "Finished", vetoed: "Stopped", cancelled: "Cancelled", stale: "No longer valid" },
  started: (ms) => `Started ${timeFormat.format(ms)}`,
  activatesAt: (ms) => `Can finish ${timeFormat.format(ms)} unless it is stopped`,
  activatesUnknown: "OM cannot say yet when this can finish.",
  stopIncoming: "Stop this recovery",
  cancelOutgoing: "Cancel my recovery",
  pendingHeading: "Still in progress",
  pendingKind: { StartRecovery: "Starting a recovery", VetoRecovery: "Stopping a recovery" },
  start: {
    action: "Start a recovery",
    heading: "Start a recovery",
    body: "Choose what you want back. Each kind of recovery is separate.",
    scopeLegend: "What do you want back?",
    custodianLegend: "Use",
    consequences: {
      identity: [
        "Your other devices will be told and any of them can stop it.",
        "It finishes after the waiting time, or sooner if one of your devices approves it.",
        "When it finishes, devices that were not part of it lose control of your account.",
      ],
      history: ["Brings back past messages only, not account control."],
      provider: ["Reconnects your delivery service only, not account control."],
    },
    confirm: "Start recovery",
    cancel: "Cancel",
    done: "Recovery finished.",
  },
  veto: {
    heading: { incoming: "Stop this recovery?", outgoing: "Cancel your recovery?" },
    consequences: {
      incoming: [
        "The recovery will not finish.",
        "They may have your safety code or passkey. OM helps you replace it.",
      ],
      outgoing: ["The recovery stops. You can start a new one later."],
    },
    confirm: { incoming: "Stop it", outgoing: "Cancel it" },
    cancel: "Go back",
    done: "Stopped.",
  },
  outcome: outcomeCopy("Not done."),
  // A contact's recovery of their own account (ADR-0190 UI copy keys). Calm, never certain: OM waits, it does not know.
  contact: {
    region: (name) => `${name} is recovering their account`,
    days: (days) => (days <= 0 ? "less than a day" : days === 1 ? "about a day" : `about ${String(days)} days`),
    waiting: {
      title: (name) => `${name} is recovering their account on a new device`,
      body: (days) => `OM is waiting ${days} to be sure it is really them. Messages you write will be delivered once the new device is confirmed.`,
      check: (name) => `Check with ${name}`,
      checkDetail: (name) => `Call or meet ${name} to be sure. Their other devices can stop this if it is not them.`,
      decline: "This isn't them",
      declineNote: (name) => `Your chat stays as it is and nothing new is opened. ${name} can ask again.`,
    },
    ready: {
      title: (name) => `The wait is over. Is this really ${name}?`,
      consent: (name) => `Say yes only if you checked with ${name} another way. OM will then use their new device for this chat, and their safety code will change.`,
      confirm: "Yes, it's them",
      decline: "This isn't them",
      checking: "One more check is needed before this can finish.",
    },
    accepted: (name) => `${name} recovered their account on a new device. Your chat and earlier messages are unchanged. Their safety code changed.`,
    vetoed: (name) => `${name}'s own device stopped this. Nothing changed in your chat.`,
    declined: (name) => `You turned this down. Your chat with ${name} is unchanged. They can ask again.`,
    outcome: outcomeCopy("Not done."),
  },
};

export const deviceScannerCopy = {
  ...scannerCopy,
  heading: "Scan the QR on your other device",
  cameraFailed: "The camera did not start. Type the link from your other device instead",
} as const;

/** "Connect now" (ADR-0325): reading the code on the other person's screen. */
export const nearbyScannerCopy = {
  ...scannerCopy,
  heading: "Scan the code on their screen",
  cameraFailed: "The camera did not start. Paste their code instead",
} as const;

export const recoveryScannerCopy = {
  ...scannerCopy,
  heading: "Scan the QR on your other device",
  cameraFailed: "The camera did not start. Type the link from your other device instead",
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
  title: "OM: the chat app that\u2019s truly yours",
  description: "OM is a fast, uncluttered, open-source messenger with strong end-to-end encryption, designed so that no single company, server, or app store is indispensable. Beta.",
  brand: "OM",
  beta: "Beta",
  headline: "The messaging app you own",
  lead: "A fast, open-source messenger with strong end-to-end encryption. No single company, server or app store is indispensable. Simple enough for your grandma, with advanced controls if you want them.",
  buttons: ["Say hi"],
  // The first screen rotates these (operator, 2026-12-28); the first is also the heading's name. landing.css times six.
  taglines: [
    "Say hi to the people you love",
    "Your account, your chats",
    "No company earns from your chats",
    "No ads, nothing to sell you",
    "Groups, calls, photos and files",
    "No phone number needed",
  ],
  aboutLink: "What\u2019s OM?",
  startUsing: "Say hi",
  chat: { label: "What using OM should feel like", incoming: ["Install OM", "Pick a name", "Say hello"], reply: "That\u2019s it? \u{1F642}" },
  byline: { label: "A SeedLife project", url: https("lonunjie.org") },
  why: {
    heading: "Another app?!",
    intro: "We like messaging, but it is confusing that there are so many apps. We are building the one messaging app to have the **best features combined.**",
    points: [
      { title: "Closed doors", body: "Most apps do not talk to each other. If your friends are on a different app, you either join it or lose touch." },
      { title: "Free is not always free", body: "Many apps cost nothing because your attention, and sometimes your data, pays the bills. When you are not the customer, you can end up being the product." },
      { title: "Private only if you find the switch", body: "Some popular apps (\u{1F44B} Telegram) leave end-to-end encryption off unless you turn it on yourself, and some chats can never use it. Until it is on, the company behind the app can read your messages." },
      { title: "Private, but still watching", body: "Some apps do encrypt your messages and still collect plenty around them: who you talk to, when, how often and from where. Others add extras, like AI summaries (Meta \u{1F440}), that send your messages to their servers to work." },
      { title: "Good, but in one pair of hands", body: "The best private messengers are wonderful (\u{1F44F} Signal), and we are grateful for them. Still, each depends on one organization and one set of servers, and most start with your phone number." },
    ],
    closing: "Most of the world\u2019s messengers are built to make money, and that shapes what they do with your conversations. None of them fully holds the ideals of a kind messenger that leaves your data with you. It\u2019s [[our]] data, we should [[own]] it. So **we are building the [[one]] we wished existed.**",
  },
  names: {
    heading: "What\u2019s in a name?",
    intro: "OM stands for many things, here are some of them.",
    items: [
      { title: "*O*pen-source *M*essenger", body: "A gift to everyone.", link: { label: "Anyone can read it, check it, run it, and make it better.", url: https("github.com/lonunjie/om") } },
      { title: "*0*M", body: "Zero total control. Nobody, including us, gets total control. Real systems need helpers, but no one should be able to switch you off or own the whole network." },
      { title: "*O*pen *M*essenger", body: "Not a walled garden. Other apps can talk to OM without asking permission." },
      { title: "*O*wn *M*essenger", body: "Make it yours: your identity, your look, your own setup. No central OM account needed." },
      { title: "*O*ur *M*essenger", body: "Made for people who gather: families, friends, teams and communities, each with their own spaces and rules." },
      { title: "*O*h *M*essenger", body: "Friendly, lively and human. Designed to be easy: if you can send a text, you can use OM. We always kept Grandma in mind." },
      { title: "*O*ne *M*essenger", body: "Our vision, if possible, is to have just one messaging app that connects everyone." },
    ],
  },
  security: {
    heading: "Security & privacy",
    intro: "OM is new, and we would rather be honest about it than impressive.",
    points: [
      "OM is in beta and no human cryptographer has audited it yet. Things go wrong in a beta. Back up for safety.",
      "Your messages travel through a small helper called the delivery service. It knows when you are online and how many messages you send. What you write stays scrambled, so it cannot read it.",
      "Releases are signed. The signing root needs two of three keys (two hardware wallets and one software key) plus a post-quantum key, all held by one custodian. Against coercion that is no stronger than one key.",
    ],
    links: [
      { label: "Found a problem or have an idea? Tell us on GitHub", url: https("github.com/lonunjie/om/issues") },
      { label: "Read the full security policy", url: https("github.com/lonunjie/om/blob/main/SECURITY.md") },
    ],
  },
  follow: {
    heading: "Follow along",
    links: [
      { label: "Bluesky", icon: "bluesky", url: https("bsky.app/profile/lonunjie.org") },
      { label: "X", icon: "x", url: https("x.com/lonunjie") },
      { label: "YouTube", icon: "youtube", url: https("www.youtube.com/@lonunjie") },
      { label: "GitHub", icon: "github", url: https("github.com/lonunjie") },
      { label: "Email us", icon: "email", url: ["mailto", "hi%40lonunjie.org"].join(":") }, // no literal address in the HTML: Cloudflare Email Address Obfuscation would inject a script and break the signed manifest digest of index.html
    ],
  },
  install: {
    heading: "Install OM as an app",
    intro: "OM works in your browser, and it feels nicer installed. It then opens in its own window like any other app.",
    ios: "iPhone and iPad (Safari): tap the Share button, then Add to Home Screen.",
    android: "Android (Chrome): open the menu, then Install app.",
    desktop: "Desktop (Chrome, Edge): choose Install in the address bar or the browser menu.",
    installButton: "Install OM",
    installed: "OM is installed on this device.",
    iosHint: "To install on this device, tap Share, then Add to Home Screen.",
  },
  selfHost: {
    heading: "Run your own copy",
    body: "You should not have to take anyone's word for it, including ours. Grab the code and host your very own copy of this app.",
    link: https("github.com/lonunjie/om"),
    linkLabel: "OM on GitHub",
  },
  footer: {
    prefix: "OM is a ", seedlife: "SeedLife", seedlifeUrl: https("lonunjie.org"), suffix: " project.", privacy: "Privacy policy",
  },
};

export const copyNoticeCopy: CopyNoticeCopy = {
  text: "This is a self-hosted copy of OM. The official site is ",
  linkLabel: "omchat.app",
  url: https("omchat.app"),
};

export const homeCopy: HomeCopy = {
  heading: "How your messages travel",
  intro: "Your Beacon holds locked messages until picked up. It can't read them.",
  currentHeading: "Your Beacon now",
  none: "No Beacon is set up. Nothing leaves this device until you choose one.",
  address: (url) => `Address: ${url}`,
  showAddress: "Show address",
  hideAddress: "Hide address",
  source: { chosen: "You picked this one", default: "This one came with OM" },
  checkingCurrent: "Checking that it works",
  selfReported: "That is its own word. OM can't check who runs it.",
  changeHeading: "Use a different Beacon",
  changeBody: "Paste its address. OM checks it first, and nothing changes until you say so.",
  urlLabel: "Beacon address",
  urlHint: "Starts with https://",
  check: "Check this Beacon",
  checking: "Checking this address.",
  changeWarning: "Both people need the same Beacon. Chats may pause until they switch.",
  useThis: "Use this Beacon",
  useAnyway: "Use it anyway",
  alreadyUsing: "This is the Beacon you are already using.",
  saveFailed: "This choice could not be saved, so nothing changed.",
  saved: "Saved. OM will use this Beacon the next time it connects.",
  reconnect: "Connect now (you will unlock OM again)",
  useDefault: "Go back to the Beacon that came with OM",
  disconnect: "Stop using this Beacon",
  cleared: "Your choice was removed. OM will use the default the next time it connects.",
  invalid: HOME_INVALID,
  result: HOME_RESULT,
  lost: {
    heading: "Some messages cannot reach you here",
    body: (n) => `${plural(n, "mailbox", "mailboxes")} already taken on this Beacon, so ${n === 1 ? "that chat" : "those chats"} won't get messages. Ask them to invite you again, or use another Beacon.`,
    item: (reference) => `Reference ${reference}`,
  },
  back: "Back to settings",
  media: {
    heading: "Calls past the free allowance",
    intro: "Big calls, and calls that can't connect directly, use your Beacon's free monthly allowance.",
    loading: "Checking this month's calls.",
    readFailed: "Couldn't check this month's calls right now.",
    retry: "Try again",
    used: (usedGb, budgetGb) => `${usedGb} GB of ${budgetGb} GB used this month.`,
    resets: (resetsAt) => `It starts again on ${new Date(resetsAt * 1000).toLocaleDateString("en", { month: "long", day: "numeric", timeZone: "UTC" })}.`,
    choiceLabel: "When the allowance is used up",
    end: "End large calls",
    endHint: "Those calls stop until next month. Nothing is billed.",
    pay: "Keep going, billed up to my limit",
    payHint: (gbPerUsd) => `Calls carry on, billed to the account that runs your Beacon at $1 for every ${String(gbPerUsd)} GB, and end once your monthly limit is reached. If that account can't be billed, calls end as with the first choice.`,
    limitLabel: "Monthly limit in US dollars",
    limitHint: (maxUsd) => `A whole number of dollars, from 1 to ${maxUsd.toLocaleString("en")}.`,
    limitInvalid: (maxUsd) => `Enter a whole number of dollars from 1 to ${maxUsd.toLocaleString("en")}.`,
    save: "Save",
    saving: "Saving",
    saved: "Saved. Your Beacon uses this choice from now on.",
    saveFailed: "That didn't save. Check your connection and try again.",
  },
  advanced: {
    // In the Beacon page's "More" fold (ADR-UIUX-0019); not "Advanced", which is now its own Settings page.
    toggle: "More than one Beacon",
    listHeading: "Your Beacons",
    listIntro: "If one stops, messages go through another by themselves.",
    role: { main: "Main", backup: "Backup", leaving: "Moving away" },
    sameAccount: "In the same account as your main Beacon, so it is not a real backup",
    add: {
      toggle: "Add a backup Beacon",
      intro: "A second Beacon of your own keeps chats working if the main one stops.",
      relay: { cloudflare: onboardingCopy.relay.cloudflare, setup: onboardingCopy.relay.setup },
      check: "Check and add",
      cancel: "Cancel",
      already: "You already have this Beacon in your list. Nothing was changed.",
      full: "You already have as many Beacons as OM can keep track of. Nothing was added.",
      sameAccount: "That Beacon is in the same account as your main one, so it would not be a backup. Nothing was added.",
      added: "Added. OM will use it as a backup the next time it connects.",
    },
    move: {
      heading: "Move to a different Beacon",
      body: "Add the new one as a backup, then move away from the old one. Nothing sent meanwhile is lost.",
      needBackup: "You need a second Beacon to move to. Add a backup first.",
      action: "Move away from this one",
      retry: "Try moving again",
      confirmHeading: "Move away from this Beacon?",
      confirmBody: "Chats switch to your other Beacon. No messages are lost.",
      confirmInvites: "Unaccepted invites stop working. Share new ones.",
      yes: "Move away",
      no: "Keep using it",
      working: "Moving your chats.",
      done: "OM is moving your chats to your other Beacon. Connect again to finish.",
      stuck: (n) => `${plural(n, "chat", "chats")} can't move yet: ${n === 1 ? "it has" : "they have"} no other Beacon to use, so ${n === 1 ? "it stays" : "they stay"} on this one for now. Keep both running, give OM a few minutes to set up the other, then try moving again.`,
      failed: "That did not work, and nothing was changed. Try again.",
    },
  },
};

/** Settings > Backup file: save the chats to a file, and read them back. Plain words; what a backup does and does not hold is said up front. */
export const backupCopy = {
  heading: "Backup file",
  intro: "Keep your chats in your own file, to read if you lose this device",
  holds: {
    heading: "What is in a backup file",
    yes: "Who you talked to and every message on this device",
    no: "Not your account, keys or safety code, so it can't send as you. It does hold the keys of channels you made here. To chat again, ask for a new invite.",
    care: "Whoever has the file and password can read your chats and post in your channels. Nobody can recover the password.",
  },
  save: {
    heading: "Save a backup file",
    password: "Choose a password",
    again: "Type it again",
    warning: "Forget this password and nobody can open the file",
    slow: "Takes a few seconds",
    action: "Save backup file",
    working: "Making your backup",
    done: (name: string) => `Saved ${name}. Keep a copy somewhere safe.`,
    nothing: "No chats to back up yet",
    notSaved: "Not saved. Try again or choose another place.",
  },
  restore: {
    heading: "Restore from a backup file",
    hint: "Adds saved copies: read-only, and OM can't check they're genuine",
    file: "Choose the backup file",
    password: "Password for this file",
    action: "Restore chats",
    working: "Opening the backup",
    done: (chats: number, messages: number) => `Restored ${plural(chats, "chat", "chats")} with ${plural(messages, "message", "messages")}. They are in your chat list.`,
    nothingNew: "Nothing new in that backup",
    already: (n: number) => `${plural(n, "chat", "chats")} already on this device ${n === 1 ? "was" : "were"} left as ${n === 1 ? "it is" : "they are"}.`,
  },
  errors: {
    not_a_backup: "That isn't an OM backup file",
    unsupported_version: "This backup comes from a newer version of OM. Update OM and try again.",
    unsupported_profile: "This backup comes from a newer version of OM. Update OM and try again.",
    unsupported_parameters: "This version of OM can't open this file",
    truncated: "This file is incomplete. Get it again.",
    malformed: "This file is damaged. Nothing was restored.",
    wrong_password: "Wrong password. Try again.",
    tampered: "This file was changed after saving. Nothing was restored.",
    invalid_content: "Not a chat backup OM can read. Nothing was restored.",
    too_large: "Your chats are too large for one backup file in this version of OM.",
    empty_password: "Type the backup password.",
    failed: "That did not work, and nothing was changed. Try again.",
    no_chats: "You have no chats to back up yet.",
  },
} as const;

/** Settings > Lock: what protects this device and how to change it, without technical words. */
/** Settings > Delete this identity (ADR-0294). */
export const deleteIdentityCopy = {
  /** Shown only to someone who has not finished setting up (ADR-0354): their chats live in this browser alone. */
  guestWarning: "Your chats are only in this browser. Delete this profile or clear browser data and they\u2019re gone. Finish setting up first.",
  heading: "Delete this profile",
  intro: "This closes the profile for good. It can't be undone, even with your recovery key.",
  facts: [
    "People you talked with are told, and keep their copies.",
    "Offline contacts find out later.",
    "Your invites and address stop working, and waiting messages are removed.",
    "Chats and keys leave this device. Save a backup first to keep your history.",
  ],
  /** Core can tell only people whose connection is finished. */
  unconnected: (n: number): string => `OM can't tell ${n === 1 ? "one person" : `${String(n)} people`}: your connection with ${n === 1 ? "them" : "them"} isn't finished.`,
  /** Added for this person's own Beacon and channels (ADR-0377 decision 3). */
  channels: (n: number): string => `${n === 1 ? "Your channel is" : `Your ${String(n)} channels are`} deleted from your Beacon with every post. People who follow ${n === 1 ? "it" : "them"} keep what their device already holds, and copies made elsewhere stay.`,
  devices: "Your other devices lose this profile and your Beacon. Delete channels made there first.",
  beaconMine: "Your Beacon stays in your Cloudflare account. OM asks you about it afterwards.",
  beaconGuests: (n: number): string => `${n === 1 ? "One person uses" : `${String(n)} people use`} your Beacon as ${n === 1 ? "a guest" : "guests"}. Nothing changes for them unless you remove the Beacon afterwards.`,
  beaconShared: "Another device set up your Beacon, so it stays",
  beaconInUse: "Your other profiles on this device go on using your Beacon.",
  understand: "I understand this can't be undone",
  action: "Delete this profile",
  failed: "Not deleted. Nothing changed.",
  notHere: "Can't delete yet: all your main devices must agree, which OM can't collect yet.",
  wiping: "The profile is closed",
  loading: "Loading",
  loadFailed: "Couldn't load. Try again.",
} as const;

/** "Use my existing OM instead", for an invited person who made a new OM and has another (ADR-0377 decision 4): the same closing, then linking. */
export const useExistingCopy = {
  ask: "Already use OM on another device?",
  open: "Use my existing OM instead",
  heading: "Use your existing OM here",
  intro: "Closes the new OM you just made and connects this device to your existing one. Can't be undone.",
  facts: [
    "Chats from the new OM don't move and are removed here.",
    "People in them are told. Invite them again from your existing OM.",
    "Have your other device ready: it shows the code.",
  ],
  understand: "I understand that these chats don't move",
  action: "Close the new OM and continue",
  back: "Keep the new one",
  /** Leaves the page that takes the other device's link, when an invitation is waiting. */
  toInvite: "Back to the invitation",
  failed: "Not closed. Nothing changed.",
} as const;

/** From the moment the profile is closed until this device forgets it (ADR-0377 decision 3). */
export const closingCopy = {
  heading: "Closing your profile",
  steps: {
    telling: "Telling the people you talked with",
    channels: "Deleting your channels",
    devices: "Ending your other devices' access to your Beacon",
    mailboxes: "Taking down your mailboxes",
    wiping: "Removing it from this device",
  },
  untold: {
    heading: "Some people have not been told yet",
    body: "Closed, but not everyone was told. If you don't wait, they find out when messages fail.",
    wait: "Keep trying",
    go: "Don't wait",
  },
  stuck: {
    heading: "Some things are still there",
    body: "Try again. If you remove the profile now, OM can't delete these for you.",
    again: "Try again",
    go: "Remove it from this device anyway",
  },
  left: {
    channels: (n: number): string => `${n === 1 ? "One of your channels is" : `${String(n)} of your channels are`} still on your Beacon, and anyone with the link can read ${n === 1 ? "it" : "them"}.`,
    channelsUnknown: "OM could not check your channels. Any you made may still be on your Beacon.",
    devices: (n: number): string => `${n === 1 ? "One of your other devices" : `${String(n)} of your other devices`} can still use your Beacon.`,
    devicesUnknown: "OM could not check which other devices can still use your Beacon.",
    devicesUnsure: (n: number): string => `${n === 1 ? "One device" : `${String(n)} devices`} can still use your Beacon. OM left ${n === 1 ? "it" : "them"} alone, because it can't tell which of your profiles ${n === 1 ? "it belongs" : "they belong"} to.`,
    mailboxes: (n: number): string => `${n === 1 ? "One mailbox" : `${String(n)} mailboxes`} could not be taken down. ${n === 1 ? "It runs" : "They run"} out without your keys, and nobody can read what is in ${n === 1 ? "it" : "them"}.`,
  },
  wipeFailed: "Closed, but some copies remain here. Reload to finish.",
} as const;

/** The page after the profile is gone: what is left, and "Remove my Beacon too" (ADR-0377 decision 3). Names Cloudflare, because the person acts there. */
export const leftBehindCopy = {
  heading: "Your profile is deleted",
  removedHeading: "Your Beacon is removed",
  still: "Your Beacon is still in your Cloudflare account, with what is stored on it.",
  checking: "Checking who else uses it",
  nobody: "No guest uses it now.",
  guests: (n: number): string => `${n === 1 ? "One person uses" : `${String(n)} people use`} it as ${n === 1 ? "a guest" : "guests"}. If you remove it, they lose their mailbox and the messages waiting there.`,
  guestsUnknown: "Couldn't check for guests. Any would lose their mailbox and waiting messages.",
  remove: "Remove my Beacon too",
  keep: "Keep my Beacon",
  confirm: {
    heading: "Remove your Beacon for good",
    body: "Deletes waiting messages, channel pages and your recovery record. Can't be undone.",
    info: "What happens at Cloudflare",
    more: [
      "You sign in to Cloudflare first. While OM removes the Beacon, Cloudflare lets it manage every Worker (small online program) in your account, not only OM's. OM deletes only your Beacon and hands the permission back.",
      "The steps pass through OM's website for that minute. It keeps nothing.",
    ],
    calls: "The permission also covers everything Cloudflare calls Realtime in your account. OM deletes only what it made there for your Beacon's calls.",
    devices: "Devices not opened since may not know the profile is closed.",
    yes: "Sign in and remove it",
    no: "Back",
  },
  opening: "Taking you to the sign-in page",
  removing: "Removing your Beacon, then checking that it is gone",
  failed: {
    declined: "You didn't allow it, so your Beacon is still there.",
    refused: "The sign-in turned OM down. That's on us. Your Beacon is still there.",
    expired: "Sign-in didn't finish; your Beacon is still there.",
    sign_in: "Sign-in didn't finish; your Beacon is still there. Try soon.",
    blocked: "Couldn't reach Cloudflare from this browser. Your Beacon is still there.",
    wrong_account: "Wrong Cloudflare account. Nothing changed.",
    unknown: "Can't tell if it's gone. Try again; OM checks first.",
    still_there: "Cloudflare didn't remove your Beacon",
    cannot_update: "OM didn't set this Beacon up, so it can't remove it",
    start: "Couldn't open sign-in. Your Beacon is still there.",
    deploy: "Cloudflare did not answer as expected, so your Beacon is still there. Try again in a minute.",
    // Never sent by a removal; worded because the reasons are one list.
    release: "Your Beacon is still there.",
    no_account: "Your Beacon is still there.",
    no_free_name: "Your Beacon is still there.",
    not_confirmed: "Your Beacon is still there.",
    same_account: "Your Beacon is still there.",
    calls_refused: "Your Beacon is still there.",
    storage_refused: "Your Beacon is still there.",
    maybe_changed: "OM can't tell whether your Beacon is gone. Try again: OM looks first.",
    deleted_not_made: "OM can't tell whether your Beacon is gone. Try again: OM looks first.",
    save: "Your Beacon is still there.",
  },
  details: "Details",
  again: "Try again",
  stop: "Stop here",
  leftHeading: "What is left",
  nothing: "Nothing of it is left on your Beacon or on this device.",
  left: {
    beacon: (address: string): string => `Your Beacon, in your Cloudflare account: ${address}`,
    beaconInUse: (address: string): string => `Your Beacon, which your other profiles here use: ${address}`,
    shared: (address: string): string => `The Beacon another device of yours set up: ${address}. OM can't tell from here who uses it.`,
    backup: (address: string): string => `Your backup Beacon: ${address}`,
    copyHere: "Some copies remain here. Clear this site's data to finish.",
    untold: "Some people weren't told; they find out when messages fail.",
    friend: "Your place on your friend's Beacon ends within 30 days",
  },
  byHand: "You can remove a Beacon yourself in Cloudflare",
  byHandInfo: "How to remove a Beacon in Cloudflare",
  byHandSteps: (name: string | undefined): readonly string[] => [
    "Sign in at dash.cloudflare.com with the account the Beacon is in, and open Workers & Pages.",
    `Choose ${name ?? "the one the address starts with"}, open Settings, and press Delete at the end of the page.`,
    "Its users lose their mailbox and stored data for good.",
  ],
  done: "Done",
  back: "Back",
} as const;

export const helpCopy = {
  heading: "Get help",
  infoLabel: "More about reports",
  intro: "OM is in beta, so tell us what breaks and what you wish it did",
  public: "Reports on GitHub are public. Use the private form for security problems.",
  privacy: "Never paste messages, your safety code or password. OM fills in version and browser; edit before sending.",
  actions: {
    problem: { title: "Report a problem", hint: "Something broke or looks wrong", url: https("github.com/lonunjie/om/issues/new?template=bug.yml") },
    idea: { title: "Suggest an idea", hint: "Something you wish OM did", url: https("github.com/lonunjie/om/discussions/new?category=ideas") },
    browse: { title: "See what others reported", hint: "Check whether someone already said it", url: https("github.com/lonunjie/om/issues") },
    security: { title: "Report a security problem", hint: "Tell us privately, not in public", url: privateReportForm },
  },
  newTab: "(opens GitHub in a new tab)",
  log: {
    title: "Add a diagnostic log",
    hint: "What OM did lately, to paste into your report",
    intro: "No names, messages, addresses or keys. It stays here unless you copy it.",
    header: (version: string, build: string, platform: string, installed: boolean | undefined): string =>
      `OM web ${version}, build ${build}, ${platform}${installed === true ? ", installed app" : installed === false ? ", browser tab" : ""}`,
    empty: "Nothing recorded yet",
    copy: "Copy log",
    clear: "Clear log",
    copied: "Copied. Paste it into your report",
    copyFailed: "Couldn't copy. Select the text",
    cleared: "The log is empty now",
  },
};

// Settings > Help and about > What OM is made of (ROADMAP, operator 2026-12-21). Plain words, no security claims; the beta line stays.
export const madeOfCopy = {
  title: "What OM is made of",
  hint: "The app, your Beacon and your keys, in plain words",
  intro: "Three pieces, with no company in the middle",
  parts: [
    {
      heading: "The app",
      body: [
        "What you're using, in a browser or from its own icon.",
        "Messages are locked before they leave; only the chat can open them.",
        "Its code is open to anyone.",
      ],
    },
    {
      heading: "Your Beacon",
      body: [
        "A small online service that holds locked messages until collected.",
        "It can't read them. It runs on your free account; until then, your inviter's.",
        "Your Beacon page shows what it can and cannot see.",
      ],
    },
    {
      heading: "Your keys",
      body: [
        "Keys lock your messages. Made on your device; OM's makers never get them.",
        "Lose every device and your passkey or recovery key gets your account back; a backup file, your chats.",
      ],
    },
  ],
  beta: "OM is in beta. It has not been independently audited, and we make no security claims.",
} as const;

// Settings > Help and about > Support OM (operator brief, 2026-12-21; docs/handoff/2026-12-21-support-om-section.md). Spreading the
// word first, money last and folded. Nothing is posted or sent without the person's own press. Same copy rules as the app: no
// security claims until audited, "no company in the middle" is the value line, people move for their people.
export const supportCopy = {
  heading: "Support OM",
  infoLabel: "More about supporting OM",
  line: "The best help is telling the people you talk to",
  more: ["OM grows when people bring their people. Money matters less.", "Nothing sends until you press, and you can edit every word."],
  invite: { title: "Invite someone", hint: "Send your own invite link to someone you want to talk to" },
  post: {
    title: "Tell more people about OM",
    hint: "A message for your feed or a group, with a link to OM's site",
    label: "Your message",
    noGuestPass: "Links to OM's site, not your invite",
    shuffle: "Another wording",
    share: "Share",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Couldn't copy. Select the text",
    shareFailed: "Couldn't share. Copy it instead",
    places: "Post it on",
    morePlaces: "More places",
    linkOnly: (place: string) => `${place} takes only the link. Copy the message first if you want it too`,
    pasteIn: (place: string) => `Copied. Open ${place} and paste it there`,
    newTab: "(opens in a new tab)",
    empty: "Write something first",
  },
  otherWays: {
    title: "Other ways to help",
    hint: "Testing, reviews, code, design and more",
    items: [
      "Report problems and ideas from Get help above",
      "Try OM on your own phones and computers, and tell us what breaks",
      "Help a friend or someone in your family set up",
      "Run a Beacon for your family",
      "Write or record an honest review",
      "Star or share the project on GitHub",
      "Help with code, design, words or accessibility",
    ],
    project: "Open the project on GitHub",
  },
  money: {
    title: "Support development",
    hint: "If you want to give money, this is where",
  },
} as const;

export const lockCopy = {
  heading: "Lock",
  loading: "Checking",
  failed: "Couldn't check the lock",
  warning: "Anyone who can use this browser can read your chats.",
  modes: {
    none: { title: "Not locked on this device", body: "OM opens without asking" },
    device: { title: "Locked by this device", body: "Asks for your fingerprint, face or code" },
    "device-shared": { title: "Locked by your passkey", body: "Asks for your passkey. Your passkey syncs, so whoever signs in to that account could open your chats." },
    password: { title: "Locked by your password", body: "Asks for your password" },
  },
  changeHeading: "Change how OM opens",
  actions: {
    addPassword: { title: "Add a password", hint: "OM asks for it each time it opens" },
    changePassword: { title: "Change password", hint: "Pick a new one; you need the current one" },
    removePassword: { title: "Remove password", hint: "Keep the device prompt, drop the password" },
    devicePrompt: { title: "Use this device's fingerprint, face or code", hint: "Uses a passkey kept by this device" },
    stop: { title: "Stop locking on this device", hint: "Opens without asking" },
  },
  password: {
    current: "Current password",
    next: "New password",
    again: "Type it again",
    save: "Save password",
    remove: "Remove password",
    cancel: "Cancel",
    working: "Saving. This takes a few seconds.",
  },
  device: {
    body: "Your browser asks twice: to make the passkey, then check it",
    start: "Continue",
    waiting: "Confirm on this device.",
    cancel: "Cancel",
    unavailable: "This browser could not use a device prompt, so nothing changed.",
  },
  stop: {
    heading: "Stop locking on this device?",
    warning: "Anyone using this browser or its data can read your chats. Only on your own device.",
    confirm: "Stop locking",
    cancel: "Keep locking",
  },
  done: "Saved",
  idle: {
    heading: "Lock when away",
    hint: "Asks again after you're away",
    never: "Only when I close OM",
    after: (minutes: number) => (minutes === 60 ? "After 1 hour" : minutes === 1 ? "After 1 minute" : `After ${String(minutes)} minutes`),
    needsLock: "Add a password or device prompt first",
    now: "Lock now",
  },
} as const;

/** Settings > Display: how OM looks on this device. */
export const displayCopy = {
  heading: "Appearance",
  hint: "This browser only",
  appearance: { heading: "Light or dark", auto: "Match this device", light: "Light", dark: "Dark" },
  textSize: { heading: "Text size", hint: "Also widens spacing", default: "Standard", large: "Large", larger: "Larger", largest: "Largest" },
  density: { heading: "Spacing", hint: "Compact fits more", comfortable: "Comfortable", compact: "Compact" },
  motion: { heading: "Motion", system: "Match this device", reduced: "Less motion" },
  feel: { heading: "Feel", hint: "Focus is quieter, Playful is bouncier", focus: "Focus", balanced: "Balanced", playful: "Playful" },
  wallpaper: { heading: "Chat wallpaper", none: "None", blue: "Plain blue", grey: "Plain grey", dots: "Dots", stripes: "Stripes" },
  tabs: { heading: "Tabs", hint: "Chats is always first", calls: "Calls", people: "People", files: "Files", earlier: (tab: string) => `Move ${tab} earlier`, later: (tab: string) => `Move ${tab} later` },
} as const;

/** A Room's call line (ADR-0300). */
export const groupCallCopy: GroupCallCopy = {
  region: "Group call",
  start: "Start a call",
  startVideo: "Start a video call",
  join: "Join the call",
  joinVideo: "Join with video",
  inCall: (n: number) => n === 1 ? "1 person is in a call here" : `${String(n)} people are in a call here`,
  joinedTitle: (n: number) => `In the call, ${String(n)} people`,
  alone: "You’re in the call. Waiting for others to join.",
  leave: "Leave call",
  mute: "Mute microphone",
  unmute: "Unmute microphone",
  cameraOn: "Turn camera on",
  cameraOff: "Turn camera off",
  someone: "Someone",
  you: "You",
  otherDevice: "Other device",
  yourOtherDeviceVideo: "Video from your other device",
  youElsewhere: (n: number) => n === 0 ? "You’re in this call on your other device"
    : `You’re in this call on your other device, with ${n === 1 ? "1 other person" : `${String(n)} other people`}`,
  aloneOnTwoDevices: "You’re in the call on two devices. Waiting for others to join.",
  mutedForOtherDevice: "Muted: your other device is already in this call. Unmute to talk here.",
  preparing: "Getting your call ready…",
  tooMany: "Too big to connect everyone directly",
  peer: {
    connecting: "Connecting…",
    active: "Connected",
    interrupted: "Reconnecting…",
    failed: "Couldn’t connect",
    unreachable: "Can’t be reached privately",
  },
  errors: {
    unsupported: "This browser can’t make protected calls.",
    permission: "Your browser didn’t allow access to the microphone or camera.",
    device: "The microphone or camera isn’t available.",
    connection: "This call couldn’t connect.",
    refused: "This group doesn’t allow you to start or join a call.",
    noRelay: "No private route here for people who aren’t contacts",
    noForwarder: "Too big to join unless a contact hosts it",
    allowance: "The host has used up this month's calling allowance",
  },
  notAudited: "Group calls are a test feature. Not independently audited; no security claims.",
};

export const callCopy = {
  audio: "Audio call",
  video: "Video call",
  incoming: (name: string, media: string) => `${media} from ${name}`,
  withContact: (name: string) => `Call with ${name}`,
  unknownContact: "Your contact",
  missedFrom: (name: string) => `Missed call from ${name}`,
  identity: (name: string) => `For ${name}`,
  state: {
    incoming: "Incoming call",
    starting: "Starting call…",
    ringing: "Ringing…",
    connecting: "Connecting…",
    active: "Call connected",
    reconnecting: "Reconnecting…",
    ending: "Ending call…",
    ended: "Call ended",
    failed: "This call couldn’t connect directly.",
  },
  stillTrying: (name: string) => `Connecting, still trying to reach ${name}…`,
  reason: {
    busy: "They’re on another call.",
    declined: "Call declined",
    answered_elsewhere: "Answered on another device",
    timeout: "No answer",
    failed: "This call couldn’t connect directly.",
    hangup: "Call ended",
    canceled: "Call canceled",
  },
  answerAudio: "Answer audio",
  answerVideo: "Answer video",
  decline: "Decline",
  hangUp: "End call",
  mute: "Mute microphone",
  unmute: "Unmute microphone",
  cameraOn: "Turn camera on",
  cameraOff: "Turn camera off",
  dismiss: "Dismiss",
  retry: "Try again",
  cancel: "Cancel",
  preparing: "Getting your call ready…",
  noDirect: "Your protection settings need a private route, and this connection has none",
  errors: {
    unsupported: "This browser can’t make protected calls.",
    privacy: "Your protection settings need a private route, and this connection has none",
    permission: "Your browser didn’t allow access to the microphone or camera.",
    privateUnavailable: "A private route isn’t available right now.",
    relayConnection: "This call couldn’t connect.",
    device: "The microphone or camera isn’t available.",
    connection: "This call couldn’t connect directly.",
  },
  commands: { audio: "call", video: "video" },
  commandLabel: (kind: string, name: string) => `${kind} · ${name}`,
  microphone: "Microphone",
  camera: "Camera",
  speaker: "Speaker",
  chooseDevices: "Sound and camera",
  defaultDevice: "System default",
  deviceChoice: (label: string, n: number) => `${label} ${String(n)}`,
  playAudio: "Play call audio",
  videoFrom: (name: string) => `Video from ${name}`,
  theirVideo: "Their video",
  outputFailed: "This speaker couldn’t be selected.",
  openApp: "Open OM to answer before the call ends.",
};

/** Calls, People and Files (ADR-0159). */
/** The words of a call in the history, under Calls and inside a chat (ADR-0432). */
export const callLogCopy = {
  outcome: {
    outgoing: "Outgoing call", incoming: "Incoming call", missed: "Missed call", noAnswer: "Unanswered call", declined: "Declined call",
    busy: "Line busy", canceled: "Canceled call", elsewhere: "Answered on another device", failed: "Call didn’t connect",
  },
  missedSeveral: "Missed calls",
  time: (ms: number) => conversationCopy.view.formatTime(ms),
};

export const destinationCopy = {
  calls: {
    ...callLogCopy,
    none: "No calls yet, ring someone", newCall: "New call", back: "Back to calls", start: "Call someone", group: "Group call",
    audio: callCopy.audio, video: callCopy.video, clear: "Clear call history", clearBody: "Removes the list of calls on this device.", cancel: "Cancel",
  },
  people: { empty: "No one here yet, invite a friend" },
  files: { empty: "No files yet, send a photo", photo: "Photo", video: "Video", audio: "Audio", file: "File", time: (ms: number) => conversationCopy.view.formatTime(ms) },
};

export const expressiveCopy: ExpressiveCopy = {
  picker: "Stickers",
  reactions: "Custom reactions",
  close: "Close",
  loading: "Loading…",
  loadFailed: "Sticker packs couldn’t be loaded. Try again.",
  empty: "No stickers yet. Add a pack from a file or one someone sends.",
  emptyItems: "There are no items for this action in this pack.",
  recents: "Recent",
  favourites: "Favourites",
  packs: "Packs",
  items: "All items",
  addFavourite: (label) => `Add ${label} to favourites`,
  removeFavourite: (label) => `Remove ${label} from favourites`,
  favouriteFailed: "Your favourites couldn’t be changed. Try again.",
  recentFailed: "Recent items couldn’t be updated.",
  missingItem: "This item is unavailable on this device.",
  send: (label) => `Send ${label}`,
  allowUploadReuse: "Allow reuse of this upload",
  blobExposure: {
    shared_blob_linkage: "Reusing it lets your storage service and recipients link those chats.",
  },
  react: (label) => `React with ${label}`,
  sending: "Getting your sticker ready…",
  reacting: "Getting your reaction ready…",
  sendFailed: "This sticker couldn’t be sent.",
  reactionFailed: "This reaction couldn’t be added.",
  pending: "Waiting to send. You can close the picker.",
  approval: "This is waiting for your approval. You can close the picker.",
  needsAction: NEEDS_ACTION,
  sent: "Sticker sent.",
  roomFallback: "Sent as an image with text.",
  reacted: "Reaction added.",
  details: (pack) => `About ${pack}`,
  back: "Back",
  remove: (pack) => `Remove ${pack}`,
  removeQuestion: (pack) => `Remove ${pack} from this device?`,
  removeEffect: "Items already sent stay in the chat.",
  removing: "Removing pack…",
  removeFailed: "The pack couldn’t be removed. Try again.",
  removed: "Pack removed from this device.",
  review: "Review pack",
  importFile: "Add stickers from a file",
  dropFile: "Or drop a sticker pack file (.ompack) here",
  choosePackFile: "Choose one sticker pack file (.ompack).",
  packTooLarge: "This pack file is too large.",
  packNeedsEarlier: "This pack needs an earlier version.",
  packChanged: "The pack has changed. Open it for review again.",
  fileSentBy: "File sent by",
  previewItem: (label) => `Preview ${label}`,
  reviewFailed: "The pack couldn’t be opened for review.",
  install: (pack) => `Install ${pack}`,
  update: (pack) => `Update ${pack}`,
  installing: "Saving pack on this device…",
  installFailed: "The pack couldn’t be saved. Open it for review again.",
  installed: "Pack saved on this device.",
  perDevice: "Packs, favourites and recents stay on this device",
  signedBy: "Signed by",
  unsigned: "No signer is listed for this pack.",
  creator: "Creator listed by the pack",
  declaredLicense: "License stated by the pack",
  undeclaredLicense: "The pack does not state a license.",
  controllers: (threshold, count) => count === 0 ? "This pack has no controllers for updates." : `Updates need approval from ${String(threshold)} of ${String(count)} pack controllers.`,
  itemCount: (count) => count === 1 ? "1 item" : `${String(count)} items`,
  size: (bytes) => fileSize(Number(bytes)),
  release: (sequence) => `Release ${String(sequence)}`,
  show: "Show image",
  retry: "Try again",
  unavailable: "Image unavailable.",
  play: "Play",
  pause: "Pause",
};

export const bridgeCopy: BridgeCopy = {
  heading: "Bridges",
  empty: "No bridges in this conversation.",
  loading: "Checking bridge status…",
  loadFailed: "Couldn’t check bridge status.",
  changing: "Requesting the bridge change…",
  changeUnknown: "OM couldn’t confirm the bridge change. Check its status.",
  refresh: "Check bridge status",
  review: "Review",
  reviewName: (bridge) => `Review ${bridge}`,
  reviewTitle: "Review bridge",
  close: "Close bridge review",
  action: { admit: "Add bridge", remove: "Remove bridge" },
  consequence: {
    admit:
      "A member bridge reads everything shared. Export limits only control what it sends out.",
    remove:
      "After removal it gets nothing new. It and the other network may keep copies.",
  },
  membership: {
    proposed: "Bridge proposed",
    member: "Bridge is a full member",
    removed: "Bridge removed",
  },
  mapping: {
    active: "Bridging is active",
    revoked: "Bridge connection revoked",
    stale:
      "Sharing is paused. OM can’t confirm that the bridge connection is current.",
    endpoint_stopped: "Sharing through this bridge connection has stopped.",
  },
  approversAtInstall: "Approvers reported at install",
  approversAtProposal: "Approvers reported in the proposal",
  principal: "Bridge ID",
  network: "Connected network",
  scope: "Connected conversation",
  directionLabel: "Direction",
  direction: {
    outbound: "From OM to the other network",
    inbound: "From the other network to OM",
    both: "Both ways",
  },
  exports: "What OM shares with the other network",
  noExports: "Nothing",
  eventClass: {
    "message.create": "Messages and their attachments",
    "message.edit": "Message edits",
    "message.delete": "Message deletion requests",
    "reaction.set": "Reactions",
    "receipt.update": "Delivery and read receipts",
    "pin.set": "Changes to pinned messages",
    "moderation.redact": "Moderator deletion requests",
    "poll.create": "New polls",
    "poll.vote": "Poll votes",
    "poll.close": "Poll closures",
    "topic.create": "New topics",
    "topic.update": "Topic edits",
    "topic.status.set": "Topic status changes",
    "message.topic.set": "Messages moved between topics",
    "group.invite": "Group invitations",
    "group.accept": "Accepted group invitations",
    "group.decline": "Declined group invitations",
    "group.rejoin_request": "Requests to rejoin a group",
  },
  admissionBoundary:
    "For messages the bridge sends out, OM encryption will end at the bridge.",
  encryptionTo: (bridge) =>
    createElement(
      Fragment,
      null,
      "OM encryption protects this message to ",
      bridge,
      ".",
    ),
  externalSeparate: "Security on the other network is separate from OM.",
  externalClaim: "What the other network claims",
  noExternalClaim: "OM has no security claim for the other network.",
  outcome: {
    Committed: "Bridge change confirmed.",
    PendingAuthorization: "Waiting for approval.",
    PendingNetwork: "Waiting for a connection.",
    PendingReconciliation: "Checking whether the bridge change went through.",
  },
  rejected: {
    invalid: "OM couldn’t use these bridge details.",
    unsupported: "This version of OM doesn’t support this bridge change.",
    unauthorized: "You don’t have permission to make this bridge change.",
    revoked: "The authorization for this bridge change was withdrawn.",
    expired: "This bridge change has expired.",
    stale_state: "The bridge details changed. Review the current details.",
    conflict: "This bridge change conflicts with another change.",
    policy_denied: "The conversation’s rules prevent this bridge change.",
    quota: "This conversation has reached its bridge limit.",
    rate_limited: "Too many bridge changes were requested. Try again later.",
    integrity_failure: "OM couldn’t verify the bridge details.",
    unavailable: "This bridge change is unavailable right now.",
    not_found: "OM couldn’t find the bridge for this change.",
    too_large: "The bridge details exceed the size limit.",
    peer_recovering: "A participant is recovering their OM identity.",
    beacon_too_old: "Update your Beacon first: open Settings, then Your Beacon.",
    not_beacon_owner: "Only the device you set your Beacon up on can do this.",
  },
  needsAction: {
    authorize_with_device: "Approve this change on an authorized device.",
    confirm_security_change: "This bridge change needs security confirmation.",
    reauthenticate: "Unlock OM to continue this bridge change.",
    update_client: "Update OM to continue this bridge change.",
  },
  message: {
    author: "Message sent by bridge",
    foreignActor: "Name reported by the bridge",
    unknownActor: "Unknown sender",
    linkedIdentity: "Linked OM identity",
    noIdentityLink: "No current link",
    fidelity: "How the bridge carried this",
    flag: {
      exact: "Carried without changes.",
      lossy_formatting: "Some details could not be carried as written.",
      reply_target_unavailable: "The original message could not be linked.",
      edit_represented_as_new_message:
        "The bridge carried this edit as a new message.",
      delete_not_propagated:
        "The bridge couldn’t pass on the deletion request.",
      reaction_not_supported: "The bridge couldn’t pass on the reaction.",
      attachment_transcoded: "The bridge converted the attachment.",
      foreign_actor_unverified:
        "The sender’s identity on the other network is unverified.",
      origin_unverified: "The message’s original source is unverified.",
    },
    carry: {
      flattened:
        "The bridge carried this without its original thread or topic.",
      read_only_summary:
        "The bridge carried this as a read-only summary or link.",
      not_carried: "The bridge couldn’t carry this action.",
    },
  },
};

export const portabilityCopy: PortabilityCopy = {
  title: "Import and export",
  loading: "Checking which import and export options are available…",
  loadFailed: "Couldn’t load the import and export options.",
  retry: "Try again",
  back: "Back",
  reasons: {
    device_unavailable: "This device can’t do this.",
    unsupported: "This version of OM doesn’t support this.",
    policy_denied: "Your current settings don’t allow this.",
    unauthorized_device: "Use a device that’s already linked to this account.",
    wrong_account: "This archive belongs to a different account.",
    invalid_scope: "Check the chats and dates you chose, then try again.",
    not_an_archive: "Choose an OM Portable Archive file.",
    key_required:
      "This archive is protected in a way this version of OM can’t open.",
    wrong_passphrase:
      "That passphrase doesn’t open this archive. Check it and try again.",
    wrong_recovery_key:
      "That recovery key doesn’t open this archive. Check it and try again.",
    recovery_key_format:
      "That isn’t a whole recovery key. Check for missing or extra letters and try again.",
    invalid_archive: "OM couldn’t read this archive. Try another file.",
    integrity_failure: "The archive didn’t pass its checks. Try another copy.",
    too_large: "This file is too large for this device to handle.",
    read_failed:
      "OM couldn’t open the file. Choose it again or try another file.",
    write_failed: "OM couldn’t save the export. Try again.",
  },
  format: {
    archive: "OM Portable Archive",
    readable: "Readable copy",
  },
  mode: {
    read_only: "Read-only history",
    same_account: "Restore history to this account",
  },
  export: {
    title: "Export history",
    scope: "Choose what to export",
    format: "File format",
    formatHint: {
      archive: "A file that apps supporting the OM archive format can import.",
      readable: "Text files you can open and read.",
    },
    history: "History",
    historyKind: {
      chat: "Chats",
      space: "Spaces",
      publication: "Publications",
    },
    allHistory: "All available history",
    chooseHistory: "Choose individual chats, spaces or publications",
    noHistory: "There’s no history available to export in this format.",
    dates: "Date range",
    dateHint: "Leave a date blank for no limit on that end.",
    from: "From",
    to: "To",
    contents: "Include in the export",
    content: {
      media: "Attachments and media",
      contacts: "Contacts",
      aliases: "Aliases and profiles",
      provenance: "Information about where messages came from",
      local_preferences: "Bookmarks, pins and preferences",
    },
    noFormats: "No export formats are available.",
    chooseFormat: "Choose an available file format to continue.",
    chooseScope: "Choose the history or other items you want to export.",
    review: "Review export",
    plaintext:
      "The export is unencrypted. Anyone who gets a copy can read its contents.",
    archiveRetention:
      "This archive leaves out disappearing and view-once messages.",
    readableRetention: "A readable copy always leaves out view-once messages.",
    includeDisappearing: "Include disappearing messages in this copy",
    disappearingWarning:
      "Disappearing messages you include will stay in the exported files after their timers end.",
    protect: "Protect with a passphrase",
    protectHint:
      "Recommended. Only someone who knows the passphrase can open the archive.",
    passphrase: "Passphrase",
    confirmPassphrase: "Type the passphrase again",
    passphraseGuidance: (min) =>
      `At least ${String(min)} characters. Lose the passphrase and nobody, not even OM, can open this.`,
    passphraseTooShort: (min) =>
      `Use at least ${String(min)} characters.`,
    passphraseTooLong: (max) => `Use no more than ${String(max)} characters.`,
    passphraseMismatch: "The two passphrases don’t match.",
    protectedNotice:
      "The archive will be encrypted with your passphrase before it’s saved.",
    saveProtected: "Save protected archive",
    protectedSaved:
      "Keep your passphrase somewhere safe. You’ll need it to open this archive.",
    recoveryKeyOption: "Also make a recovery key",
    recoveryKeyOptionHint:
      "A second way to open the archive if you forget the passphrase. You’ll see the key once, right after saving.",
    recoveryKeyTitle: "Your recovery key",
    recoveryKeyKeep:
      "Save it now: it won’t show again. It opens the archive without the passphrase.",
    recoveryKeyCopy: "Copy recovery key",
    recoveryKeyCopied:
      "Copied. Paste it into your password manager now.",
    recoveryKeyCopiedOpen:
      "Copied. Paste it into your password manager, then clear the clipboard: other apps can read it.",
    recoveryKeyCopyFailed:
      "Couldn’t copy the key. Select it and copy it yourself, or write it down.",
    save: "Save unencrypted export",
    saving: "Saving your export…",
    cancelled: "Export cancelled.",
    failed: "Couldn’t start the export. Try again.",
    saved: "Export saved",
    again: "Export again",
  },
  import: {
    title: "Import history",
    chooseFile: "Choose archive file",
    changeFile: "Choose another archive",
    choosing: "Opening the archive…",
    chooseFirst: "Choose an archive file to continue.",
    locked: "This archive is protected. Enter its passphrase to open it.",
    passphrase: "Archive passphrase",
    unlock: "Open archive",
    unlocking: "Checking the passphrase…",
    unlockFailed: "Couldn’t check the passphrase. Try again.",
    lockedRecoveryKey:
      "This archive is protected. Enter its recovery key to open it.",
    recoveryKey: "Recovery key",
    recoveryKeyHint: (count) =>
      `${String(count)} letters and numbers. Spaces and capitals don’t matter.`,
    useRecoveryKey: "Use the recovery key instead",
    usePassphrase: "Use the passphrase instead",
    mode: "Import as",
    modeHint: {
      read_only:
        "You can read the imported history on this device. It gives you no access to send in those chats.",
      same_account:
        "Restore history on a device already linked to this account. The archive can’t change who has access.",
    },
    start: "Import history",
    importing: "Importing history…",
    fileCancelled: "File selection cancelled.",
    cancelled: "Import cancelled.",
    chooseFailed: "Couldn’t open the file chooser. Try again.",
    failed: "Couldn’t start the import. Try again.",
    imported: {
      read_only: "Imported as read-only history",
      same_account: "History restored to this account",
    },
  },
  repack: {
    title: "Update this archive",
    hint:
      "Saves a copy in the newest format. Your original stays.",
    protectedHint:
      "Choose a passphrase for the new copy. It can be the same one as before.",
    plainHint:
      "Add a passphrase if you want the new copy protected. Leave it empty to keep it unprotected.",
    passphrase: "Passphrase for the new copy",
    confirmPassphrase: "Type it again",
    recoveryKeyOption: "Also make a recovery key for the new copy",
    start: "Save updated copy",
    working: "Updating the archive…",
    cancelled: "The updated copy wasn’t saved.",
    failed: "Couldn’t update the archive. Your original file is unchanged.",
    saved: "Saved an updated copy. Your original file is unchanged.",
  },
  report: {
    title: "What carried over",
    source: "Source",
    destination: "Destination",
    from: {
      local_history: "History on this device",
      archive: "OM Portable Archive",
    },
    section: {
      preserved: "Kept",
      lossy: "Changed or left out",
      unverifiableAuthorship: "Who wrote it",
      missingMedia: "Missing attachments",
      timestampLimitations: "Dates and times",
      unsupportedFeatures: "Features that couldn’t carry over",
    },
    detail: {
      history: "History records kept",
      media: "Attachments kept",
      contacts: "Contacts kept",
      aliases: "Aliases and profiles kept",
      provenance: "Source information kept",
      local_preferences: "Bookmarks, pins and preferences kept",
      canonical_evidence: "Original message evidence kept",
      canonical_evidence_absent: "This export contains no original message evidence.",
      retention_unclassified: "Messages omitted because their keep or delete settings are unknown",
      outside_scope: "Items outside your selection",
      private_material: "Private account material left out",
      view_once: "View-once items left out",
      disappearing: "Disappearing items left out",
      expired: "Expired items left out",
      stale_control: "Older account or chat settings left inactive",
      control_needs_live_validation:
        "Archived access settings that need a current check",
      unverified_objects: "Items OM couldn’t verify",
      unverified_authorship: "Messages whose sender OM couldn’t verify",
      quarantined_records: "History records left out after checks",
      missing_media: "Attachments missing from the archive",
      unverified_timestamps: "Dates and times OM couldn’t verify",
      reactions_flattened: "Reactions were simplified",
      edits_unavailable: "Message edits couldn’t carry over",
      topics_unavailable: "Chat topics couldn’t carry over",
      deletion_history_unknown: "Past deletions couldn’t be checked",
    },
    count: (label, count) => `${label} (${count.toLocaleString("en")})`,
    empty: "No details were reported.",
  },
};

const serviceTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

export const servicesCopy: ServicesCopy = {
  heading: "Connected services",
  empty: "No connected services.",
  loading: "Checking services…",
  changing: "Waiting for the service action to finish…",
  loadFailed: "Couldn’t check connected services.",
  changeUnknown: "Couldn’t confirm what happened. Check the current state.",
  refresh: "Check current state",
  close: "Close",
  review: "Review",
  reviewName: (name) => `Review ${name}`,
  reviewTitle: "Review service",
  invocationTitle: "Review what will be shared",
  invocationReview: (name) => `Review what to share with ${name}`,
  status: {
    offered: "Available to install",
    installed: "Installed",
    revoked: "Permission revoked",
    removed: "Removed",
  },
  scopeLabel: "Where it’s installed",
  requestedScopeLabel: "Where it will be available",
  scope: {
    personal: "Personal",
    room: "Group",
    space: "Space",
  },
  spaceBoundary: "Installing in a Space alone gives no access to its groups.",
  modeLabel: "Data access",
  mode: {
    selected_context: "Invocation only",
    full_room_member: "Full group member",
    local_personal: "Local component",
  },
  modeConsequence: {
    selected_context:
      "It reads only what you choose to share.",
    full_room_member:
      "While a member, it can read everything in the group.",
    local_personal:
      "Runs on your device. Reading and sending off it need separate permission.",
  },
  requested: "Requested permissions",
  granted: "Granted permissions",
  noCapabilities: "None",
  access: "What can this service read?",
  noRead: "This service has no read access here.",
  localRead: "This service can read the following on this device.",
  noLocalRead: "No permission to read content here.",
  triggerClasses: "Events that trigger the service",
  noTriggerFilter: "No trigger filter",
  eventClass: bridgeCopy.eventClass,
  triggerFilter:
    "The filter limits when it acts. It can still read everything in the group.",
  previouslyShared: "The service may keep anything it already received.",
  addedBy: "Added by",
  addedFrom: "Added from",
  addedAt: "Added on",
  formatTime: (ms) => serviceTime.format(ms),
  author: {
    automation: "Automation",
    via: (person, service) =>
      createElement(Fragment, null, person, " · via ", service),
  },
  action: {
    install: "Install service",
    invoke: "Run service",
    revoke: "Revoke access",
    remove: "Remove service",
  },
  consequence: {
    revoke: "Revoke this service’s permission to act.",
    remove: "Remove this service from this installation.",
  },
  destination: "Who receives this",
  disclosure: "What leaves this device",
  disclosureExpires: "Request expires",
  shareAndRun: "Share and run",
  localDisclosure:
    "Runs on this device. Nothing selected is sent out.",
  discloseOnce: "If you continue, you’ll send the listed information once.",
  item: {
    trigger: "Triggering message",
    message: "Selected message",
    attachment: "Selected attachment",
    draft: "Selected draft",
    thread_or_topic: "Selected thread or topic",
    text: "Text you entered",
    participant: "Participant information",
    scope: "Conversation information",
  },
  tainted: "This invocation has read conversation content.",
  untainted: "This invocation hasn’t read conversation content.",
  egress: {
    blocked_by_conversation:
      "This chat blocks it from sending data off the device.",
    blocked_by_capability:
      "The service has no permission to send data off this device.",
    allowed: "The service has permission to send data off this device.",
    not_requested: "The service hasn’t asked to send data off this device.",
  },
  outcome: {
    Committed: "Service action complete.",
    PendingAuthorization: "Waiting for approval.",
    PendingNetwork: "Waiting for a connection.",
    PendingReconciliation: "Checking whether the service action went through.",
  },
  rejected: {
    invalid: "That service request was invalid.",
    unsupported: "This version of OM can’t do that yet.",
    unauthorized: "You don’t have permission to do that here.",
    revoked: "That access was withdrawn.",
    expired: "That request expired.",
    stale_state: "The service state changed. Review the current details.",
    conflict: "That conflicts with an earlier change.",
    policy_denied: "The conversation’s rules don’t allow this action.",
    quota: "A usage limit was reached.",
    rate_limited: "Too many attempts. Wait a moment before trying again.",
    integrity_failure: "A safety check failed, so this action stopped.",
    unavailable: "This action is unavailable right now.",
    not_found: "OM couldn’t find that service request.",
    too_large: "The selected content is too large to share.",
    peer_recovering: "This person is recovering their account.",
    beacon_too_old: "Update your Beacon first: open Settings, then Your Beacon.",
    not_beacon_owner: "Only the device you set your Beacon up on can do this.",
  },
  needsAction: {
    authorize_with_device: "Approve this on another device you already use.",
    confirm_security_change:
      "Review and confirm the security change to continue.",
    reauthenticate: "Unlock OM again to continue.",
    update_client: "Update OM to continue.",
  },
};

export const communitiesCopy: CommunitiesCopy = {
  place: {
    community: "Community",
    room: "Group",
    publication: "Publication",
    topic: "Topic",
  },
  loading: "Checking for updates…",
  changing: "Checking the result of your change…",
  loadFailed: "Couldn’t load this page. Try checking again.",
  changeUnknown: "Not confirmed. Check for an update first.",
  refresh: "Check for updates",
  close: "Close",
  outcome: {
    Committed: "Your change is confirmed.",
    PendingAuthorization: "Waiting for approval.",
    PendingNetwork: "Waiting for a connection.",
    PendingReconciliation: "Still checking what happened.",
  },
  rejected: {
    invalid: "Couldn’t do that with these details.",
    unsupported: "This action needs a newer version of the app.",
    unauthorized: "You don’t have permission to do this here.",
    revoked: "This invitation or permission was withdrawn.",
    expired: "This invitation or request has expired.",
    stale_state: "The latest information is needed before this can continue.",
    conflict: "Conflicting changes need to be resolved first.",
    policy_denied: "The rules here don’t allow this action.",
    quota: "There’s no room for this change right now.",
    rate_limited: "Too many requests. Check again later.",
    integrity_failure: "Couldn’t verify what’s needed.",
    unavailable: "This action is unavailable right now.",
    not_found: "This item is no longer available.",
    too_large: "This item exceeds the size limit.",
    peer_recovering: "The other person is recovering their account.",
    beacon_too_old: "Update your Beacon first: open Settings, then Your Beacon.",
    not_beacon_owner: "Only the device you set your Beacon up on can do this.",
  },
  needsAction: {
    authorize_with_device: "Use another authorized device to continue.",
    confirm_security_change: "Review the security change to continue.",
    reauthenticate: "Unlock your account to continue.",
    update_client: "Update the app to continue.",
  },
  action: {
    join_community: "Join Community",
    request_community_join: "Request to join Community",
    join_room: "Join Group",
    request_room_join: "Request to join Group",
    follow: "Follow Publication",
    unfollow: "Unfollow Publication",
  },
  community: {
    rooms: "Groups",
    publications: "Publications",
    communities: "Linked Communities",
    noRooms: "No Groups to show.",
    noPublications: "No Publications to show.",
    affiliation: {
      linked: "Linked by both sides",
      reference: "Listed as a reference",
    },
    delegated: "This group has given the Community specific permissions.",
  },
  directoryObservation: "The directory supplied this name and description.",
  admission: {
    observed: "The directory supplied these invitation details.",
    boundary: "Joining the Community does not join its groups.",
    roomBoundary: "This group handles membership separately.",
    review: "Review how to join",
    reviewTitle: "Review admission",
    membership: {
      community: {
        not_joined: "You haven’t joined this Community.",
        pending: "Your Community membership is pending.",
        joined: "You’re a member of this Community.",
        denied: "You can’t join this Community right now.",
      },
      room: {
        not_joined: "You haven’t joined this group.",
        pending: "Your group membership is pending.",
        joined: "You’re a member of this group.",
        denied: "You can’t join this group right now.",
      },
    },
    approval: "This invitation requires approval.",
    noApproval: "This invitation doesn’t require a separate approval.",
    useLabel: "Invitation uses",
    uses: {
      one_time: "One use",
      limited: "Limited uses",
      reusable: "Reusable",
    },
    expires: "Invitation expires",
    grants: "Permissions this invitation offers",
    noGrants: "No permissions listed.",
    evidence: {
      community_membership: (community) => createElement(Fragment, null, "This group checks membership in ", community, " when you ask to join."),
      community_role: (community, role) => createElement(Fragment, null, "This group checks for the ", role, " role in ", community, " when you ask to join."),
    },
  },
  authority: {
    heading: "Roles and restrictions",
    roles: "Assigned roles",
    noRoles: "No roles assigned.",
    permissions: "Why can they do this?",
    restrictions: "Restrictions",
    answer: {
      allowed: "Allowed",
      restricted: "Blocked by a restriction",
      not_granted: "Permission hasn’t been granted",
    },
    source: {
      direct: () => "Granted directly here",
      governance: () => "Granted by the rules here",
      role: (name) => createElement(Fragment, null, "Granted by the ", name, " role"),
      delegated: (name) => createElement(Fragment, null, "Granted through this group’s agreement with ", name),
    },
    restriction: {
      active: "In effect until its lift is confirmed.",
      pending: "Waiting for the restriction to be confirmed.",
      lifted: "The lift has been confirmed.",
    },
    intendedEnd: "Planned end",
  },
  governance: {
    notice: {
      orphaned: "Approvals are paused: no one can give them.",
      conflict: "Approvals are paused while decisions conflict.",
    },
    recovery: "Everything else carries on.",
    fork: "If approvers can’t resolve it, members can start a successor. Joining it is your choice.",
    openSuccessor: (name) => createElement(Fragment, null, "Open successor ", name),
  },
  room: {
    mode: { chat: "Group chat", forum: "Forum group", announcement: "Announcement group" },
    forum: "Topics share this group’s members.",
    announcement: "Announcements only. See your permissions.",
    participation: "Your permissions in this group",
    topics: "Topics",
    noTopics: "No topics to show.",
    topicStatus: { open: "Open", resolved: "Resolved", archived: "Archived" },
    backToRoom: (name) => createElement(Fragment, null, "Back to ", name),
  },
  publication: {
    publicFeed: "Public feed with posts signed by the publisher.",
    provenance: {
      confirmed: "Posts were checked against this Publication’s publisher.",
      checking: "Publisher details are still being checked.",
      conflict: "Conflicting publisher changes are unresolved.",
    },
    following: "Following",
    notFollowing: "You aren’t following this Publication.",
    followBoundary: "Following saves the feed. It isn’t joining.",
    discussion: "Discussion group",
    discussionBoundary: "The discussion group has its own members and rules.",
    noPosts: "No posts to show.",
    edited: "Edited by the publisher",
    retracted: "The publisher retracted this post.",
    copiesRemain: "Copies of this public post may still exist elsewhere.",
    richText: conversationCopy.richText,
  },
  formatTime: (atMs) => serviceTime.format(atMs),
};

export const pluginsCopy: PluginsCopy = {
  heading: "Plugin settings",
  loading: "Checking plugin settings…",
  changing: "Waiting for OM to confirm the change…",
  loadFailed: "Couldn’t check plugin settings.",
  changeUnknown: "Not confirmed. Check the settings before retrying.",
  refresh: "Check again",
  close: "Close",
  empty: "This plugin isn’t installed.",
  publisher: "Publisher",
  version: "Version",
  requested: "Requested permissions",
  granted: "Granted",
  disabled: "Disabled",
  approvalRequired: "This permission stays off until you approve it.",
  beyondCeiling: "New in this version. Off until you approve it.",
  noCapabilities: "No permissions requested.",
  requestedOrigins: "Requested websites",
  readDoesNotAllowEgress: "Reading never allows sending. Websites and other services each need permission.",
  tainted: "This plugin has read chat content.",
  egress: {
    blocked: "Blocked from sending data off this device.",
    policy_authorized: "This chat’s settings allow this plugin to send data off this device.",
    one_shot_selected: "Allowed once: your selection, to the place you confirmed.",
    export_authorized: "This chat has separately approved ongoing sharing outside this device.",
  },
  conversationPolicy: {
    one_to_one: "Sharing out needs both people’s permission, except a one-time share you confirm.",
    room: "Sharing out needs permission in chat settings, except a one-time share you confirm.",
  },
  runtime: {
    active: "Installed on this device",
    isolation_unavailable: "Off here: content plugins can’t run separately from OM.",
    revoked: "Plugin access revoked",
  },
  capability: {
    "ui.composer_action": "Add an action where you type messages",
    "ui.message_action": "Add an action to a message menu",
    "ui.panel": "Show a plugin panel",
    "ui.settings_page": "Show plugin settings",
    "content.read_selected": "Read the text of messages you select",
    "content.read_current_conversation": "Read the text of messages in the current chat",
    "content.search_local_scope": "Search and read the text of messages in the approved scope on this device",
    "content.read_attachment_selected": "Read the contents of attachments you select",
    "compose.insert": "Add text to a draft",
    "compose.create_draft": "Create drafts",
    "conversation.send_message": "Send messages with your approval. You confirm every send.",
    "conversation.set_reaction": "React to messages",
    "conversation.open": "Open a chat",
    "net.fetch_origin_scoped": "Connect to approved websites",
    "storage.plugin_private": "Save its own data on this device",
    "notifications.plugin_local": "Show notifications on this device",
    "service.invoke": "Send requests to an approved service",
  },
  review: { install: "Review install", update: "Review update", confirm_send: "Review message" },
  reviewGrant: (capability) => `Review “${capability}”`,
  grantScope: "Applies to",
  title: {
    install: "Review plugin install",
    update: "Review plugin update",
    approve: "Approve a plugin permission?",
    revoke: "Revoke plugin access?",
    remove: "Remove this plugin?",
    confirm_send: "Send this message?",
  },
  action: {
    install: "Install plugin",
    update: "Update plugin",
    approve: "Approve permission",
    revoke: "Revoke access",
    remove: "Remove plugin",
    confirm_send: "Send message",
    cancel_send: "Cancel send",
  },
  consequence: {
    install: "Permissions marked Disabled stay off until you approve them.",
    update: "Permissions marked Disabled stay off if you update.",
    confirm_send: "Check who gets it and what. You confirm every send.",
    revoke: "Ends its permissions. Recipients may keep shared data.",
    remove: "Removes it and its access here. Recipients may keep shared data.",
  },
  destination: "To",
  message: "Message",
  pluginControls: "Controls provided by the plugin",
  pluginInput: "Plugin text field",
  pluginButton: "Plugin action",
  pluginSubmit: "Submit to plugin",
  pluginControlUnavailable: "The plugin hasn’t provided an action for this control.",
  outcome: {
    Committed: "Done.",
    PendingAuthorization: "This change is waiting for approval.",
    PendingNetwork: "This change is waiting for a connection.",
    PendingReconciliation: "OM is still checking whether this change went through.",
  },
  needsAction: {
    authorize_with_device: "Use an authorized device to continue.",
    confirm_security_change: "Review and confirm the change to continue.",
    reauthenticate: "Unlock OM again to continue.",
    update_client: "Update OM to continue.",
  },
  errors: {
    1: "OM couldn’t understand the plugin’s request.",
    2: "It asked for a permission OM doesn’t know.",
    3: "The plugin hasn’t been given this permission.",
    4: "The plugin’s permission has expired.",
    5: "Sharing rules blocked it from sending chat content.",
    6: "OM needs your confirmation before the plugin can send this message.",
    7: "Both people in this chat need to allow the plugin to share chat content off this device.",
    8: "OM couldn’t verify where the plugin’s request came from.",
    9: "The plugin reached a resource limit.",
    10: "OM’s current settings blocked this plugin action.",
    11: "OM couldn’t authorize this plugin version.",
    12: "OM couldn’t show the controls this plugin provided.",
  },
};

/** Addresses like name@example.org (ADR-0290). */
const ADDRESS_INVALID: Readonly<Record<AddressErrorCode, string>> = {
  empty: "Type an address first.",
  no_domain: "An address has two parts, like name@example.org.",
  name_too_long: "That name is too long. Names can be up to 32 characters.",
  name_character: "Names can use letters, numbers, dots, dashes and underscores.",
  name_shape: "No dot, dash or underscore at the ends or twice in a row.",
  mixed_script: "Mixed alphabets make look-alike names.",
  domain_shape: "The part after @ is not a web address.",
  domain_not_ascii: "Use plain letters after @ (xn-- for other alphabets).",
};
export const discoveryCopy: DiscoveryCopy = {
  find: {
    heading: "Find someone by their address",
    label: "Their address",
    placeholder: "name@example.org",
    privacy: "That site sees your internet address, not who you are. They hear nothing until you ask.",
    search: "Look up",
    searching: "Looking up…",
    invalid: ADDRESS_INVALID,
    notFound: "No one has that address.",
    unreachable: "Couldn’t reach that address. Check it.",
    ownAddress: "That is your own address.",
    failed: "That did not work. Try again.",
    resultLabel: "Who answered",
    labelNote: "This is the name they gave themselves. OM has not checked it.",
    keyChanged: "Its key changed. If unexpected, check with them another way first.",
    looksLike: (a) => `This looks like ${a}, which you wrote to before, but it is a different address.`,
    send: "Send request",
    sent: "Request sent. They will see it when they next open OM.",
    queued: "Request saved. It will be sent when you are back online.",
    rejected: { conflict: "You already asked this person.", expired: "That lookup is too old. Look the address up again.", not_found: "That lookup is gone. Look the address up again." },
  },
  mine: {
    heading: "Your address",
    body: "Anyone with your address can send a request; you decide. Take it down any time.",
    nameLabel: "Pick a name",
    publish: "Publish address",
    addressLabel: "Your address",
    copy: "Copy",
    copied: "Copied.",
    copyFailed: "Could not copy. Select the address and copy it yourself.",
    wellKnownHelp: (d) => `For this address to work, ${d} has to serve this text at /.well-known/om:`,
    unpublish: "Take down",
    unpublishConfirm: "Take down for good",
    queued: "Saved. It goes out when you’re online.",
    failed: "That did not work. Try again.",
    rejected: { conflict: "You already have that address.", quota: "You can have up to 4 addresses.", unavailable: "Finish setting up first.", stale_state: "Finish setting up this identity first." },
    invalid: ADDRESS_INVALID,
  },
};

/**
 * The invitee's join screen (ADR-0354). No Cloudflare, GitHub, Beacon, relay or "delivery service" here: the one line behind the
 * info icon says what the inviter's side can see, in plain words (ADR-0130 rule 2 names the account only on the sign-in page).
 */
export const joinInviteCopy = {
  heading: (name: string | null): string => (name === null ? "You\u2019re invited" : `${name} invited you`),
  /** Setup opened from a group link (ADR-0373): the link names nobody, so say what comes after setup. */
  groupHeading: "You\u2019re invited to a group. Set up, then ask to join",
  nameLabel: "Your name",
  namePlaceholder: "Your name",
  nameMissing: "Type the name your friend should see.",
  nameTooLong: (max: number): string => `Please use at most ${String(max)} characters.`,
  join: "Join",
  infoLabel: "What can they see?",
  info: [
    "Until you finish setting up, messages go through your friend\u2019s delivery service. It sees who and when, never what you write.",
    "Finishing takes a minute and moves it all to yours.",
  ],
  otherDevice: "Already use OM on another device?",
  useExisting: "Use my existing OM",
  joiningLabel: "Joining",
  joiningLines: (name: string | null): readonly string[] => [name === null ? "Saying hi" : `Saying hi to ${name}`, "Making your keys", "Almost there"],
  full: (name: string | null): string => `This invite can\u2019t add anyone now. Ask ${name ?? "your friend"} for a new one.`,
  normalSetup: "Set up on my own instead",
  failed: "That didn\u2019t work. Check your connection.",
  retry: "Try again",
} as const;

/** Joining through a group link before setting up, on the sharer's delivery service (ADR-0453). The name is the group's. */
export const joinGroupCopy = {
  ...joinInviteCopy,
  heading: (group: string | null): string => (group === null ? "You\u2019re invited to a group" : `Join ${group}`),
  nameMissing: "Type the name the group should see.",
  info: [
    "Until you finish setting up, messages go through the delivery service of whoever shared this link. It sees who and when, never what you write.",
    "Finishing takes a minute and moves it all to yours.",
  ],
  joiningLines: (): readonly string[] => ["Getting you ready", "Making your keys", "Almost there"],
  full: (): string => "This link can\u2019t add anyone new right now. You can still join after setting up.",
};

/** "What is a Beacon?" under the setup heading, for everyone who reaches setup (ADR-0376). Plain enough for a child, and true. */
export const beaconExplainerCopy: BeaconExplainerCopy = {
  open: "What is a Beacon?",
  heading: "What is a Beacon?",
  close: "Close",
  picture: "Your own mailbox, with your key",
  lines: [
    "Phones aren\u2019t always on, so something holds your letters until you pick them up. That\u2019s your Beacon.",
    "Most apps send everyone\u2019s mail through one company. OM gives you your own mailbox.",
    "Friends drop in locked letters. Only your devices have the key.",
    "It\u2019s in your free Cloudflare account. We don\u2019t own it or have a key.",
    "Cloudflare runs it, so it can see when letters move, their size and origin, and maybe who writes to whom. It can\u2019t read them.",
  ],
  link: "How OM works",
  url: https("github.com/lonunjie/om/blob/main/docs/HOW_OM_WORKS.md"),
  opensNewTab: "(opens in a new tab)",
};

/** The gentle bar a guest sees after an hour, and what replaces the writing box after a day (reading always works). */
export const guestCopy = {
  bar: "Almost there, finish setup in a minute",
  waits: "Sending waits until you finish setting up. Reading still works.",
  /** The inviter's service said this guest place ends (R-266). `date` is the day new messages stop reaching this person. */
  closing: (date: string): string => `Finish setting up by ${date}. After that, new messages can\u2019t reach you.`,
  closed: "New messages can\u2019t reach you until you finish setting up",
  start: "Continue with Google or Apple",
  later: "Not now",
} as const;

/** Settings > Message delivery: the people using your Beacon as a first home (ADR-0354). A Beacon knows no names. */
export const guestsListCopy = {
  heading: "People using your Beacon",
  intro: "Friends you invited, until they set up their own. Your Beacon sees who and when, never what.",
  none: "Nobody right now.",
  loadFailed: "Couldn't ask your Beacon. Try again soon.",
  joined: (when: string): string => `Joined ${when}`,
  state: { live: "Using it now", removed: "Removed", expired: "Ended by itself" },
  remove: "Remove",
  removeLabel: (when: string): string => `Remove the guest who joined ${when}`,
  removeNote: "They can still read, but can\u2019t start anything new here.",
  removeFailed: "That did not work. Try again.",
} as const;

/** The one early ask for notifications in first run (ADR-UIUX-0019 amendment): one big button, asked again at most once a week. */
export const alertsAskCopy = {
  heading: "Never miss a hi",
  ask: "Hear about new messages, even when OM is closed",
  yes: "Turn on notifications",
  no: "Not now",
  install: "On iPhone or iPad, first add OM to your Home Screen (Share, then Add to Home Screen)",
  gotIt: "Got it",
  label: "Notifications",
} as const;

/** OM's alerts at the top of the chat list (ADR-0359). One line each and no full stop; the rest sits behind the info button. */
export const systemAlertsCopy = {
  label: "From OM",
  more: "More about this",
  later: "Not now",
  joinLine: (n: number, group: string) => (n === 1 ? `Someone is waiting to join ${group}` : `${String(n)} people are waiting to join your groups`),
  joinMore: "An admin lets each new person into this group",
  joinDeviceLine: (group: string) => `A new device is waiting to join ${group}`,
  joinDeviceMore: "In this group, an admin approves each new device",
  joinAction: "Review",
  updateLine: "Beacon update is ready",
  updateAction: "Update",
  repairLine: "Your Beacon isn't answering",
  repairAction: "Repair",
  busyLine: "Your Beacon is unusually busy",
  busyBody: "Today's free use may not last. It could be your chats or unwanted requests. If it keeps happening, move to another Beacon; today's use isn't returned.",
  busyWait: (resetsAt: number) => `If it runs out, new messages wait with the sender until ${new Date(resetsAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, then arrive.`,
  busyAction: "Move",
  busyBlock: "Block them before adding it, on every device, and leave shared groups or remove them. If already added, they may have its address.",
  spentLine: "Today's free use has probably run out",
  spentBody: (resetsAt: number) => `Your Beacon was nearly out of free use and isn't answering. It restarts at ${new Date(resetsAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}; your messages wait here until then.`,
} as const;

/** Message requests from people who were not sent an invite (ADR-0360). */
export const requestsCopy = {
  title: "Message requests",
  row: (n: number) => (n === 0 ? "Message requests" : `Message requests (${String(n)})`),
  dropping: "Many strangers are asking. People you invited can still reach you",
  none: "No requests waiting",
  ignored: (n: number) => `Ignored (${String(n)})`,
  showAgain: "Show again",
  blockedName: (name: string) => `Blocked ${name}`,
  blocked: (n: number) => `Blocked (${String(n)})`,
  unblock: "Unblock",
} as const;

/** When the service that carries messages cannot be reached. Calm, no blame, nothing to do. */
export const beaconDownCopy = { waiting: "Messages are waiting to send. OM keeps trying." } as const;

const freeUseClock = (seconds: number): string => new Date(seconds * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Settings > Your Beacon: today's share of the Beacon's free daily allowance (ADR-0356). One-line text has no full stop. */
export const freeUseCopy: FreeUseCopy = {
  heading: "Today's use",
  today: (percent, cloudflare) => (cloudflare ? `Free Cloudflare account: ${String(percent)}% of today's limit used` : `${String(percent)}% of your Beacon's daily limit used`),
  loading: "Checking today's use",
  readFailed: "Couldn't check today's use",
  retry: "Try again",
  metric: { requests: "Requests to your Beacon", storage: "Work inside your Beacon", rows: "Changes your Beacon saved", stored: "Stored on your Beacon" },
  storedOf: (used, ceiling) => `${used} of ${ceiling}`,
  storedNote: "This doesn't reset daily",
  ofCeiling: (used, ceiling) => `${used} of ${ceiling} free`,
  startsAgain: (resetsAt) => `Starts again at ${freeUseClock(resetsAt)}`,
  counted: "Your Beacon counts this itself, so it can run a little behind",
  nearTitle: "Close to today's limit",
  nearBody: (resetsAt) => `Resets at ${freeUseClock(resetsAt)}. If it runs low, photos and files wait first, then new messages.`,
  uploadsTitle: "Photos and files are waiting",
  uploadsBody: (resetsAt) => `Held until ${freeUseClock(resetsAt)} so messages keep arriving.`,
  fullTitle: "New messages are waiting",
  fullBody: (resetsAt) => `New messages to you and your guests wait with senders until ${freeUseClock(resetsAt)}, then arrive. You can still read everything already here.`,
  storedNearTitle: "Your Beacon is nearly out of space",
  storedNearBody: "Open OM on your devices to make room. Messages keep arriving.",
  storedFullTitle: "Your Beacon is out of space",
  storedFullBody: "Open OM on your devices to make room. Messages wait with senders.",
};

const setupSignIn = onboardingCopy.relay.cloudflare.signIn;
/**
 * Settings > Your Beacon: the update card (ADR-0358). It reuses the setup sign-in's words where they stay true, and keeps the
 * account-wide permission and the pass-through line behind the info button (ADR-0130 rule 2, ADR-0353 decision 8).
 */
export const beaconUpdateCopy: BeaconUpdateCopy = {
  heading: "A new version is ready",
  body: "Your chats and settings stay as they are",
  done: "Your Beacon is up to date",
  signIn: {
    ...setupSignIn,
    heading: "Update your Beacon",
    start: "Update your Beacon",
    line: "Sign in once. It takes a minute",
    intro: "OM checks the new version is signed, then installs it in your Cloudflare account. It may pause for a few seconds. Nobody independent has checked it yet.",
    permission: "While it updates, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. OM changes only your Beacon, then gives the permission back. Cloudflare talks only to OM's website, so the update passes through it; nothing is kept.",
    account: "Use the account you set up your Beacon with",
    steps: { ...setupSignIn.steps, deploying: "Updating your Beacon. This part takes a minute", checking: "Checking that it works" },
    notAnswering: "Sent, not confirmed yet. Wait a minute, then press Check again.",
    failed: {
      ...setupSignIn.failed,
      declined: "You didn't allow it. Your Beacon works as before.",
      refused: "The sign-in turned OM down. That's on us. Your Beacon works as before.",
      sign_in: "Sign-in didn't finish. Nothing changed; try again soon.",
      blocked: "This browser couldn't finish. Your Beacon works as before.",
      release: "Couldn't check the new version is signed, so nothing changed. Try later.",
      no_account: "That isn't your Beacon's account. Sign in with the one you set it up with.",
      cannot_update: "Can't update from here now. Your Beacon works as before.",
      deploy: "Update didn't finish. Your Beacon works as before; try again soon.",
    },
  },
};

/** Settings > Your Beacon while an up-to-date Beacon has no help for calls (ADR-0381). */
export const beaconCallsCopy: BeaconUpdateCopy = {
  heading: "Help for calls",
  body: "Group calls with more than 4 devices, on more networks, using your free Cloudflare account",
  done: "Help for calls is on",
  signIn: {
    ...beaconUpdateCopy.signIn,
    heading: "Turn on help for calls",
    start: "Turn on help for calls",
    intro: "OM sets up call help in your Cloudflare account and puts its keys on your Beacon. The keys pass through OM's website, which keeps nothing. In direct calls, Cloudflare sees your internet address and when you call.",
    permission: beaconUpdateCopy.signIn.permission.replace("While it updates", "While it does this").replace("so the update passes", "so this passes"),
    steps: { ...beaconUpdateCopy.signIn.steps, deploying: "Turning on help for calls. This part takes a minute" },
    notAnswering: "Turned on, not confirmed yet. Wait a minute, then press Check again.",
    failed: {
      ...beaconUpdateCopy.signIn.failed,
      cannot_update: "Can't turn this on from here now. Your Beacon works as before.",
      deploy: "Didn't finish. Your Beacon works as before; try again soon.",
    },
  },
};

export const beaconStorageCopy: BeaconUpdateCopy = {
  heading: "Keep files on your Beacon",
  body: "A place for files you keep, up to 7 GB, in your Cloudflare account. Cloudflare may ask for a payment card",
  done: "Your Beacon can keep files",
  signIn: {
    ...beaconUpdateCopy.signIn,
    heading: "Set up file storage",
    start: "Set up file storage",
    intro: "OM makes a storage bucket in your Cloudflare account and connects it to your Beacon. What you keep there is sealed; Cloudflare sees sizes and times. Free up to 10 GB; past that Cloudflare charges you",
    permission: "While it does this, Cloudflare lets OM manage every Worker (small online program) and every storage bucket in your account, not only OM's. OM makes one bucket and connects it to your Beacon, then gives the permission back. Cloudflare talks only to OM's website, so this passes through it; nothing is kept.",
    steps: { ...beaconUpdateCopy.signIn.steps, deploying: "Setting up file storage. This part takes a minute" },
    notAnswering: "Set up, not confirmed yet. Wait a minute, then press Check again.",
    failed: {
      ...beaconUpdateCopy.signIn.failed,
      storage_refused: "Cloudflare gave no storage. Turn on R2 in your Cloudflare dashboard first, then try again. Your Beacon works as before",
      cannot_update: "Can't set this up from here now. Your Beacon works as before.",
      deploy: "Didn't finish. Your Beacon works as before; try again soon.",
    },
  },
};

/** When the free daily allowance starts again (midnight UTC), on this device's clock. */
const freeUseRestart = freeUseClock((Math.floor(Date.now() / 86_400_000) + 1) * 86_400);
/** Settings > Your Beacon while the Beacon gives no answer (ADR-0358 amendment). OM cannot tell why, so the words name the causes a repair does not fix. */
export const beaconRepairCopy: BeaconUpdateCopy = {
  heading: "Your Beacon isn't answering",
  body: `It may recover by itself. If free use ran out, it restarts at ${freeUseRestart} and a repair won't help. If it's been down a while, repair it. Your chats stay.`,
  done: "Your Beacon is working again",
  signIn: {
    ...beaconUpdateCopy.signIn,
    heading: "Repair your Beacon",
    start: "Repair your Beacon",
    intro: "OM checks its newest version is signed, then installs it in your Cloudflare account. Nobody independent has checked it yet.",
    permission: beaconUpdateCopy.signIn.permission.replace("While it updates", "While it repairs").replace("so the update passes", "so the repair passes"),
    steps: { ...beaconUpdateCopy.signIn.steps, deploying: "Repairing your Beacon. This part takes a minute" },
    notAnswering: `Still not answering. Wait a minute, then press Check again. Free use restarts at ${freeUseRestart}.`,
    failed: {
      ...beaconUpdateCopy.signIn.failed,
      declined: "You didn't allow it, so nothing changed",
      refused: "The sign-in turned OM down. That's on us. Nothing changed.",
      blocked: "This browser couldn't finish, so nothing changed",
      cannot_update: "Can't repair this safely, so nothing changed. It may be removed, or already newer.",
      deploy: "Repair didn't finish. Try again soon.",
    },
  },
};

/**
 * iPhone and iPad in a browser (ADR-UIUX-0029): OM is set up only in the Home Screen app. Friendly, never scary; one-line text
 * has no full stop; the reason sits behind the info button (operator, 2026-12-19, -21 and -30).
 */
export const iosHomeScreenCopy: IosHomeScreenCopy = {
  heading: "Put OM on your Home Screen",
  invited: (name) => (name === null ? "You\u2019re invited" : `${name} invited you`),
  line: "Three taps and you\u2019re in",
  steps: ["Tap Share, or \u22ef then Share", "Pick Add to Home Screen", "Open OM and say hi"],
  why: [
    "Your iPhone keeps Safari and the app apart. Set up in the app, so your chats stay with it.",
    "It\u2019s also how OM can let you know when someone writes.",
  ],
  whyLabel: "Why the Home Screen",
  invite: {
    title: "First, grab your invite",
    line: "Paste it once OM is on your Home Screen",
    copy: "Copy my invite",
    copied: "Got it, now add OM",
    failed: "Couldn't copy. Press and hold the link to copy it",
    linkLabel: "Your invite link",
  },
  inApp: {
    heading: "Open me in Safari",
    line: "This app\u2019s browser can\u2019t add OM to your Home Screen",
    steps: ["Tap \u22ef or the compass", "Pick Open in Safari"],
    copy: "Copy the link",
    copied: "Copied, paste it in Safari",
  },
  tooOld: { heading: "Time to update your iPhone", line: "OM needs iOS 16.4 or newer. Update in Settings, General, Software Update" },
};

/** The Home Screen app's first screen on iPhone and iPad: bring over the invitation copied in Safari (ADR-UIUX-0029). */
/** Review and tester links (ADR-0461): what stands where setup would, and the two notices. */
export const testerCopy = {
  making: { heading: "Making two test accounts", body: "Tester A and Tester B, already connected. Switch profile to read and reply as the other" },
  failed: { heading: "That didn\u2019t work", body: "Check your connection, then try again", action: "Try again" },
  gone: { heading: "This test link no longer works", body: "Ask for a new one" },
  notFresh: { heading: "OM is already set up here", body: "A test link works only where OM has not been used yet", action: "Back to chats" },
  ended: { heading: "This test account has ended", body: "Test accounts last a few days. A new one starts empty", action: "New test account" },
  outside: "Test accounts can chat only with other test accounts",
} as const;

export const iosPasteCopy = {
  button: "I have an invite",
  label: "Paste your invite link",
  open: "Open it",
  bad: "That isn\u2019t an OM invite. Copy it again and paste",
} as const;

/** An Android browser tab, before setup (ADR-UIUX-0022). Both ways keep the same chats there, so it is an offer, not a warning. */
export const androidHomeScreenCopy: HomeScreenFirstCopy = {
  heading: "Add OM to your Home Screen",
  steps: ["Tap the \u22ee menu", "Choose Add to Home screen or Install app", "Open OM from your Home Screen"],
  why: [
    "Full screen and one tap away, like any app.",
    "You can do this later; your chats are the same.",
  ],
  whyLabel: "Why the Home Screen",
  continueAnyway: "Not now",
  install: "Install OM",
};

/** iPhone and iPad Home Screen app, first run: someone who set OM up in Safari links this app to it (ADR-0389). */
export const safariSetupCopy = {
  choice: "Already set up in Safari?",
  line: "Link this app to it",
  whyLabel: "How to link it",
  steps: [
    "In Safari, open OM, then Settings, Devices, Add a device",
    "Show the code, then copy the link",
    "Come back here, choose this and paste the link",
    "Go back to Safari, check the codes match and approve",
  ],
  linkBody: "In Safari, open OM, then Settings, Devices, Add a device. Copy the link it shows and paste it here.",
};

/** A sign-in begun in the Android app came back to the browser (ADR-0364). */
export const appReturnCopy = {
  title: "Almost done",
  open: "Back to OM",
};

/** Inside the Android app OM listens to the person's Beacon itself, with no push service (ADR-0364). */
export const appAlertsCopy: AlertsCopy = {
  ...alertsCopy,
  privacy: "A notification only says New message, with no Google or other push service. Your Beacon sees when this device is connected.",
  limit: "Uses some battery. Alerts can be late, and stop after a restart until you open OM. Nothing is lost.",
};
export const appAlertsAsk = "Hear about new messages. Uses some battery";

/** Channels (ADR-0365): public posts from one writer, read by anyone with the link. */
export const channelsCopy = {
  kind: "Channel",
  untitled: "Channel",
  newChannel: "New channel",
  openLink: "Open a channel link",
  section: "Channels",
  sectionLine: "Posts from one person or a team to many readers",
  close: "Close",
  keywords: "channel public posts broadcast announcements",
  create: {
    name: "Name",
    description: "What it is about (optional)",
    submit: "Create channel",
    working: "Creating",
    facts: [
      "Anyone with the link can read the channel. Posts are public",
      "A post you take back, or a channel you delete, may still exist as copies others kept",
      "It uses your delivery service, so contacts may guess it's yours",
      "Only you can post, from this device, until you let others",
    ],
  },
  open: {
    label: "Channel link",
    submit: "Open",
    working: "Opening",
    follow: "Follow",
    following: "Following",
    privacy: "The channel's service sees your network address and the time of each check",
    counted: "The owner sees how many follow, and your name only if you choose to show it",
    posterServices: (n: number) => (n === 1 ? "Someone else posts here. Their delivery service sees the same when you follow" : `${String(n)} others post here. Their delivery services see the same when you follow`),
    alertsOff: "Alerts are off unless you turn them on in the channel's info",
    latest: "Latest posts",
  },
  page: {
    back: "Back to chats",
    log: "Posts",
    share: "Share channel",
    about: "About this channel",
    emptyOwn: "No posts yet. Posts are public: anyone with the link can read them, and copies may remain",
    emptyFollowed: "Nothing posted yet",
    edited: "Edited",
    takenBack: "Taken back by the channel",
    takenBackNote: "Copies may remain",
    edit: "Edit",
    takeBack: "Take back",
    actions: "Post",
    waiting: "Not sent yet. OM sends it when it can",
    deleting: "Not deleted yet. OM finishes when it can reach the delivery service",
    retryAt: (time: string) => `Try again after ${time}`,
  },
  /** Photos in posts (ADR-0452). */
  photo: {
    add: "Add a photo",
    remove: "Remove photo",
    chosen: "Chosen photo",
    warning: "Public. Anyone with the channel link can see this photo, and copies they save stay",
    alt: "Photo",
    loading: "Loading photo",
    missing: "Photo not available",
    not_a_photo: "That file can't be used. Choose a still photo",
    heic_unsupported: "This browser can't open that photo. Save it as JPEG and try again",
  },
  composer: {
    label: "New post",
    placeholder: "Write a post",
    send: "Post",
    save: "Save changes",
    editing: "Editing a post",
    cancel: "Cancel editing",
  },
  takeBack: {
    title: "Take back this post?",
    body: "Shows as taken back; some may keep copies",
    confirm: "Take back post",
  },
  about: {
    unfollow: "Unfollow",
    remove: "Delete channel",
    posterServices: (n: number) => (n === 1 ? "Someone else posts here. Their delivery service sees your network address and the time of each check" : `${String(n)} others post here. Their delivery services see your network address and the time of each check`),
  },
  /** Closed-app alerts and followers (ADR-0365 amendment). */
  alerts: {
    follow: "Alerts for new posts",
    own: "Alerts for posters' posts",
    useSetting: (on: boolean) => (on ? "Use my setting (on)" : "Use my setting (off)"),
    on: "On",
    off: "Off",
    warn: "Your Beacon will check for new posts while OM is closed. If the owner or a poster altered their Beacon, they could learn your Beacon's web address, which may include your name",
    turnOn: "Turn on",
    warnPhone: "Your phone will check for new posts about every half hour while OM is closed. The channel's service sees your network address each time",
    keepOff: "Keep off",
    notificationsOff: "Turn on notifications in Settings to get these",
    none: "These need your own updated Beacon",
    unfinished: "Finish setting up first to get these",
  },
  showName: {
    label: "Show my name to the owner",
    hint: "Off: you are only counted as a follower",
  },
  followers: {
    count: (n: number) => (n === 0 ? "No followers yet" : n === 1 ? "About 1 follower" : `About ${String(n)} followers`),
    named: "Followers who show their name",
    hint: "Everyone else is only counted. Someone who follows on two devices counts twice",
  },
  settings: {
    followAlerts: { heading: "Channels you follow", label: "Alert me about new posts", hint: "Each channel can be set differently in its info" },
    ownAlerts: { heading: "Your channels", label: "Alert me when posters post", hint: "Each channel can be set differently in its info" },
    showName: { heading: "Your name in channels", label: "Show my name to channels I follow", hint: "Off: owners only count you. Each channel can be set differently in its info" },
  },
  /** Several people posting (ADR-0444): the person asking to post. */
  ask: {
    open: "Ask to post",
    title: "Ask to post here",
    facts: [
      "Your posts appear as the channel, without your name unless you add one",
      "They are kept on your delivery service. Readers can see its address and which posts came from it",
      "To post from another device too, follow the channel there and ask again",
    ],
    publicName: "Name readers see (optional)",
    submit: "Make my request link",
    working: "Making the link",
    send: "Send this link to the channel's owner in a chat",
    showLink: "Show my request link",
    waiting: "Waiting for the owner to let you post",
    listed: "You can post in this channel",
    removed: "The owner removed you from posting",
    full: "Ask to post again to keep posting",
    unfollowKeeps: "What you posted stays in the channel. Take it back first if you don't want that",
    stop: "Stop sharing my posts",
    stopTitle: "Stop sharing your posts?",
    stopBody: "Your delivery service deletes them, so new readers won't see them. Some may keep copies. You can't post here again from this delivery service",
    stopConfirm: "Stop sharing",
    qr: "Request QR code",
  },
  /** The owner's side of it. */
  posters: {
    title: "Who else can post",
    how: "To add someone, they follow this channel, choose Ask to post and send you their link",
    unnamed: "Unnamed",
    remove: "Remove",
    removeOf: (name: string) => `Remove ${name}`,
    removeTitle: (name: string) => `Remove ${name}?`,
    removeBody: "Their posts you have received stay. Any you haven't received won't show",
    removeConfirm: "Stop them posting",
    working: "Working",
    addTitle: (channel: string) => `Let someone post in ${channel}?`,
    addFacts: [
      "Their posts appear as the channel, with their name if they asked for that",
      "Readers can see the address of their delivery service",
      "You can remove them, and take back any post",
    ],
    name: "Name, only you see it (optional)",
    showName: (name: string) => `Show "${name}" to readers beside their posts`,
    again: (name: string) => `This adds another device for ${name}`,
    devices: (count: number) => `${String(count)} devices`,
    add: "Let them post",
    adding: "Adding",
    by: (name: string) => `Posted by ${name}`,
  },
  discussion: {
    title: "Discussion group",
    untitled: "Group",
    open: (name: string) => `Discussion: ${name}`,
    linked: (name: string) => `Linked to ${name}`,
    elsewhere: "The linked group is not on this device",
    notMember: "This channel has a discussion group you're not in. Ask the channel's owner for an invite",
    add: "Add a discussion group",
    change: "Change group",
    remove: "Remove discussion group",
    none: "Make a group first, then link it here",
    facts: [
      "Readers can't see the group's name or members",
      "People in the group may guess the channel is yours",
      "To let readers in, send them the group's invite link",
    ],
    fixed: "This channel can't change its discussion group any more",
  },
  remove: {
    title: "Delete this channel?",
    body: "Removed for new readers; some may keep copies. This cannot be undone",
    confirm: "Delete channel",
    working: "Deleting",
  },
  share: {
    title: "Share channel",
    note: "Anyone with this link can read the channel",
    qr: "Channel QR code",
    copy: "Copy link",
    copied: "Link copied",
    send: "Share link",
    unknown: "The link is not known yet. It shows once OM has reached your delivery service",
  },
  problems: {
    beacon_old: "The delivery service needs an update before it can hold channels",
    held: "The delivery service is holding back for now",
    offline: "No connection to the channel right now",
    not_found: "No channel at this link",
    deleted: "This channel was deleted",
    link_mismatch: "This channel does not match its link, so it is not shown",
    not_allowed: "This device cannot post to that delivery service",
    no_beacon: "Set up a delivery service first",
    limit: "You have as many channels as can be kept",
    full: "This channel is full",
    too_long: "That is too long",
    invalid: "That is not a channel link",
    failed: "That did not work. Try again",
    not_listed: "You can't post in this channel yet",
    not_yours: "This link asks to post in a channel you don't run",
    posters_full: "This channel has as many posters as it can. Remove one first",
    stopped: "You stopped sharing your posts here, so you can't post in this channel from this delivery service again",
    cannot_add: "This link can't be used. Ask them for a new one",
  },
  /** For the Create sheet, where `invalid` is about what was typed. */
  invalidName: "Give the channel a name",
};
export type ChannelsCopy = typeof channelsCopy;
