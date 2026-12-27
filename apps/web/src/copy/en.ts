// The only place user-visible English lives. Components take these as props; keys are machine reason codes, so a
// missing code is a compile error. Wording rules: plain language, no provider names, honest about limits.
import type { SettingKey, SettingsPageId } from "../core/settingsRegistry.ts";
import type { AddressErrorCode, ClientOriginChoiceCode, HomeObserverCode, LimitCode, RejectReason, SecurityNoticeCode, UserActionCode, VaultErrorReason, VaultStage, WrappingMethod, WrappingReason } from "@om/platform-api";
import { createElement, Fragment } from "react";
import type { BeaconExplainerCopy, PhotoPickerCopy, BeaconUpdateCopy, BridgeCopy, CommunitiesCopy, HomeScreenFirstCopy, ConversationCopy, DevicesCopy, ExpressiveCopy, FreeUseCopy, GroupCallCopy, GroupsCopy, HomeCopy, JoinCopy, OmnibarCopy, OnboardingCopy, OutcomeCopy, PluginsCopy, PortabilityCopy, ProfileSwitcherLabels, ProtectionCopy, AlertsCopy, RecoveryCopy, LostDevicesCopy, ApproveRecoveryCopy, DiscoveryCopy, ServicesCopy, ShellLabels, UnlockCopy } from "@om/ui";
import { liveEn, statusEn } from "./enLive";

/** Names of the offered disappearing timers (ADR-0318), by seconds. */
const DISAPPEAR_NAMES: Readonly<Record<number, string>> = { 300: "5 minutes", 3600: "1 hour", 28800: "8 hours", 86400: "1 day", 604800: "1 week", 2419200: "4 weeks" };

const REJECT: Readonly<Record<RejectReason, string>> = {
  invalid: "That was not valid.",
  unsupported: "This version of OM cannot do that yet.",
  unauthorized: "You are not allowed to do that here.",
  revoked: "That access was withdrawn.",
  expired: "That has expired.",
  stale_state: "Things changed while you were doing this. Please try again.",
  conflict: "That conflicts with something that already happened.",
  policy_denied: "The rules for this space do not allow that.",
  quota: "A usage limit was reached.",
  rate_limited: "Too many tries in a short time. Wait a moment and try again.",
  integrity_failure: "A safety check failed, so this was stopped.",
  unavailable: "OM could not reach what it needs right now.",
  not_found: "OM could not find that anymore.",
  too_large: "This file is too big to send right now.",
  peer_recovering: "This person is recovering their account. You can message them once it finishes.",
  beacon_too_old: "Update your Beacon first: open Settings, then Your Beacon.",
  not_beacon_owner: "Only the device you set your Beacon up on can do this.",
};
const withPrefix = (prefix: string): Readonly<Record<RejectReason, string>> =>
  Object.fromEntries(Object.entries(REJECT).map(([k, v]) => [k, `${prefix} ${v}`])) as Record<RejectReason, string>;

const NEEDS_ACTION: Readonly<Record<UserActionCode, string>> = {
  authorize_with_device: "Approve this on another device you already use, then try again.",
  confirm_security_change: "Review the security change first, then confirm to continue.",
  reauthenticate: "Unlock OM again to continue.",
  update_client: "This version of OM is too old for that. Update OM and try again.",
};

export const NOTICE_LABELS: Readonly<Record<SecurityNoticeCode, string>> = {
  safety_number_changed: "This contact's safety number changed. Check it with them in person or another trusted way before you rely on this chat.",
  device_added: "A new device was added to this contact's account.",
  unverified_contact: "You have not verified this contact yet.",
  session_reset: "A message from this contact couldn't be decrypted, so OM asked for it again.",
  message_not_recovered: "A message from this contact couldn't be decrypted or sent again. You can ask them to send it once more.",
  integrity_failure: "A safety check failed for this chat. Treat recent messages with caution.",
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
    empty: "No conversations yet.",
    noActivity: "No messages yet",
    joinedByInvite: "Joined with your invite",
    unread: (n) => `${String(n)} unread`,
    you: "You:",
    draft: "Draft:",
    securityNotice: "Security notice",
    muted: "Muted", pinned: "Pinned", markedUnread: "Marked as unread", mentioned: "You were mentioned", actions: { close: "Close", pin: "Pin", unpin: "Unpin", markUnread: "Mark as unread", markRead: "Mark as read", folders: "Folders" },
    showArchived: (count) => `Archived (${String(count)})`,
    archivedLabel: "Archived chats",
    hideArchived: "Back to chats",
  },
  view: {
    label: "Messages",
    empty: "No messages yet. Say hello.",
    loadFailed: "These messages could not be loaded.",
    incoming: "They said:",
    outgoing: "You said:",
    retry: "Try sending again",
    back: "Back to chats",
    formatTime: (ms) => sentAt(ms),
    jump: { newest: "Go to newest message", fresh: "New messages" },
    day: (ms) => dayOf(ms),
    unread: "Unread messages",
    notHere: "A photo, file or voice message that is not on this device",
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
    editFailed: "The edit could not be sent.",
    delete: "Delete",
    deleteTitle: "Delete this message?",
    deleteForMe: "Delete for me",
    deleteForMeBody: "It goes from this device only. Others keep their copy.",
    clear: "Clear chat",
    clearTitle: "Clear this chat?",
    clearBody: "Every message here goes from this device only. Others keep their copy, and anything still sending stays.",
    clearDone: "Chat cleared",
    clearFailed: "The chat could not be cleared.",
    deleteBody: "Delete for me removes it from this device only. Delete for everyone removes it for everyone in this chat, though someone who already read it may still have a copy.",
    deleteConfirm: "Delete for everyone",
    deleteFailed: "The message could not be deleted.",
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
    failed: "The messages could not be deleted.",
  },
  forward: {
    action: "Forward",
    title: "Forward to",
    to: (n) => `Forward to ${n}`,
    none: "There is no other chat to forward to yet.",
    cancel: "Cancel",
    preparing: "Getting the files ready…",
    done: (n) => `Forwarded to ${n}`,
    failed: "The message could not be forwarded.",
  },
  folders: { label: "Folders", all: "All", edit: "Edit folders", title: "Folders", chatTitle: (chat) => `Folders for ${chat}`, newName: "New folder name", create: "Create", rename: "Rename", nameOf: (f) => `Name of ${f}`, remove: (f) => `Delete ${f}`, removeAsk: (f) => `Delete ${f}? Its chats are not deleted.`, removeConfirm: "Delete folder", keep: "Keep", close: "Close", empty: "No chats in this folder", line: "On this device only", more: ["A chat can be in several folders.", "Deleting a folder never deletes a chat.", "Nobody is told, and other devices keep their own."], moreLabel: "About folders" },
  info: { action: "Info", title: "Message info", close: "Close", sent: "Sent", delivered: "Delivery receipt received", read: "Read receipt received", notKept: "Time not recorded", note: "A receipt time is when this device got the receipt, which can be later than it happened." },
  notes: {
    title: "Notes to self", back: "Back to chats", onlyHere: "Kept on this device only. Not sent, synced or backed up.", input: "Write a note", add: "Add",
    copy: (start) => `Copy note: ${start}`, copied: "Copied", copyFailed: "The note could not be copied.",
    remove: (start) => `Delete note: ${start}`, deleteConfirm: "Delete", keep: "Keep", full: "Notes are full. Delete one to add more.",
  },
  star: { star: "Star", unstar: "Unstar", marked: "Starred", title: "Starred messages", back: "Back to chats", empty: "No starred messages" },
  messageActions: { title: "Message options", close: "Close", copyText: "Copy text", copied: "Copied", copyFailed: "The message could not be copied." },
  react: {
    action: "React",
    picker: "Choose a reaction",
    list: "Reactions",
    set: (key) => `React with ${key}`,
    chip: (key, count, mine) => (mine ? `${key} ${String(count)}, including you. Remove your reaction` : `${key} ${String(count)}. Add yours`),
    failed: "The reaction could not be sent.",
  },
  joinedByInvite: (name) => `${name} joined with your invite. They chose that name`,
  closed: (name) => `${name} closed this profile. You can still read this chat, but new messages can’t reach them.`,
  contact: {
    report: "Report this person",
    reportHint: "Opens a private form on GitHub. Nothing from your chat is sent; you choose what to include. This does not block them.",
    open: (name) => `About ${name}`,
    title: (name) => `About ${name}`,
    close: "Close",
    theirName: "Their name",
    nicknameLabel: "Your name for them",
    allowCalls: "Allow calls",
    allowCallsFailed: "Couldn’t change this setting.",
    nearby: {
      label: "Find each other on the same Wi-Fi",
      hint: "When you are both on the same Wi-Fi, your devices can find each other and send messages and files straight across, even without internet. They can tell when you are nearby. It stays off unless you turn it on, and only for this person.",
      on: "On for this person.",
      off: "Off.",
      notNow: "Not available right now. It needs this chat to be active and your protection to be set to Recommended.",
      platformUnavailable: "This device can’t do this.",
      partial: "This device may not find them every time.",
      failed: "Couldn’t change this setting.",
      connect: {
        open: "Connect now",
        intro: "Do this together, side by side. One of you shows a code and the other scans it. Then you swap.",
        showFirst: "Show my code",
        scanFirst: "Scan their code",
        showHint: "Ask them to tap “Scan their code” and point their camera at this.",
        showBack: "Now let them scan this code from your screen.",
        codeLabel: "Your code",
        copyCode: "Copy my code",
        copied: "Copied.",
        noCamera: "No camera? Copy your code and send it to them another way, then paste theirs below. The code only works for the two of you.",
        readTheirs: "Then read the code on their screen.",
        part: (n, total) => `Code ${String(n)} of ${String(total)}. Let them scan each one.`,
        nextPart: "Show the next code",
        gotPart: (have, total) => `Got ${String(have)} of ${String(total)}. Now scan the next code on their screen.`,
        scan: "Scan their code",
        pasteLabel: "Or paste their code",
        pasteUse: "Use this code",
        notACode: "That isn’t a code from OM. Check that you copied all of it.",
        waiting: "Connecting…",
        connected: "Connected. While you are both on this Wi-Fi, your messages go straight across.",
        wrongCode: "That code isn’t from them, or it’s old. Start again with the code on their screen now.",
        connection: "Couldn’t connect. Check that you are both on the same Wi-Fi, then try again.",
        notAllowed: "Turn on “Find each other on the same Wi-Fi” first.",
        tryAgain: "Try again",
        cancel: "Cancel",
        close: "Done",
      },
    },
    mute: {
      heading: "Mute this chat",
      hint: "On this device only. Messages still arrive",
      hours: "For 8 hours",
      week: "For a week",
      always: "Until I turn it back on",
      mutedUntil: (until) => `Muted until ${new Date(until).toLocaleString("en", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.`,
      mutedAlways: "Muted until you turn it back on.",
      unmute: "Unmute",
    },
    disappearing: {
      heading: "Disappearing messages",
      hint: "Deleted from both of your devices and never backed up. They see your choice with your next message. A copy or photo can still be made",
      label: "Delete new messages after",
      off: "Off",
      after: (s: number) => DISAPPEAR_NAMES[s] ?? `${String(Math.round(s / 60))} minutes`,
      on: (s: number) => `Messages disappear after ${DISAPPEAR_NAMES[s] ?? `${String(Math.round(s / 60))} minutes`}.`,
      changed: (s: number) => (s === 0 ? "From here, messages no longer disappear." : `From here, messages disappear after ${DISAPPEAR_NAMES[s] ?? `${String(Math.round(s / 60))} minutes`}.`),
      failed: "Couldn’t change the timer.",
    },
    block: {
      heading: "Block",
      hint: "They aren’t told. While they’re blocked, their messages are dropped and you can’t send to them.",
      block: "Block",
      prompt: "Block this person? Messages they send while blocked are dropped and don’t come back, even if you unblock later.",
      confirm: "Block",
      cancel: "Keep talking",
      blockedNow: "You blocked this person. Their messages aren’t shown and you can’t send to them.",
      unblock: "Unblock",
      unblockHint: "Their new messages show again and you can send. Messages from while they were blocked don’t come back.",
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
      hint: "A new message brings it back unless muted. Nothing is deleted",
      archive: "Archive",
      unarchive: "Move back to chats",
      archivedNow: "This chat is archived on this device.",
    },
    typing: {
      heading: "Typing",
      scope: "These apply to all your chats on this device. Typing shows only while you and the other person are already connected directly, so most of the time nothing is shown.",
      sendLabel: "Let people see when I’m typing",
      sendHint: "The other person can see when you are writing to them, even if you never send it.",
      showLabel: "Show when someone is typing",
      showHint: "A short line under the chat while they write. Nothing is kept.",
      maximumWarning: "You use Maximum Privacy. Turning this on lets the other person see when you are active in the chat.",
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
    invalid: "That nickname could not be used. Use 64 letters or fewer, with no hidden direction characters.",
    failed: "This could not be saved, so nothing changed. Try again.",
    verification: {
      open: "Verify account",
      hint: "In person or through another way you already trust, ask them to open Verify account on their device. Enter the ID they see under Your account ID.",
      theirAccount: "Their account ID",
      ownAccount: "Your account ID",
      input: "Account ID they give you",
      check: "Check account ID",
      invalid: "Enter the full account ID.",
      match: "The account IDs match.",
      mismatch: "The account IDs differ. Check again with them before relying on this chat.",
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
    unchecked: "This is the name they chose. Check with the sender that it is who you think.",
    sameName: "A contact of yours already has a name like this.",
    connect: "Connect",
    requested: "Request sent",
    contact: "Already in your contacts",
    own: "This is your card",
    expired: "This card has expired. Ask for it again.",
    failed: "Could not connect. They may have turned sharing off.",
    share: "Share contact",
    shareTo: "Share with",
    to: (n) => `Share with ${n}`,
    none: "There is no other chat to share with yet.",
    sent: (n) => `Shared with ${n}`,
    shareFailed: "The contact could not be shared.",
    setting: { heading: "Contact sharing", label: "Let contacts share my contact", hint: "A contact can pass your card on, so someone can send you a request", moreLabel: "About contact sharing", more: ["Only your name is on the card. Turning this off stops every card already shared."], failed: "Could not change this." },
  },
  readReceipts: {
    heading: "Read receipts",
    label: "Send and see read receipts",
    hint: "Both ways, or not at all",
    moreLabel: "About read receipts",
    more: ["People in your one-to-one chats see when you have read a message, and you see when they have, if they turned this on too.", "It starts with new messages. Groups have no read receipts. This applies to this device."],
    unavailable: "At your protection level, OM sends no receipts. Choose Recommended to use them.",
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
      more: ["People in your one-to-one chats see when OM is open on your device and when it last was, if they turned this on too, and you see the same about them.", "Your Beacon, which already sees when you connect, keeps that last time. Theirs comes from their Beacon, which can tell when you look.", "A Beacon that needs an update shows nothing. Groups have none. This applies to this device."],
      unavailable: "At your protection level, OM does not share this. Choose Recommended to use it.",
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
    sendFailed: "The message could not be sent. Your text is still here.",
    rejected: withPrefix("Not sent."),
    peerRecovering: (name) => `Not sent. ${name} is recovering their account; you can message them once it finishes.`,
    needsAction: NEEDS_ACTION,
  },
  relationship: {
    awaiting_acceptance: "Waiting for them to accept. They need to open OM to see your request; you can message them as soon as they do.",
    accepted_unbound: "Setting up. This person is not verified yet, and you can't send messages until it is done.",
    establishing: "Almost ready. Finishing the secure connection.",
    restored: "Restored from a backup file. You can read these messages but not reply here, and OM cannot check that they are genuine. To talk again, ask for a new invite.",
  },
  pressure: {
    notice: "You are receiving a lot of requests from strangers. People you invited can still reach you.",
  },
  request: {
    heading: "Message request",
    unknownSender: "Not in your contacts",
    cardHint: "A contact shared your card with them. They typed the name themselves, so accept only if you know them.",
    hint: "They opened your invite. They typed the name themselves, so accept only if you know them.",
    unverified: "Unverified",
    accept: "Accept",
    ignore: "Ignore for now",
    block: "Block",
    added: "Added",
    undo: "Undo",
    addressHint: "They used your public address. They typed the name themselves, so accept only if you know them.",
    blockCancel: "Cancel",
    report: "Report",
    reportPrompt: "Report this sender? OM blocks them first, then you can tell us what happened in a private form on GitHub. Nothing from your chat is sent; you choose what to include.",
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
    fullQualityNote: "Sends the file as it is, including hidden details such as where the photo was taken.",
    heicAsFile: "This browser can\u2019t convert HEIC photos, so it will go as the original file, with its hidden details such as location.",
    tooBig: (max) => (max === null ? "This file is too big to send right now." : `This file is too big to send right now. Files up to ${fileSize(max)} can be sent.`),
    refusal: (r) => {
      switch (r.error) {
        case "too_large": return r.max > 0 ? `This file is too big to send right now. Files up to ${fileSize(r.max)} can be sent.` : "This file is too big to send right now.";
        case "storage_full": return "There is no room for files right now. Try again later.";
        case "no_blob_store": return "Files cannot be sent from here yet.";
        case "empty": return "That file is empty.";
        case "invalid": return "That file cannot be sent.";
        case "unsupported": return "This version of OM cannot send files here yet.";
        case "not_found": return "This file is no longer available. Ask them to send it again.";
        case "integrity_failure": return "This file arrived damaged, so OM did not open it. Ask them to send it again.";
        case "unavailable": return "OM could not get the file right now. Check your connection and try again.";
        case "asked_own_device": return "OM asked your other device for this file. Open OM there, then try again here.";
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
      tooBigNotSent: (limit) => (limit === null || limit <= 0 ? "This file is too big to send, so it was not sent." : `This file is too big to send, so it was not sent. The limit is ${fileSize(limit)}.`),
      offer: "You can send it straight to them while they are online. Nothing is kept for later.",
      send: "Send it straight to them",
      unavailable: "Sending a file straight to them is not available on this device yet.",
      alone: "A file sent straight to them goes in a message of its own. Remove the other files first.",
      waiting: "Waiting for them to be online",
      waitingNoWay: "Not sent. Sending straight to them is not available on this device yet.",
      sending: "Sending to them now",
      peerSaysReceived: "They say they have it. Waiting for their device to confirm.",
      delivered: "Their device checked the file and has it. Only their device holds it; nothing is kept for later.",
      notConfirmed: "They said they received it, but OM could not check it. Send it again if they need it.",
      sendAgain: "Send again",
      notOffered: "No longer offered",
      withdraw: "Take it back",
      withdrawing: "Taking it back",
      availableWhileOnline: "Available while they are online",
      cannotGet: "They offered this file straight from their device. This device cannot receive it yet.",
    },
    viewOnce: { toggle: "View once", hint: "They can open it once. A screenshot or another camera can still keep it", groupHint: "Each member can open it once. A screenshot or another camera can still keep it", photo: "View once photo", video: "View once video", voice: "View once voice note", open: "Open once", opened: "Opened", closing: "You cannot open it again after you close this", noWords: "A view once message goes without words or a reply", failed: "It could not be opened. Try again" },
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
      denied: "OM needs your microphone to record. Allow it in your browser settings, then try again.",
      failed: "Recording did not start. Try again.",
      nothing: "Nothing was recorded.",
      duration: clock,
    },
    videoNote: { recording: "Recording video", note: "Video message", review: "Watch before you send", play: "Play video message", loading: "Opening video message", denied: "OM needs your camera and microphone to record. Allow them in your browser settings, then try again.", failed: "Recording did not start. Try again." },
    linkPreview: { card: (host: string) => `Link preview from ${host}`, offer: "Add link preview", titleLabel: "Preview title", remove: "Remove preview", setting: { heading: "Link previews", label: "Offer a preview for links I send", hint: "OM never opens the link to make one. A preview uses only the page title your browser copied with the link, or one you type, and travels sealed in your message. Chats with disappearing messages send none." } },
    location: {
      heading: "Share your location?",
      asking: "Finding where you are",
      confirm: "This sends where you are right now, once. It does not follow you or update.",
      send: "Send location",
      cancel: "Cancel",
      denied: "OM cannot see your location. Allow it in your browser settings, then try again.",
      unavailable: "OM could not find your location. Try again.",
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
    mentionsYou: "(mentions you)",
  },
  status: statusEn,
  schedule: {
    action: "Schedule for later", title: "Schedule this message", when: "Send at", confirm: "Schedule", cancel: "Cancel",
    deviceNote: "OM sends this from this device. It goes out at that time only while OM is open on this device. If OM is closed then, it goes out the next time you open OM, and you are told it went out late. Other people just see a normal message.",
    pastTime: "Choose a time at least a minute from now.", tooMany: "You have too many scheduled messages. Cancel one first.", listLabel: "Scheduled messages",
    item: (when) => `scheduled for ${when}`, cancelItem: (excerpt) => `Cancel scheduled message: ${excerpt}`, editItem: (excerpt) => `Edit scheduled message: ${excerpt}`,
    late: (excerpt) => `Sent late: ${excerpt}. This device was not open at the time.`, dropped: (excerpt) => `Not sent: ${excerpt}. The chat can no longer receive it.`, dismiss: "Dismiss",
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
  "webauthn-prf": "Your chats are protected by a passkey: your fingerprint, face or screen code, or your password manager.",
  "device-key": "Your chats are protected by a private key kept in this browser. Nothing asks for a fingerprint or code to open them here.",
};
const WRAPPING_REASON: Readonly<Record<WrappingReason, string>> = {
  prf_verified: "Your passkey works for locking data.",
  device_key_requested: "A browser-held key was chosen.",
  webauthn_absent: "This browser has no passkey support, so a browser-held key is used.",
  prf_not_enabled: "Your passkey provider does not support locking data, so a browser-held key is used.",
  prf_no_output: "Your passkey did not return what is needed to lock data, so a browser-held key is used.",
  webauthn_create_failed: "Creating a passkey did not work, so a browser-held key is used.",
  webauthn_get_failed: "Checking your passkey did not work, so a browser-held key is used.",
};
const LIMITS: Readonly<Record<LimitCode, string>> = {
  secure_surface_unavailable: "This browser cannot stop screenshots or screen recording of OM.",
  backup_exclusion_unavailable: "This browser cannot keep OM data out of device backups.",
  clipboard_sensitive_unsupported: "Anything you copy can be read by other apps on this device.",
  clipboard_unavailable: "Copying is not available here.",
  notification_removal_unavailable: "OM cannot remove notifications after they appear.",
  notification_removal_partial: "OM can only sometimes remove notifications after they appear.",
  input_privacy_partial: "This browser may still learn from what you type, for example for suggestions.",
  input_privacy_unavailable: "This browser cannot keep your typing private from its own suggestions.",
  background_push_none: "OM cannot alert you while it is closed.",
  local_discovery_not_automatic: "Nearby devices are not found automatically.",
  local_discovery_unavailable: "Finding nearby devices is not available here.",
  call_system_integration_unavailable: "Calls will not show in your phone's call screen.",
};
const STAGE: Readonly<Record<VaultStage, string>> = {
  enroll_create: "One more confirmation is needed to create your passkey.",
  enroll_verify: "One more confirmation is needed to check your passkey.",
  unlock: "One more confirmation is needed to unlock your data.",
  rotate_unwrap: "One more confirmation is needed to change how your data is locked.",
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
  ceremony_failed: "The passkey prompt was cancelled or did not finish.",
  prf_unavailable: "Your passkey could not protect your chats.",
  unwrap_failed: "Your chats could not be opened.",
  unsupported_factor: "That way of opening your chats is not supported here.",
  passphrase_required: "Enter your password to open your chats.",
  wrong_passphrase: "That password is not right. Try again.",
  unsupported_platform: "This browser cannot protect your chats safely enough for OM. Try another browser or the OM app.",
  malformed: "Your protected chats could not be read.",
  unsupported_version: "Your chats were saved by a newer version of OM. Update OM to open them.",
  wrong_purpose: "The locked data was used in the wrong place.",
  integrity_failure: "A safety check on your chats failed, so OM did not open them.",
  crypto_failed: "This browser could not finish protecting your chats.",
  storage_failed: "This browser could not save your chats.",
  delete_unverified: "OM could not confirm the data was removed.",
};
/** What a probe of a typed address can say, shared by Settings > Message delivery and the first-run setup page. */
const HOME_INVALID: HomeCopy["invalid"] = {
  malformed: "That does not look like a web address. Start it with https://.",
  not_https: "The address must start with https://, so that what you send to it is protected on the way.",
  credentials: "The address cannot contain a username or password.",
  query_or_fragment: "The address cannot contain a question mark, a # or anything after them.",
};

const HOME_RESULT: HomeCopy["result"] = {
  ok: (id) => `This address answered and calls itself \u201c${id}\u201d.`,
  health: {
    healthy: "It reports that it is working normally.",
    degraded: "It reports reduced service: messages may be late. You can still use it.",
    unhealthy: "It reports that it is not working, so it cannot be chosen now. Try again later.",
    unknown: "It does not say how it is doing, so OM cannot tell whether it is working.",
  },
  unreachable: "OM could not reach this address. Check it, your connection, and try again. If the address is right, the Beacon may be offline or may not accept connections from this app.",
  failing: (status) => `This address answered with a server error (${String(status)}). The Beacon may be having trouble; try again later.`,
  notAHome: "This address answered, but it is not an OM Beacon.",
  wrongVersion: (offered) => `This Beacon only speaks a version OM does not understand${offered === "" ? "" : ` (it offers: ${offered})`}. Update OM, or choose a different Beacon.`,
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
  notAPicture: "OM can\u2019t open that file as a picture. Choose a photo such as a JPG, PNG or WebP.",
  heicUnsupported: "This is a HEIC photo, and this browser can\u2019t open those. Choose a JPG or PNG, or take a screenshot of the photo and use that.",
  tooLarge: "That picture is too big. Choose one under 60 MB.",
} as const;

const onboardingBase: OnboardingCopy = {
  frame: { brand: "OM", beta: "Beta", step: (n, total) => `Step ${String(n)} of ${String(total)}` },
  welcome: {
    heading: "Welcome to OM",
    body: "Private chats. Set up in seconds.",
    start: "Get started",
  },
  protect: {
    heading: "What should we call you?",
    action: "Protect my chats",
    working: "Setting up",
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
    reducedAtRest: "Your passkey is shared between your devices by the company or app that keeps it. Anyone who can sign in to that account could open your chats. Protection here is weaker.",
    deviceKeyLimit: "The protection stays in this browser and nothing asks for a fingerprint or code. Anyone who can copy this browser's data could open your chats.",
    nativeRecommended: "For the strongest protection, use the OM app for your phone or computer when it is available.",
    limitsHeading: "What this browser cannot do",
    limits: LIMITS,
    needsGesture: STAGE,
    continueCeremony: "Continue",
    waiting: {
      body: "Confirm on this device.",
      slow: "No prompt? You can skip it.",
      skip: "Skip the prompt",
    },
    errors: VAULT_ERROR,
    retry: "Try again",
    existing: {
      already_exists: "This browser already has OM chats. Use your safety code to open them instead of starting again.",
      corrupt: "The OM chats in this browser are damaged. Use your safety code to try to get them back.",
    },
    openRecovery: "Use my safety code",
    profileFailed: "Your OM account could not be set up.",
    retryProfile: "Try again",
    passphrase: {
      toggle: "Also add a password of my own",
      hint: "A password adds a second lock. You type it each time you open OM.",
      warning: "If you forget this password, nobody can reset it and the chats on this device cannot be opened. You can still get your account back with your safety code.",
      label: "Password",
      confirmLabel: "Type it again",
      tooShort: (min) => `Use at least ${String(min)} characters. A few unrelated words work well.`,
      mismatch: "The two passwords do not match.",
      slowNote: "Opening OM will take a few extra seconds, longer on an older phone. The short wait is what keeps your chats safe if someone copies this browser's data.",
    },
  },
  recovery: {
    heading: "Your safety code",
    body: "If you lose this device, this code gets your account back. Write it down on paper and keep it somewhere safe, like important papers at home. OM shows it only once, and nobody at OM can recover it for you.",
    shownAnnouncement: "Your safety code is now on screen.",
    keyLabel: "Safety code",
    group: (n, total) => `Group ${String(n)} of ${String(total)}`,
    loading: "Preparing your code",
    unavailable: "The code is no longer available. Go back and start again.",
    copy: "Copy code",
    copied: "Copied. Clear it from your clipboard after you save it.",
    copyUnavailable: "Copying is not available in this browser. Write the code down by hand.",
    copiedOpen: "Copied. Other apps on this device may be able to read what you copy, so paste the code somewhere safe now, then clear your clipboard.",
    copyFailed: "Copying failed. Write the code down by hand.",
    toVerify: "I wrote it down",
    verifyHeading: "Check what you wrote",
    verifyBody: "Type the groups asked for below from your written copy.",
    verifyField: (n) => `Group ${String(n)}`,
    showAgain: "Show the code again",
    saved: "Confirm",
    confirming: "Checking",
    confirmFailed: "That did not match. Check your written copy and try again.",
  },
  invite: {
    heading: "Invite someone to chat",
    share: "Share invite link",
    shareTitle: "Chat with me on OM",
    shareText: "Open this link to start a private chat with me.",
    shareFailed: "Sharing did not work. You can copy the link instead.",
    copyLink: "Copy link",
    copied: "Link copied",
    copyFailed: "Copying did not work. Select the link and copy it by hand.",
    sharedByCopy: "Link copied",
    linkLabel: "Your invite link",
    autoAdd: "Add whoever opens it first",
    autoAddHint: "No need to accept them yourself. Works for one person, for one day. Turn it off if others might see the link",
    expires: (ms) => `Expires ${timeFormat.format(ms)}`,
    showQr: "Show my QR",
    qrLabel: "QR code for your invite",
    scan: "Scan QR code",
    scanDenied: "Camera access was not allowed. You can paste a link instead.",
    scanNothing: "No code was found. Try again or paste a link.",
    acceptHeading: "Accept an invitation",
    acceptLabel: "Invitation link",
    haveInvite: "Have an invite?",
    accept: "Accept invitation",
    parseError: {
      empty: "Paste a link first.",
      too_long: "That link is too long to be an OM invitation.",
      malformed: "That does not look like an OM invitation.",
    },
    rejected: withPrefix("Invitation not accepted."),
    failed: "Something went wrong. Try again.",
    queued: "Saved on this device. It goes out as soon as OM is connected to a provider; nothing has been sent yet.",
    skip: "Skip for now",
  },
  incoming: {
    heading: "Accept this invite?",
    body: "Accept only if you know who sent it.",
    accept: "Accept invite",
    decline: "Not now",
    accepting: "Sending your answer",
    parseError: "This invite link does not work. Ask the person to send a new one.",
    rejected: {
      invalid: "This invite link does not work. Check that it is not your own invite, or ask the person to send a new one.",
      unsupported: "This version of OM cannot use that invite.",
      unauthorized: "This invite is not for you. Ask the person to send a new one.",
      revoked: "The person cancelled this invite. Ask them to send a new one.",
      expired: "This invite has expired. Ask the person to send a new one.",
      stale_state: "Something changed while you waited. Try again.",
      conflict: "You already accepted this invite. Your chat appears when the person approves it.",
      policy_denied: "This invite cannot be used here. Ask the person to send a new one.",
      quota: "The service is very busy right now. Try again in a little while.",
      rate_limited: "Too many tries. Wait a minute and try again.",
      integrity_failure: "This invite link is damaged. Ask the person to send it again.",
      unavailable: "OM could not reach the service. Check your connection and try again.",
      not_found: "This invite was not found. It may have been used or cancelled. Ask the person to send a new one.",
      too_large: "This invite is too big to use. Ask the person to send a new one.",
      peer_recovering: "This person is recovering their account. Try again once it finishes.",
      beacon_too_old: "Update your Beacon first: open Settings, then Your Beacon.",
      not_beacon_owner: "Only the device you set your Beacon up on can do this.",
    },
    failed: "Something went wrong. Try again.",
    queued: "Still sending. Keep this page open.",
  },
  home: {
    toggle: "What is a Beacon?",
    heading: "About your Beacon",
    loading: "Loading",
    loadFailed: "Couldn't load these facts",
    intro: "A Beacon passes your messages along. It keeps each one, locked, until the other person's device picks it up. It can't read them, and your chats and keys stay on your devices.",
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
        not_a_link: "This link does not work here. Show a new code on your other device and try again.",
        unreachable: "Your Beacon did not answer. Check your connection and try again.",
        too_old: "Your Beacon needs an update before another device can use it. On your other device, open Settings, then Your Beacon, and update it. Then try again here.",
        failed: "This device could not save your Beacon. Try again.",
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
      protect: "Protect that Cloudflare account with a passkey if it offers one: whoever gets into it can change your Beacon.",
      open: "Open Cloudflare setup",
      opensNewTab: "(opens in a new tab)",
      openAgain: "If you land on GitHub or setup stops, come back to OM and open Cloudflare setup again. Check what the new tab asks you to do. Your setup value stays the same, even if OM was closed in between.",
      help: {
        heading: "If setup stops",
        repositoryAccess: "If setup stops after you allow only selected repositories, check the access you granted. You can try a separate GitHub account for this setup or choose GitLab if Cloudflare offers it.",
        gitLabUnavailable: "If you use GitLab and do not see it as a choice, go back to Before you start to review your account options.",
        quota: "If Cloudflare says you reached a free plan limit, check the limit in your Cloudflare account. If the page shows a reset time, wait until then and try again.",
        failed: "If deployment fails, read the last error in Cloudflare. Fix the issue shown there and try again. Copy the address after Cloudflare reports success.",
        wrongValue: "If setup rejects the value, copy it again from OM. Replace what you entered in the setup value box in Cloudflare and try again.",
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
        unverified: "These pages belong to other companies, and we have not yet walked through every screen.",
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
        intro: "OM sets up your Beacon in your own free Cloudflare account. You do not need GitHub.",
        permission: "While it sets up, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. OM changes nothing you already have, and hands the permission back when it is done. Cloudflare only lets OM's own website talk to it, so the setup steps pass through OM's website for that minute. It keeps nothing.",
        account: "No Cloudflare account yet? You can make a free one on the sign-in page. Stop if Cloudflare asks for payment details.",
        calls: "OM also turns on help for calls in your account, so larger group calls work and calls get through more networks. Cloudflare includes 1,000 GB a month for free, and OM stops at 900. In a direct call, a Cloudflare server tells your device its internet address, so Cloudflare sees that address and when you call. The keys for this pass through OM's website, which keeps nothing. The permission covers everything Cloudflare calls Realtime in your account; OM changes only what it makes there.",
        callsOff: "Cloudflare did not turn on help for calls. Calls with more than 4 devices, and calls on some networks, may not connect. Everything else works. You can try again in Settings, Your Beacon, More.",
        learnMore: "More about this sign-in",
        start: "Continue to Cloudflare",
        // Shown on the loading screen while it works (operator, 2026-12-20): light wording, one line per real step, no jargon.
        opening: "Taking you to the sign-in page",
        steps: {
          signing_in: "Signing you in",
          release: "Making sure it's the real deal",
          deploying: "Finding your account, then setting up your spot. This part takes a minute",
          checking: "Checking that it works",
          saving: "Locking it in. Almost done",
        },
        chooseHeading: "Your accounts",
        chooseIntro: "You have more than one account. Choose the one to use.",
        use: (name: string) => `Use ${name}`,
        notAnswering: "Your setup is done but does not answer yet. A new one can take a minute or two. Wait a little, then press Check again.",
        address: (baseUrl: string) => `Its address: ${baseUrl}`,
        checkAgain: "Check again",
        failed: {
          declined: "You did not allow it on the sign-in page, so nothing was set up. You can try again, or use Other ways.",
          refused: "The sign-in turned OM down. That is a problem on our side, not yours. Use Other ways for now.",
          expired: "That sign-in did not finish here. Sign in again.",
          sign_in: "The sign-in did not finish. Try again in a minute, or use Other ways.",
          blocked: "You signed in, but OM could not finish from this browser, so nothing was set up or changed. Use Other ways instead.",
          release: "OM could not check that its files are signed, so nothing was set up. Try again later, or use Other ways.",
          no_account: "The sign-in did not show an account to set it up in. Sign in at cloudflare.com once, then try again.",
          no_free_name: "Your account already has many OM Beacons. Remove one you do not use at cloudflare.com, then try again.",
          not_confirmed: "Nothing was changed. Sign in again with the account you want to use.",
          wrong_account: "That sign-in is for a different Cloudflare account. Sign in with the one your Beacon is in.",
          cannot_update: "This can't be updated from here, so nothing was changed.",
          same_account: "Your main Beacon is in this Cloudflare account. A backup here would stop with it, so nothing was made. Sign in with another account.",
          calls_refused: "Cloudflare did not turn on help for calls, so nothing was changed. It may want payment details for this first. OM never adds them for you, and does not need them for anything else.",
          maybe_changed: "The answer was lost, so your Beacon may or may not have changed. Sign in again to finish.",
          deleted_not_made: "Your old Beacon was deleted, but the new one is not finished. Sign in again to finish.",
          deploy: "Setup did not finish. Nothing you already had was changed. Try again in a minute, or use Other ways.",
          save: "Your Beacon is set up, but it could not be saved on this device. Try again.",
          start: "The sign-in page could not be opened. Try again.",
        },
        revokeFailed: "OM could not give the permission back to Cloudflare. To remove it yourself, open your Cloudflare profile and remove OM from the apps that can use your account.",
        ready: "Your Beacon is ready.",
        continue: "Continue",
        again: "Try signing in again",
        back: "Back",
        details: "Details",
        // ADR-0376: the account already has an OM Beacon this device did not make.
        existing: {
          heading: "You already use OM",
          body: "Your Cloudflare account already has an OM Beacon, so nothing new was made. Add this device to the OM you already use, and it will use the same Beacon.",
          addHint: "Have your other device with you. On it, open Settings, Devices, then Add a device.",
          add: "Add this device",
          lost: "I lost my other device",
          startOver: "Start over on this Beacon",
          separate: "Someone else uses this Cloudflare account",
          guestBody: "Your Cloudflare account already has an OM Beacon, so you may already use OM on another device. This device has its own new OM, and it can\u2019t be added to the other one as it is. You can use the one you have, or finish this one and keep the two separate.",
          guestFinish: "Finish this one separately",
          guestUseExisting: "Use my existing OM instead",
          confirm: {
            recover: {
              heading: "Get back into your Beacon",
              body: "This device takes over your Beacon, and your other devices lose control of it. What is stored on it stays. Next, OM helps you get your account back.",
              yes: "Take over this Beacon",
              no: "Back",
            },
            start_over: {
              heading: "Delete this Beacon and start over",
              body: "Everything on it is lost: undelivered messages, guests' mailboxes, channel pages and your recovery record. Your other devices stop working with it. This can't be undone.",
              yes: "Delete and start over",
              no: "Keep it",
            },
          },
          which: "You have more than one Beacon here. Which one do you mean?",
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
        "Cloudflare copies OM's Beacon into your GitHub account, then runs it in your Cloudflare account. You copy one value from OM into Cloudflare along the way, and OM shows you where.",
        "GitLab may work too, but we have not tried it yet.",
      ],
      otherWayMore: "More about setting up with GitHub",
      notReady: "This way of setting up is not ready yet. If you already have a Beacon of your own, type its address below.",
      fixValue: "To fix it in Cloudflare: open Workers & Pages, choose your Beacon, then Settings, then Variables and Secrets. Set OM_ADMISSION to your OM setup value shown above, save it, wait a minute, and check the address again.",
    },
    setup: {
      heading: "Set up your Beacon",
      valueLabel: "Your setup value",
      valueNote: "It is not a secret. It makes sure only you can add things to your Beacon. The matching key stays on this device.",
      preparing: "Making your setup value",
      prepareFailed: "Your setup value could not be made on this device. Go back and try again.",
      copy: "Copy setup value",
      copied: "Setup value copied",
      copyFailed: "Copying failed. Select the value and copy it by hand.",
      addressLabel: "Address of your Beacon",
      addressHint: "OM checks the address before using it.",
      setupValueInAddress: "That looks like your setup value. Paste the address shown when the deployment is done. It ends in workers.dev.",
      check: "Check and continue",
      checking: "Checking the address",
      saveFailed: "This address could not be saved on this device. Nothing was changed. Try again.",
      notLocked: "This Beacon does not ask for your setup value yet, so anyone who learns its address could use it. OM will not use it like this.",
      justDeployed: "If the deployment finished only a few minutes ago, it may not answer yet. Wait a minute and press Check and continue again.",
      wrongPageInAddress: "That is the address of a sign-in or setup page, not of your Beacon. Paste the address that ends in workers.dev, shown when the deployment is done.",
      welcomeBack: "Welcome back. Your setup value is the same as before. If the deployment is done, paste its address below.",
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
  readonly appName: string;
  readonly settingsHeading: string;
  readonly settingsSearch: { readonly label: string; readonly none: (query: string) => string };
  readonly settingsRows: { readonly devices: string; readonly recovery: string; readonly protection: string; readonly backup: string; readonly alerts: string; readonly delivery: string; readonly lock: string; readonly display: string; readonly help: string; readonly addProfile: string; readonly deleteIdentity: string; readonly plugins: string; readonly history: string };
  /** Words a person might type for a row that its title does not contain. */
  readonly settingsKeywords: { readonly devices: string; readonly recovery: string; readonly protection: string; readonly backup: string; readonly alerts: string; readonly delivery: string; readonly lock: string; readonly display: string; readonly help: string; readonly addProfile: string; readonly deleteIdentity: string; readonly plugins: string; readonly history: string; readonly diagnostics: string; readonly rawEditor: string; readonly about: string; readonly madeOf: string; readonly support: string; readonly beaconSees: string; readonly storageUsed: string };
  /** The Settings pages of ADR-UIUX-0019: title (no full stop), one-line hint, and search words that keep the old names. */
  readonly settingsPages: Readonly<Record<SettingsPageId, { readonly title: string; readonly hint: string; readonly words: string }>>;
  /** Search words for each registered setting or action (`core/settingsRegistry.ts`). */
  readonly settingsWords: Readonly<Record<SettingKey, string>>;
  /** The optional profile photo (ADR-0357). */
  readonly photo: { readonly picker: PhotoPickerCopy; readonly card: (inviter: string | undefined) => string; readonly cardLabel: string; readonly cardAdd: string; readonly cardLater: string; readonly failed: string };
  /** What each registered setting or action is called on its own: in the Omnibar and in "Edit all settings" (no full stop). */
  readonly settingsNames: Readonly<Record<SettingKey, string>>;
  /** The fold at the bottom of a Settings page that holds its Tier 2 settings. */
  readonly settingsMore: string;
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
  readonly safetyCode: { readonly reminder: string; readonly action: string };
  /** The new-conversation action beside the chat list (NAVIGATION_AND_OMNIBAR.md, default shell). */
  readonly newConversation: { readonly action: string; readonly title: string; readonly close: string };
  readonly switchProfile: { readonly title: string; readonly close: string };
  readonly omniNameCue: { readonly same: string; readonly alike: string };
  /** Omnibar results that are actions, not places. */
  readonly omniActions: { readonly invite: string; readonly scan: string; readonly showQr: string; readonly useLink: string; readonly chats: string; readonly settings: string };
  /** Words that also find an Omnibar action (not shown). */
  readonly omniKeywords: { readonly invite: string; readonly scan: string; readonly showQr: string; readonly useLink: string; readonly chats: string; readonly settings: string };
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
  bad_title: "Choose a different title.",
  no_rights_chosen: "Choose at least one thing they can do.",
  relationship_not_active: "You can only add people you are already chatting with.",
  already_member: "They are already in this group or have been invited.",
  unknown_group: "This group is not here anymore.",
  unknown_invite: "That invitation is not here anymore.",
  unknown_relationship: "You can only add people you are already chatting with.",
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
  loosening_needs_confirmation: "That makes the group less strict, so it needs your confirmation first. Nothing changed.",
  quorum_not_supported: "This group needs more than one admin to agree before it can be made less strict, and OM cannot collect that yet. Nothing changed.",
  room_too_large: "This group is too large to add another person right now. Nothing was changed.",
  setting_not_reachable: "That setting cannot be changed here. Nothing changed.",
  security_profile_reserved: "That protection level is not available.",
  unsupported: "That is not available on this device yet.",
  // Group links (ADR-0373).
  bad_name: "Give the link a shorter, plain name.",
  bad_limit: "Enter a whole number of people, or leave it empty.",
  no_home: "Finish setting up OM on this device first, then try again.",
  too_many_links: "This device already answers as many links as it can. End one first.",
  room_has_service_member: "A group with a connected service cannot have links.",
  no_controller_head: "Open OM on the device that holds your account first, then try again here.",
  link_unknown: "That link has ended.",
  already_answering: "You already answer this link.",
  bad_link: "This is not a group link that OM can read. Ask for a new one.",
  link_expired: "This link has ended.",
  already_asked: "You already asked to join. Waiting for an admin.",
  too_many_waiting: "You are waiting to join too many groups. Withdraw one first.",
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
export const groupsLoadCopy = {
  title: "Getting groups ready",
  loading: "Getting groups ready",
  loadingNote: "This happens once on this device. Your chats stay as they are.",
  failedHeading: "Groups could not start",
  failed: {
    unavailable: "The group files could not be downloaded. Check your connection and try again.",
    refused: "The group files did not match this version of OM, so OM did not use them. Reload the page to get the current version, then try again.",
  },
  retry: "Try again",
  close: "Close",
} as const;
export const groupsCopy: GroupsCopy = {
  poll: {
    create: "Create a poll", title: "New poll", question: "Question", questionPlaceholder: "Ask the group", option: (n) => `Option ${String(n)}`, addOption: "Add an option", removeOption: (n) => `Remove option ${String(n)}`,
    duplicate: "Each option must be different.", multiple: "People can choose more than one answer", visibilityLabel: "Show the results",
    visibility: { immediate: "At once", after_vote: "After a person has voted", after_close: "When the poll is closed" },
    notSecret: "Votes are not secret. Devices of people in this group can read every vote.", submit: "Create poll", cancel: "Cancel", close: "Close poll",
    chooseOne: "Choose one", chooseMany: (n) => `Choose up to ${String(n)}`, vote: "Vote", changeVote: "Change vote", takeBack: "Take back my vote", votes: (n) => (n === 1 ? "1 vote" : `${String(n)} votes`),
    voters: (n) => (n === 1 ? "1 person has voted" : `${String(n)} people have voted`), hiddenUntilVote: "Results show after you vote.", hiddenUntilClose: "Results show when the poll is closed.",
    closed: "Poll closed", closeConfirm: "Close this poll for everyone? Nobody can vote after that.", closeNow: "Close for everyone", keepOpen: "Keep open", yourChoice: "(your choice)", failed: "The poll step did not go through. Try again.",
  },
  mentions: conversationCopy.mentions,
  richText: conversationCopy.richText,
  list: { mark: (n) => `Group, ${String(n)} ${n === 1 ? "person" : "people"}`, noActivity: "No messages yet" },
  newGroup: {
    action: "New group", close: "Close", nameLabel: "Group name (optional)", namePlaceholder: "For example, Family",
    unnamed: (names) => { const n = Array.from(names); return n.length === 0 ? "New group" : n.length === 1 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1] ?? ""}`; },
    pick: "Choose people", nobody: "Groups are made from people you already chat with. Invite someone first, then come back.",
    selected: (n) => `${String(n)} chosen`, create: "Create group", creating: "Creating…",
    consent: "Each person gets an invitation and is only added if they say yes.",
    adminsOnly: "Only admins can send messages",
  },
  protection: {
    legend: "Protection", summary: (level) => `Protection: ${level}`,
    levels: {
      1: { label: "Recommended", line: "Easiest. Anyone in the group can add people, and they join as soon as they tap Join." },
      2: { label: "Hardened", line: "Only admins can add people, and an admin approves each new person. Joining can take longer." },
      3: { label: "Maximum Privacy", line: "Everything in Hardened, and an admin also approves each new phone or computer of a member. The slowest way to join or add a device." },
    },
    custom: "Custom",
    later: "You can make a group stricter at any time. Making it less strict is always asked first, and everyone in the group is told.",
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
    policyPending: "This group still needs someone who can send the invitation.",
  },
  invites: {
    heading: "Group invitations",
    from: (who, group) => (who === "" ? `You are invited to ${group}` : `${who} invited you to ${group}`),
    hint: "If you join, everyone in the group can see that you are in it. You will see only what is said after you join.",
    join: "Join", decline: "No thanks", joining: "Joining…", declined: "Invitation declined. Nobody in the group was told.", joined: "You joined the group.",
    waiting: {
      title: (g) => `Waiting to join ${g}`, body: "The group appears here once you are let in.",
      remove: "Remove", removeLabel: (g) => `Remove the card for ${g}`, removeAsk: "Remove this card?",
      removeNote: "This only clears it from this device. Nobody is told, and if you are let in later, the group still appears.", keep: "Keep",
    },
  },
  held: {
    heading: "Group invitations waiting",
    title: (n) => (n === 1 ? "You have a group invitation" : `You have ${String(n)} group invitations`),
    from: (who, group) => (who === "" ? `You are invited to ${group}` : `${who} invited you to ${group}`),
    received: (ms) => `Received ${sentAt(ms)}`,
    body: "You are not in the group yet, and nobody there has been told anything. Open the invitation to see it and choose whether to join.",
    open: (n) => (n === 1 ? "Open invitation" : "Open invitations"),
    more: (n) => `and ${String(n)} more`,
    overflow: {
      title: "Some group invitations couldn't be kept",
      invites: "Ask them to invite you again.",
      repliesTitle: "Some answers to group invitations couldn't be kept",
      replies: "If someone you invited has not joined, invite them again.",
      dismiss: "Got it",
    },
  },
  chat: {
    label: "Group messages", back: "Back to chats", people: (n) => `${String(n)} ${n === 1 ? "person" : "people"}`, openPeople: (g, count) => `People in ${g}, ${count}`,
    empty: "No messages yet. Say hello.", incoming: "From someone in the group", outgoing: "You said", formatTime: (ms) => sentAt(ms),
    jump: { newest: "Go to newest message", fresh: "New messages" },
    day: (ms) => dayOf(ms),
    unread: "Unread messages",
    composerLabel: "Message the group", placeholder: "Message", send: "Send", more: "More", moreClose: "Close", sendFailed: "That was not sent. Try again.",
    paused: "The group is being updated. You can write again in a moment.", adminsOnly: "Only admins can send messages", notSent: "Not sent to everyone",
    star: { star: "Star", unstar: "Unstar", marked: "Starred" },
    pin: { pin: "Pin for everyone", unpin: "Unpin for everyone", label: "Pinned messages", pinned: "Pinned", attachment: "Attachment", all: (n) => `All pinned (${String(n)})`, failed: "That pin did not change. Try again." },
    removed: "Removed by an admin",
    remove: { action: "Remove for everyone", ask: "Remove this message for everyone?", note: "It is removed from this group on people’s devices. Anyone may already have read or copied it.", confirm: "Remove", failed: "That message was not removed. Try again." },
    notMember: "You are not in this group.", loadFailed: "This group could not be opened.",
    reply: conversationCopy.reply, react: conversationCopy.react, change: conversationCopy.change, select: conversationCopy.select, messageActions: conversationCopy.messageActions,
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
    add: "Add someone", addNobody: "Everyone you chat with is already here.", addLabel: (n) => `Invite ${n}`, adding: "Inviting…",
    leave: "Leave group", leaveAsk: (g) => `Leave ${g}?`, leaveConfirm: "Leave", leaveStay: "Stay",
    leaveNote: "You will stop getting new messages. People in the group keep the messages they already have, including yours.",
    takeOver: "Choose who takes over",
    takeOverNote: "You are the only owner of this group. Someone else needs to be an owner before you leave.",
    takeOverAsk: (n) => `Make ${n} an owner?`,
    takeOverAskNote: "They will be able to do everything you can, including choosing admins and removing people. Everyone in the group will see this.",
    takeOverConfirm: "Make owner",
    removeNote: "They will stop getting new messages. They keep the messages they already received.",
    historyNote: "People who join later see only what is said after they join.",
    proofNote: "Anyone in a group can show its messages to others as proof of who wrote them.",
    makeAdminAsk: (n) => `Make ${n} an admin?`,
    makeAdminNote: "Admins can change the group’s settings and add, remove, block and pause people. They can’t make or remove admins.", makeAdminConfirm: "Make admin",
    removeAdminShort: "Remove as admin", removeAdminAsk: (n) => `Remove ${n} as admin?`, removeAdminConfirm: "Remove as admin",
    cancel: "Cancel",
    membersSeeNote: "Everyone in the group can see who is in it.",
    mute: {
      heading: "Mute this group",
      hint: "On this device only. Messages still arrive and nobody is told",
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
      hint: "You stay in the group. A new message brings it back unless muted",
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
    pauseNote: "While paused they cannot send, react, call or invite, and are no admin. They can still read and leave. An admin's device ends the pause around that time.",
    length: "For how long", span: duration, custom: "Until a time I choose", customLabel: "Until", untilLifted: "Until an admin lifts it",
    addLimits: "Limit what they can do", changeLimits: "Change limits", limitsAsk: (n) => `Limit what ${n} can do`, limitsLegend: "What they cannot do",
    linksNote: "Links are web addresses that start with http://, https:// or www., and linked words. A bare name such as example.org is not stopped.", saveLimits: "Save limits",
    block: "Block from group", blockAsk: (n, g) => `Block ${n} from ${g}?`,
    blockNote: "They are taken out, their open invitations end, and nobody can invite them again until they are unblocked. It covers this account: a new account is a new person.",
    everyoneSees: "Everyone in the group can see who is blocked, paused or limited.",
    blockedHeading: "Blocked from this group", unblock: "Unblock", unblockLabel: (n) => `Unblock ${n}`,
    slowTitle: "Slow mode", slowOff: "People can send messages one after another.", slowOn: (s) => `People wait ${duration(s)} between messages`, slowLabel: "Wait between messages", off: "Off",
    slowLeft: (s) => `You can send again in ${String(s)} s`,
  },
  profile: { heading: "Name and description", nameLabel: "Group name", descriptionLabel: "Description (optional)", save: "Save", saved: "Saved" },
  links: {
    title: "Group links", intro: "Anyone who has a link can ask to join. An admin lets them in, unless this group lets anyone join",
    none: "There is no link yet", make: "Make a link", makeTitle: "Make a link",
    name: "Name shown to people who open it", ends: "Works for",
    lasting: (s) => (s === 31_536_000 ? "1 year" : s === 604_800 ? "1 week" : s === 2_592_000 ? "30 days" : "1 day"),
    custom: "Until a time I choose", customLabel: "Works until", maxUses: "How many people may join", maxUsesHint: "Leave empty for any number", create: "Make link",
    olderNote: "People whose OM is not up to date stop following this group once it has a link, until they update it.",
    approvalNote: "Making a link turns on “An admin approves each new person”.",
    openNote: "In this group, anyone who has the link joins without an admin’s OK.",
    by: (n) => (n === null ? "Your link" : `Link made by ${n}`),
    endsOn: (ms) => `Works until ${new Intl.DateTimeFormat("en", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms))}`,
    used: (n, max) => (max === null ? (n === 1 ? "1 person joined with it" : `${String(n)} people joined with it`) : `${String(n)} of ${String(max)} people joined with it`),
    answeredBy: (names) => `Requests go to ${[names].flat().join(", ")}`, you: "you",
    beingMade: "Making the link. It appears here when it is ready",
    notReady: "Not ready to share on this device. It appears here when it can be opened. If you made it on another device, share it from there",
    notHere: "Only the people who answer this link can share it",
    copy: "Copy link", copied: "Link copied", copyFailed: "That did not work. Try again", share: "Share", showQr: "Show QR code", hideQr: "Hide QR code", qr: "QR code for this group link",
    help: "Help answer", helpAsk: "Help answer this link?",
    helpNote: "The address of your own delivery service becomes part of the link. People can then be let in while the maker’s device is off. Copies shared before do not include you.",
    helpAsked: "Waiting for the maker’s device",
    end: "End link", endAsk: "End this link?", endNote: "Nobody can ask to join with it any more. People already in the group stay. You can make a new link at any time.", keep: "Keep link",
    claimed: "Asked through a group link. This is what they call themselves", claimedSpoken: (n) => `${n}, calls themselves this and asked through a group link`,
    joinTitle: "Join a group", joinName: (n) => `The link says this group is called ${n}`,
    joinUnchecked: "Nobody has checked that name.",
    joinSeen: "If you ask, the admins who answer see your name, your account and this device. Asking does not add anyone to your chats.",
    ask: "Ask to join", notNow: "Not now", asked: "Waiting for an admin",
    askedNote: "You can close this. The group appears in your chats once you are let in.",
    ended: "This link has ended", member: "You are already in this group", open: "Open group",
    invalid: "This is not a group link that OM can read. Ask for a new one", close: "Close",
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
      adding: "This group will appear on your other device by itself. Open OM there to speed it up.",
      apps: (names, you) => {
        const all = [names].flat();
        const who = all.length > 3 ? [...all.slice(0, 2), `${String(all.length - 2)} others`] : all;
        const people = who.length === 0 ? "" : ` Ask ${listAnd(who)} to update OM and open it.`;
        return `This group can't open on your other device yet, because not everyone here has the newest OM.${people}${you ? " Update OM on your own devices too." : ""} Then it appears by itself.`;
      },
      admin: "An admin has to approve your other device before this group appears on it.",
      service: "A service is connected to this group. While it is, the group can't be added to your other device.",
      device: "Your other device hasn't answered yet. Update OM there and open it.",
    },
    secondOwner: "Make a second person an owner, so the group is never left without one.",
    admins: "Admins", membersCan: "What members can do", joining: "Joining", safety: "Safety", recent: "Recent changes", noRecent: "No changes yet", nameAndDescription: "Name and description",
  },
  person: {
    owner: "Owner", admin: "Admin", member: "Member",
    right: { change_info: "Change the name", delete_messages: "Remove messages", remove_people: "Remove, block and pause people", add_people: "Add people", pin: "Pin messages", disappearing_messages: "Set disappearing messages", topics: "Manage topics", add_admins: "Make admins" },
    canList: (r) => (r.length === 0 ? "Choose at least one thing they can do" : `Can ${[r].flat().join("; ").toLowerCase()}`),
    choose: "Choose what they can do", titleLabel: "Title (optional)", changeRights: "Change what they can do", changeAsk: (n) => `What can ${n} do?`, makeAdmin: "Make admin", save: "Save",
    makeOwner: "Make owner", makeOwnerAsk: (n) => `Make ${n} an owner?`,
    makeOwnerNote: "An owner can do everything, including removing any other owner, you included.",
    removeOwner: "Remove as owner", removeOwnerAsk: (n) => (n === null ? "Stop being an owner?" : `Remove ${n} as owner?`), removeOwnerNote: "Everyone in the group will see this.",
    removeMessages: "Remove recent messages", removeMessagesAsk: (n) => `Remove recent messages from ${n}?`, since: "From",
    window: (ms) => (ms === 0 ? "Everything on this device" : ms === 3_600_000 ? "The last hour" : ms === 86_400_000 ? "The last 24 hours" : "The last 7 days"),
    removeMessagesNote: "They are removed for everyone in the group. People who already saw them may have kept a copy.",
    messagesRemoved: "Messages removed", remove: "Remove from group",
  },
  settings: {
    level: "Protection level", current: "Current", useLevel: (l) => `Use ${l}`,
    rows: {
      send: {
        title: "Who can send messages", everyone: "Everyone in the group can send messages.", admins: "Only admins can send messages. Others can still react.",
        restrict: "Only admins can send messages", restrictCost: "Other people will be able to read and react, not write.",
        open: "Let everyone send messages",
      },
      add: {
        title: "Who can add people", anyone: "Anyone in the group can add people.", admins: "Only admins can add people.",
        tighten: "Only admins can add people", tightenCost: "Fewer people can add others, so adding someone may take longer.",
        loosen: "Let anyone in the group add people",
      },
      join: {
        title: "Do new people need an admin's OK?", auto: "No. Joining is automatic once they tap Join.", approval: "Yes. An admin approves each new person.", open: "No. Anyone who can reach the group can join.",
        tighten: "An admin approves each new person", tightenCost: "New people will need an admin's OK, which can delay joining.",
        loosen: "Joining is automatic once they tap Join",
      },
      device: {
        title: "A member's new device", auto: "New devices of people in the group join automatically.", approval: "An admin approves each new device.",
        tighten: "An admin approves new devices", tightenCost: "A person's new phone or computer will need an admin's OK before it can use the group.",
        loosen: "New devices join automatically",
      },
      may: {
        upload: { title: "Who can send photos and files", everyone: "Everyone in the group can send photos and files.", admins: "Only admins can send photos and files.", allow: "Let everyone send photos and files", restrict: "Only admins can send photos and files" },
        react: { title: "Who can react", everyone: "Everyone in the group can react.", admins: "Only admins can react.", allow: "Let everyone react", restrict: "Only admins can react" },
        pin: { title: "Who can pin messages", everyone: "Everyone in the group can pin messages.", admins: "Only admins can pin messages.", allow: "Let everyone pin messages", restrict: "Only admins can pin messages" },
        change_info: { title: "Who can change the name", everyone: "Everyone in the group can change its name and description.", admins: "Only admins can change its name and description.", allow: "Let everyone change the name", restrict: "Only admins can change the name" },
      },
    },
    history: "New people do not see earlier messages.",
    timerOff: "Messages stay until they are deleted.",
    timerOn: (s) => `Messages disappear after ${duration(s)}.`,
    timer: {
      title: "Disappearing messages",
      hint: "New messages in this group are deleted from everyone's devices after this time. Admins can change it, and everyone sees who did. Anyone can still copy or photograph a message before it goes.",
      label: "Delete new messages after",
      off: "Off",
      after: (s) => DISAPPEAR_NAMES[s] ?? duration(s),
    },
    confirm: {
      heading: "Make this group less strict?", lead: "This will change:",
      lines: {
        add: "Anyone in the group will be able to add people.",
        join: "New people will join without an admin's OK.",
        device: "New devices of people in the group will join automatically.",
        history: "New people will be able to see earlier messages.",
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
      name: "the group name", description: "the description", members_may_invite: "who can add people", members_may_send: "who can send messages", join_rule: "how new people join", new_device_policy: "how new devices of members join",
      history_policy: "earlier messages for new people", members_may_upload: "who can send photos and files", members_may_react: "who can react", members_may_pin: "who can pin messages", members_may_change_info: "who can change the name", disappearing_timer: "disappearing messages", security_profile: "the protection level", _: "a group setting",
    },
    value: (field, code) => {
      switch (field) {
        case "name": return code;
        case "members_may_send": case "members_may_upload": case "members_may_react": case "members_may_pin": case "members_may_change_info": return code === "everyone" ? "everyone" : code === "admins_only" ? "only admins" : null;
        case "members_may_invite": return code === "anyone" ? "anyone in the group" : code === "admins_only" ? "only admins" : null;
        case "join_rule": return code === "invite_only" ? "automatic once they tap Join" : code === "admin_approval" ? "an admin approves each person" : code === "open" ? "anyone can join" : null;
        case "new_device_policy": return code === "automatic" ? "automatic" : code === "admin_approval" ? "an admin approves each one" : null;
        case "history_policy": return code === "since_join" ? "new people see only what is said after they join" : code === "recent_window" ? "new people see recent messages" : code === "full_shared_history" ? "new people see all earlier messages" : null;
        case "disappearing_timer": return code === "off" ? "off" : /^\d+$/.test(code) ? `after ${duration(Number(code))}` : null;
        case "security_profile": return code === "recommended" ? "Recommended" : code === "hardened" ? "Hardened" : code === "maximum_privacy" ? "Maximum Privacy" : null;
        default: return null;
      }
    },
    memberAdded: (who, whom) => `${who} added ${whom ?? "you"}`,
    memberRemoved: (who, whom) => `${who} removed ${whom ?? "you"} from the group`,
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
    held: { title: "Waiting for a group update", body: "A group update is waiting for more information before OM can use it. OM keeps it for now and tries again." },
    undeliverable: {
      title: (n) => `${String(n)} group ${n === 1 ? "message" : "messages"} could not be delivered`,
      body: "They could not be delivered, so OM will not keep trying. Send them again to try once more.",
      dismiss: "OK",
    },
    settingBlocked: { title: (g) => (g === "" ? "A settings change could not be made" : `A settings change in ${g} could not be made`), dismiss: "OK" },
    admitBlocked: { title: (who) => `${who === "" ? "Someone" : who} said yes but is not in the group yet`, dismiss: "OK" },
    reason: (code, kind) => {
      if (code === "room_too_large") return "This group is too large to add another person right now. Nothing was changed.";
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
    move: "Move to topic", noTopic: "No topic", moveFailed: "The message was not moved. Try again.", empty: "No messages in this topic yet.",
    placeholder: (t) => `Message in ${t}`,
  },
  scope: {
    title: "Services and bridges", note: "Test build only. Changes anyone in the group makes show here.",
    services: "Connected services", noServices: "No services in this group.", bridges: "Bridges", noBridges: "No bridges in this group.",
    version: (n) => `Version ${String(n)}`,
    frozen: "Paused. Two different updates arrived, so OM uses neither until its owner publishes a new one.",
    endpoints: (n) => (n === 1 ? "1 address in use" : `${String(n)} addresses in use`),
    installs: (n) => (n === 1 ? "Added to this group once" : `${String(n)} additions to this group`),
    mappings: (n) => (n === 1 ? "1 linked chat" : `${String(n)} linked chats`),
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
  calm: [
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
  loadFailed: "This could not be loaded. Try again in a moment.",
  requestsHeading: "People who want to reach you",
  conversationOpened: "Conversation opened",
  notConnected: {
    heading: "Not connected yet",
    body: "OM is running on this device, but it is not connected yet. You can create your identity here; messages cannot be sent or received until it is.",
  },
  vaultUnavailable: {
    heading: "This browser cannot protect your data",
    body: "OM needs secure storage and encryption support that this browser does not provide, so it will not start. Try an up-to-date browser, and not a private window.",
  },
  requests: (n) => plural(n, "request", "requests"),
  settings: "Settings",
  addProfile: "Add another profile",
  providerStatus: {
    none: "Not connected. Nothing leaves this device until OM is connected.",
    loopback: "TEST LOOPBACK PROVIDER, NOT PRODUCTION. Messages never leave this page.",
  },
  coreLoading: "Getting OM ready",
  toastDismiss: "Dismiss",
  coreFailed: {
    heading: "OM could not start",
    body: "The messaging engine did not load. Reload the page; if this keeps happening, your data is unchanged and safe on this device.",
  },
  appName: "OM",
  settingsHeading: "Settings",
  settingsSearch: { label: "Search settings", none: (query) => `Nothing matches “${query}”.` },
  settingsRows: {
    devices: "The phones and computers that can open your chats.",
    recovery: "How to get your chats back if you lose this device.",
    protection: "How careful OM is when a contact gets their account back.",
    backup: "Save your chats to a file, or read them back from one.",
    alerts: "A notice on this device when a message arrives and OM is closed.",
    delivery: "The service that carries your messages between devices.",
    lock: "Whether OM asks before it opens on this device.",
    display: "Light or dark, text size, spacing and motion.",
    help: "Report a problem or suggest an idea.",
    addProfile: "Set up a second identity on this device.",
    deleteIdentity: "Close this identity for good and remove it from this device.",
    plugins: "Add-ons that can work inside OM, and what each one may do.",
    history: "Take your chat history to another app, or bring one in to read.",
  },
  settingsKeywords: {
    devices: "phone computer linked sessions",
    recovery: "safety code backup restore lost",
    protection: "privacy level recommended hardened maximum privacy protection careful security",
    backup: "backup restore export import download save file history chats copy move new phone drive usb password",
    alerts: "notifications push notice wake closed background badge sound",
    delivery: "relay server network connection messages",
    lock: "password passcode pin passkey fingerprint face biometric privacy security",
    display: "dark mode light theme appearance text size font bigger larger zoom spacing compact density motion animation wallpaper chat background pattern accessibility",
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
  },
  settingsPages: {
    profile: { title: "Profile", hint: "Your name, your OM address and your other profiles", words: "me my name address account identity profile photo picture avatar switch" },
    notifications: { title: "Notifications", hint: "When OM lets you know about new messages", words: "alerts notice push sound badge closed background group chats" },
    privacy: { title: "Privacy and safety", hint: "Locking this device, getting your chats back, and how careful OM is", words: "lock recovery protection safety code security password passkey privacy" },
    storage: { title: "Chats and storage", hint: "Backups of your chats, and moving them to or from another app", words: "backup file history import export archive save storage" },
    devices: { title: "Devices", hint: "The phones and computers that can open your chats", words: "phone computer linked add device" },
    appearance: { title: "Appearance", hint: "Light or dark, text size, spacing and motion", words: "display theme dark light text size motion look" },
    beacon: { title: "Your Beacon", hint: "Carries your messages between devices, still locked", words: "beacon message delivery service relay server connection guests" },
    help: { title: "Help and about", hint: "Get help, report a problem, and the version you have", words: "help feedback about version support bug diagnostic log made of share invite donate" },
    advanced: { title: "Advanced", hint: "Plugins and other rare or technical settings", words: "advanced plugins add-ons extensions technical expert" },
  },
  photo: {
    picker: PHOTO_PICKER,
    card: (inviter) => (inviter === undefined ? "Add a photo so they know it\u2019s you" : `Add a photo so ${inviter} knows it\u2019s you`),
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
    "privacy.lockMethod": "lock password passkey fingerprint face pin how this device opens",
    "privacy.idleLock": "lock when away idle minutes timeout auto lock",
    "privacy.protectionLevel": "protection level recommended hardened maximum privacy careful",
    "privacy.readReceipts": "read receipts seen ticks check marks",
    "privacy.presence": "online last seen presence active status",
    "privacy.contactSharing": "share my contact card introduce forward profile",
    "privacy.linkPreviews": "link previews cards links title",
    "privacy.recoveryKey": "recovery key get my chats back lost device help another device",
    "privacy.safetyCode": "safety code paper copy recovery",
    "storage.backupFile": "backup file save restore password chats",
    "storage.importExport": "import export archive history move another app",
    "devices.linked": "devices add link remove suspend phone computer",
    "devices.useExisting": "already use om existing account other device switch connect",
    "appearance.theme": "theme dark light auto mode",
    "appearance.textSize": "text size font bigger larger",
    "appearance.density": "spacing density compact comfortable",
    "appearance.motion": "motion animation reduce",
    "appearance.wallpaper": "wallpaper chat background colour color pattern",
    "beacon.service": "beacon message delivery service address relay setup",
    "beacon.moreServices": "backup beacon move another delivery service more than one",
    "beacon.guests": "guests people using my beacon invited",
    "beacon.repair": "repair fix broken beacon down not answering not working reinstall",
    "beacon.update": "update upgrade new version beacon outdated old release",
    "beacon.calls": "calls group call video call large more people help forward relay turn not connecting strict network",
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
    "privacy.lockMethod": "How this device opens OM",
    "privacy.idleLock": "Lock when away",
    "privacy.protectionLevel": "Protection level",
    "privacy.readReceipts": "Read receipts",
    "privacy.presence": "Online and last seen",
    "privacy.contactSharing": "Contact sharing",
    "privacy.linkPreviews": "Link previews",
    "privacy.recoveryKey": "Recovery key",
    "privacy.safetyCode": "Safety code",
    "storage.backupFile": "Backup file",
    "storage.importExport": "Import and export",
    "devices.linked": "Your devices",
    "devices.useExisting": "Use my existing OM instead",
    "appearance.theme": "Light or dark",
    "appearance.textSize": "Text size",
    "appearance.density": "Spacing",
    "appearance.motion": "Motion",
    "appearance.wallpaper": "Chat wallpaper",
    "beacon.service": "Your Beacon",
    "beacon.moreServices": "More than one Beacon",
    "beacon.guests": "Guests",
    "beacon.repair": "Repair your Beacon",
    "beacon.update": "Update your Beacon",
    "beacon.calls": "Help for calls",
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
    "advanced.diagnostics": "Diagnostics",
    "advanced.editAll": "Edit all settings",
  },
  settingsMore: "More",
  settingsAbout: {
    heading: "About this app",
    version: (version, build) => `OM web ${version}, build ${build}`,
    copyVersion: "Copy version",
    copied: "Copied",
    copyFailed: "Could not copy. Select the text instead.",
    servedBy: (host) => `This app is served by ${host}`,
    install: {
      title: "Install OM",
      hint: "Open OM in its own window, like any other app",
      iosTitle: "Install OM on this iPhone or iPad",
      iosHint: "In Safari, tap Share, then Add to Home Screen",
    },
    whatsNew: {
      title: "What's new",
      hint: "The changes in this version",
      heading: (version) => `What's new in OM ${version}`,
      none: "No notes for this version yet",
    },
    licenses: {
      title: "Open-source licenses",
      hint: "OM's own license and the libraries it is built with",
      close: "Close",
      retry: "Try again",
      loading: "Loading",
      failed: "Could not load the licenses. Check your connection and try again.",
      label: "Open-source licenses",
    },
  },
  beaconSees: {
    heading: "What your Beacon can see",
    cannot: "Your Beacon cannot read your messages, photos or files. They are locked on your device before they leave it, and only the people in the chat can open them.",
    sees: [
      "When a message arrives and is picked up, and roughly how big it is",
      "How big a locked photo or file is, never its name or what's in it",
      "The internet address of each device, like any website does",
      "From timing, it could work out who talks to whom and when, never what's said",
    ],
    runner: "Whoever runs your Beacon (you, or someone you picked) could see the same",
    beta: "OM is in beta. It has not been independently audited, and we make no security claims.",
  },
  storageUsed: {
    heading: "Space used",
    used: (amount) => `OM uses about ${amount} on this device`,
    unknown: "This browser does not say how much space OM uses",
    kept: "Photos and files you receive are kept inside their chats, locked like your messages.",
    mayClear: "This browser may clear OM's data when the device is low on space. Keep a backup file to be safe.",
    where: "Space used is counted for this browser only, not your other devices.",
  },
  settingsAdvanced: {
    diagnostics: {
      heading: "Diagnostics",
      intro: "Facts about this copy of OM that help when something goes wrong. They stay on this device unless you copy them somewhere yourself, and they hold no names, chats or addresses.",
      copy: "Copy diagnostics",
      copied: "Copied",
      copyFailed: "Could not copy. Select the text above instead.",
      lines: { version: "Version", build: "Build", platform: "Browser", installed: "Installed as an app", online: "Online now", offlineReady: "Works offline", storage: "Space used on this device", theme: "Light or dark" },
      yes: "yes",
      no: "no",
      unknown: "unknown",
    },
    editAll: {
      heading: "Edit all settings",
      warning: "Every setting in one list, by its key. Change one here only if you know what it does",
      search: "Search all settings",
      none: (query) => `No setting matches "${query}"`,
      current: "Now",
      default: "Default",
      noValue: "set on its page",
      actionKind: "an action, no value",
      reset: "Reset to default",
      isDefault: "Default",
      open: "Open its page",
      tier: (n) => (n === 1 ? "top of its page" : n === 2 ? "under More" : n === 3 ? "Advanced" : "only here"),
      onPage: (page) => `On ${page}`,
    },
  },
  settingsProfile: {
    open: (name, detail) => `${name} ${detail}, open your profile`,
    noAddress: "No OM address yet",
    addAnother: "Add another profile",
    addAnotherHint: "Set up a second profile on this device",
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
      return parts.length === 0 ? "Nothing here can be shared." : `Adds ${parts.join(" and ")} to your message. Nothing is sent until you press send.`;
    },
    skipped: (n) => (n === 1 ? "1 file was left out because it is too big or unreadable." : `${String(n)} files were left out because they are too big or unreadable.`),
    cancel: "Cancel",
  },
  backToSettings: "Back to settings",
  safetyCode: {
    reminder: "If you lose this device, only your safety code can get your account back. Keep a paper copy; it takes a minute and shows only once.",
    action: "Save my safety code",
  },
  newConversation: { action: "New conversation", title: "New conversation", close: "Close" },
  switchProfile: { title: "Switch profile", close: "Close" },
  omniNameCue: { same: "Same name as another contact", alike: "Name looks similar to another contact’s" },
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
  heading: "Scan a QR code",
  hint: "Hold your camera steady in front of the other person's OM QR code. Nothing is recorded or saved.",
  cancel: "Cancel",
  cameraFailed: "The camera could not start. You can paste the invite link instead.",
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

export const devicesCopy: DevicesCopy = {
  controller: {
    promote: "Make this a main device",
    remove: "Remove with approval",
    promotionBody: "A main device can approve account changes and help you get your account back.",
    newCodeFirst: "Your safety code needs replacing first. With two main devices OM can't make a new one yet. Make a new safety code, then come back to add this main device. Nothing has changed.",
    removalBody: "Both main devices must approve this removal. Once removed, this device stops receiving new messages and can't be used on this account again.",
    removalHere: "This will remove the device you're using from your account for good.",
    join: "Open a device approval",
    open: "Open approval link",
    scan: "Scan approval code",
    link: "Private approval link",
    linkHelp: "On the selected device, open Devices and choose Open a device approval. Keep this link private.",
    waiting: "Waiting for your other device.",
    compare: "Check that both devices show the same code.",
    confirm: "The codes match",
    cancel: "Cancel approval",
  },
  heading: "Devices",
  loading: "Loading your devices",
  loadFailed: "Your devices could not be loaded. Try again in a moment.",
  controlState: {
    control_conflict: "Two of your devices made conflicting changes. OM is holding device and recovery changes until this is settled.",
    safety_freeze: "Safety Freeze is on. Your devices disagree about who is in control, so OM has paused device and recovery changes until enough of your devices agree. Messaging continues.",
    fork_detected: "Your account's security history split in two. OM has paused device and recovery changes until your devices settle it together.",
  },
  noticesLabel: "New devices on your account",
  deviceLinkedNotice: (label, ms) => `A new device was added to your account: ${label}, ${timeFormat.format(ms)}. If this was not you, open it and remove it.`,
  linkRequestsHeading: "Devices asking to join",
  linkRequestRow: (label) => `${label} is asking to join your account`,
  currentHeading: "This device",
  otherHeading: "Your other devices",
  noOtherDevices: "No other devices are linked.",
  historyDegraded: {
    sender: "Some older chats couldn't be copied to your new device. Time ran out before everything was sent, and nothing more will be. This device still has them.",
    receiver: "Some older chats couldn't be copied to this device. Time ran out before everything arrived, and nothing more will come. Your other devices still have them.",
  },
  linkLater: "Using the same account on a second device is not ready yet. Until it is, set OM up on each device and invite each one.",
  removedHeading: "Removed devices",
  role: { control: "Main device", messaging: "Can send and read messages" },
  state: { active: "Active", quarantined: "Suspended", revocation_pending: "Removal waiting for approval", revoked: "Removed for good" },
  lastSeen: {
    now: "In use now", recent: "Used recently", this_week: "Used this week", this_month: "Used this month",
    long_ago: "Not used for a long time", never: "Never used",
  },
  cautions: {
    suspend_would_freeze: "Suspending this device would pause changes to your whole account, so OM offers to remove it instead.",
    last_voting_controller: "This is the only other device that can manage your account, so it cannot be suspended or removed from here.",
    history_sync_unavailable: "This device runs a different OM app and cannot share your message history with this one.",
    long_idle: "This device has not been used for a long time. Remove it if you no longer have it.",
  },
  enrolled: (ms) => `Added ${dayFormat.format(ms)}`,
  thisDevice: "You are using this device now",
  back: "Back to devices",
  detailsHeading: (label) => label,
  noActions: "There is nothing you can change for this device from here.",
  frozenNoActions: "Device changes are paused while Safety Freeze is on.",
  suspend: {
    action: "Suspend this device",
    heading: (label) => `Suspend ${label}?`,
    consequences: [
      "It stops getting new messages and new keys right away.",
      "It is not removed. It stays on your list as suspended.",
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
      "It can never be used with your account again. To use it again you would link it as a new device.",
      "It stops getting new messages and keys once the removal is final.",
      "Anything already on it stays on it. OM cannot erase it from a distance.",
      "Your other devices may need to approve this first.",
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
    notToldDetail: (label) => `${label} hasn't heard about the new device yet. OM will tell it when it connects.`,
    lastTried: (ms) => `Last tried ${timeFormat.format(ms)}.`,
    held: (label) => `${label} is paused. It will be told when you turn it back on.`,
    tryNow: "Try now",
    strictOffAsk: "Turn this off? A new device will then be added even when one of your other devices cannot be told right away.",
    strictOffConfirm: "Yes, turn it off",
    strictOffCancel: "Keep it on",
    strictOption: "Only add a device when all my other devices can be told right away",
    strictHelp: "Off: a new device is added even when one of your other devices is switched off, and OM tells that device as soon as it connects. On: a device is added only when every other device can be told right now.",
    notSetUp: "Not set up yet",
    notSetUpDetail: (label) => `${label} was added but never finished setting up. Remove it, then add the device again.`,
    tooManyOwed: "Some of your devices haven't been told about earlier changes yet. Reconnect or remove one first.",
    accountTooLarge: "Your account is too large to add another device from here right now. Nothing was changed.",
    recoveredAlone: "You got this account back with your safety code alone. OM cannot add another device to it yet. Nothing was changed.",
    historyNotCheckable: "A new device cannot check this account's full history, so OM cannot add another device to it yet. Nothing was changed.",
  },
  link: {
    start: "Add a device",
    notControl: "A new device is added from a device that can manage your account. Open OM on one of those to add it.",
    heading: "Add a device",
    body: "Use the same OM account on a phone or computer you own. This device will show a code. On the new device, choose \u201cI already use OM\u201d and scan the code or type the link. You will both see the same security code before anything is linked.",
    show: "Show the code and link",
    cancel: "Cancel",
    qrLabel: "QR code that adds a device to your account",
    qrBadge: "Adds a device to your account",
    qrNotInvite: "This is not an invitation to chat. Do not share it or post it. Show it only to a device you are holding yourself.",
    linkLabel: "Link to type on the new device",
    copyLink: "Copy link",
    copied: "Link copied",
    copyFailed: "Couldn’t copy the link. You can select and copy it yourself.",
    expires: (ms) => `Works until ${timeFormat.format(ms)}. It only lasts a few minutes.`,
    nextStep: "On the new device, choose \u201cI already use OM\u201d, then scan this code or type the link.",
    offerState: {
      waiting_for_scan: "Waiting for the new device",
      awaiting_approval: "The new device has asked to join. Check the codes below.",
      linked: "The new device is linked.",
      rejected: "You turned this down. The device was not linked.",
      expired: "This ran out of time. Show a new code to try again.",
    },
    tryAgain: "Show a new code",
    reviewHeading: "Check the new device",
    who: (label) => `${label} is asking to join your account.`,
    codeLabel: "Security code",
    codeHint: "The new device shows a code too. Link it only if both codes are exactly the same.",
    warning: "Only link a device you are holding yourself. A linked device can read your new messages and gets a copy of your older chats, newest first. Photos and files are not copied.",
    announce: "All your other devices will be told about this new device. That cannot be turned off.",
    sharesBeacon: "It will use your Beacon, so there is nothing more to set up. If you remove the device later, it stops working there too.",
    beaconFull: "Your account or your Beacon has too many devices right now. Remove one you no longer use, then try again.",
    approve: "The codes match. Link it",
    reject: "This is not my device",
    requestState: {
      awaiting_approval: "Waiting for your decision",
      pending_authorization: "Waiting for approval from your other devices",
      approved: "Linked",
      rejected: "Turned down",
      expired: "This request ran out of time. Show a new code to try again.",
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
  outcome: { ...devicesCopy.outcome, rejected: { ...devicesCopy.outcome.rejected, not_beacon_owner: "Finish setting up your own Beacon first. Then you can add devices to this OM." } },
};

/** The new device's side of linking (deviation D24): reached from \u201cI already use OM\u201d on first run. */
export const joinCopy: JoinCopy = {
  heading: "Link to your account",
  body: "On your other device, open Settings, then Devices, then Add a device. Scan the code it shows, or type the link here.",
  scan: "Scan the code",
  scanNothing: "No code was found. Try again or type the link.",
  pasteLabel: "Link from your other device",
  pasteHint: "It starts with om:link/",
  open: "Continue",
  parseError: {
    empty: "Type the link first.",
    too_long: "That is too long to be a device link.",
    malformed: "That does not look like an OM device link. An invitation to chat will not work here.",
  },
  cancel: "Start over",
  codeLabel: "Security code",
  codeHint: "Your other device shows a code too. Approve there only if both codes are exactly the same.",
  state: {
    awaiting_approval: "Waiting for you to approve this on your other device.",
    pending_authorization: "Waiting for approval from your other devices.",
    approved: "Linked. Your older chats are being copied from your other device, newest first. Photos and files stay there.",
    rejected: "Your other device turned this down. Nothing was linked.",
    expired: "This ran out of time. Start over and show a new code on your other device.",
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
  share: "Send this link to this person. Accept their request when it arrives.",
  copyLink: "Copy link",
  copied: "Link copied",
  copyFailed: "Couldn’t copy the link. You can select and copy it yourself.",
  waiting: "Waiting to reconnect",
  ready: "Ready to chat",
  open: (name: string) => `Open chat with ${name}`,
  outcome: outcomeCopy("Could not reconnect."),
};

export const lostDevicesCopy: LostDevicesCopy = {
  heading: "Get your account back",
  intro: "Enter the recovery key you saved when you made your account. Nothing is sent until you ask for your account back.",
  keyLabel: "Your recovery key",
  keyHint: "Type it, or paste it. Capital letters, spaces and dashes do not matter.",
  placeLabel: "Where it is saved (only if your key does not say)",
  placeHint: "Leave this empty unless your saved sheet gave you an address.",
  scan: "Scan the recovery code",
  scanNothing: "No code was found. Type or paste your key instead.",
  find: "Find my account",
  cancel: "Back",
  looking: "Looking for your saved account. This can take a moment.",
  stage: {
    needs_place: "This key does not say where your account is saved. Start over and add the address from your saved sheet.",
    not_found: "No saved account was found for this key. Check it and try again.",
    cant_read: "Something is saved, but this key cannot open it. Check the key and try again.",
    out_of_date: "What was found is older than what this device already saw, so it was not used. Try again later.",
    conflict: "What was found does not match your saved sheet. It was not used, and nothing was sent.",
    floor_table_full: "This device has saved as many recovery attempts as it can.",
  },
  foundHeading: "Your saved account was found",
  foundBody: "You can ask for your account back on this device. Your other devices will be asked to stop it if it was not you, and you will have to wait before it finishes unless one of them approves it.",
  evidence: {
    pinned: "Your saved sheet is enough for this device to finish on its own once the wait is over.",
    other: "To finish, this device needs one of your other devices to approve it, or the sheet you saved from one of your own devices.",
  },
  ask: "Ask for my account back",
  waitingHeading: "Waiting to get your account back",
  waitingBody: "Your request is out. Keep OM open so the wait and checks can finish.",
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
  vetoCheckIncomplete: "OM can't confirm that none of your other devices objected. Wait, or approve on another device of yours.",
  stop: "Stop asking",
  approval: {
    heading: "Do you still have another device?",
    body: "If one of your devices still works, it can approve this right away. On that device, open Settings, then Recovery, and choose to help another device. Then enter the link it shows.",
    linkLabel: "Link from your other device",
    linkHint: "It starts with om:recover-approve/. This is not a link to add a device.",
    join: "Continue",
    state: {
      waiting_for_controller: "Waiting for your other device. Compare the six digits with the ones it shows, then approve there.",
      receiving: "Your other device approved. Checking everything it sent.",
      done: "Approved and checked. Finishing now.",
      failed: "That did not work. Nothing changed, and your request is still out. Ask your other device for a new link.",
      expired: "That link ran out of time. Your request is still out. Ask your other device for a new link.",
    },
    codeLabel: "Check code",
    codeHint: "These six digits must match the ones on your other device.",
    parseError: "That does not look like a recovery link from your other device.",
  },
  ended: {
    vetoed: "One of your devices said this was not you, so it stopped. Nothing changed on this device.",
    stale: "Your account changed while you waited, so this request ended. Start over to ask again.",
    cancelled: "You stopped asking. Nothing changed on this device.",
  },
  startOver: "Start over",
  forgetAttempt: "Forget this attempt",
  forgetEffect: "This device will forget the recovery information it has already checked for this attempt.",
  outcome: joinCopy.outcome,
};

/** A new safety code from Settings > Recovery (ADR-0205). */
export const replaceRecoveryCopy = {
  action: "Make a new safety code",
  pausedBody: "OM has paused updates to your saved recovery information after a change to your main devices. Your current code still opens what was saved. Make a new one to start saving updates again.",
  body: "Your current code keeps working until the new one is active. Your old code then stops working on your devices and for contacts that have heard about the change.",
} as const;

/** A device that still works helps another device get the account back (ADR-0203). */
export const approveRecoveryCopy: ApproveRecoveryCopy = {
  action: "Help another device get the account back",
  heading: "Help another device get the account back",
  body: "Use this only if you lost your other devices and are setting up a new one. It shows a private link and a code. Never use it for someone else.",
  show: "Show the link and code",
  back: "Back",
  linkHeading: "Link for the new device",
  notInvitation: "This is not an invitation to chat and not a link to add a device.",
  waiting: "Waiting for the new device to use this link. It works for five minutes.",
  codeLabel: "Check code",
  codeHint: "Compare these six digits with the new device. Approve only if they match and you are the one setting it up.",
  confirm: "Yes, this is me",
  confirmNote: "Approving takes the account away from every old device, including this one.",
  decline: "No, stop this",
  state: {
    waiting_for_device: "Waiting for the new device.",
    awaiting_confirmation: "The new device is asking. Compare the digits.",
    approved: "Approved. The new device now has the account.",
    declined: "Stopped. Nothing was approved.",
    failed: "That did not work. Nothing was approved. Start again for a new link.",
    expired: "The link ran out of time. Start again for a new one.",
  },
  outcome: joinCopy.outcome,
};

export const onboardingCopy: OnboardingCopy = {
  ...onboardingBase,
  // "I already use OM" (deviation D24): offered only when this install can reach a delivery service for the linking ceremony.
  join: {
    choiceHeading: "How would you like to start?",
    startNew: "Start new",
    startNewHint: "Make a new OM account on this device.",
    useExisting: "I already use OM",
    useExistingHint: "Link this device to the account you already use on another device.",
    protectHeading: "Secure this device first",
    protectBody: "OM locks itself on this device before it joins your account.",
    protectAction: "Next: Secure this device",
    back: "Back",
    link: joinCopy,
    recover: {
      choice: "I lost my devices",
      hint: "Get your account back with the recovery key you saved.",
      protectHeading: "Secure this device first",
      protectBody: "OM locks itself on this device before it looks for your account.",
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
  privacy: "A notification only says New message. Your browser's push service (Google, Apple or Mozilla, depending on the browser) learns that this device was woken, and when, but never who wrote, what was said, or which chat. Your own Beacon sends the wake; OM has no server of its own. That is why this starts off and waits for your tap.",
  ios: "On iPhone and iPad (iOS 16.4 or later), add OM to your Home Screen first (Share, then Add to Home Screen) and open it from there. In a browser tab it is not available.",
  limit: "Your phone or browser decides when to wake OM, so a notification can come late or not at all, for example in power saving mode. Nothing is lost: opening OM always brings in everything waiting for you.",
  calls: "Calls ring only while OM is open, so open it to answer before the call ends.",
  loading: "Loading",
  loadFailed: "Notifications could not be loaded. Try again in a moment.",
  unavailable: {
    no_browser: "This browser cannot show notifications while OM is closed.",
    needs_install: "Add OM to your Home Screen first, then open it from there and come back here.",
    no_home: "Your Beacon does not offer notifications, so OM can only tell you about messages while it is open.",
    many_profiles: "Notifications work only while this device holds one profile, because one device has one notification address for all of them.",
  },
  failure: {
    denied: "Notifications are blocked for OM in this browser. Allow them in the browser or phone settings, then try again.",
    refused: "Your Beacon did not accept this device. Notifications stay off.",
    full: "Your Beacon already notifies as many devices as it can. Turn notifications off on another device first.",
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
    body: "Notifications let your browser's push service see when each one arrives. Maximum Privacy keeps that off. Turn them on only if being told matters more to you.",
    confirm: "Turn on anyway",
    keepOff: "Keep off",
  },
  paused: { body: "Maximum Privacy pauses new notification sign-ups. The ones you have can continue for up to 30 days unless you turn them off now.", keep: "Keep notifications on" },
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
  hint: "Turn a kind off and those chats stay quiet here, like a muted chat. You still see every message when you open OM",
  chats: "Chats",
  rooms: "Group chats",
} as const;

export const protectionCopy: ProtectionCopy = {
  heading: "Protection",
  intro: "All three levels use the same strong encryption. They differ in how careful OM is on this device.",
  scope: "Right now this changes one thing: whether OM asks you before a contact's account recovery finishes.",
  loading: "Loading protection",
  loadFailed: "Protection could not be loaded. Try again in a moment.",
  levelsLabel: "Protection levels",
  level: {
    recommended: { name: "Recommended", body: "Everyday protection. When a contact gets their account back on a new device, OM waits and then accepts it by itself." },
    hardened: { name: "Hardened", body: "Extra care. When a contact gets their account back on a new device, OM waits and then asks you to confirm it is really them." },
    maximum: { name: "Maximum Privacy", body: "The most careful choice. OM waits and then asks you to confirm it is really them, the same as Hardened." },
  },
  custom: "Your settings were changed one by one, so this shows as Custom. Pick a level to set them all together.",
  inUse: "In use",
  use: (name) => `Use ${name}`,
  cost: {
    hardened: "You will be asked each time a contact gets their account back.",
    maximum: "You will be asked each time a contact gets their account back.",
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
    pending: "Recovery is not finished yet. Save your safety code to finish it; until then, losing this device could mean losing this account.",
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
  reconnectionLimited: "With Maximum Privacy, reconnecting with your contacts after a recovery is limited. You may need to add them again.",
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
      history: ["This brings back past messages only. It does not change who controls your account."],
      provider: ["This reconnects your delivery service only. It does not change who controls your account."],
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
        "Whoever started it may have your safety code or passkey. OM will help you replace it.",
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
      body: (days) => `OM is waiting ${days} to be sure it is really them. Until then, anything from their new device stays on hold. Messages you write will be delivered once the new device is confirmed.`,
      check: (name) => `Check with ${name}`,
      checkDetail: (name) => `Call ${name} or meet them to be sure. Their other devices can stop this if it is not them.`,
      decline: "This isn't them",
      declineNote: (name) => `If you turn this down, your chat with ${name} stays as it is and nothing from the new device is opened. ${name} can ask again.`,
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
  hint: "Hold your camera steady in front of the QR code on your other device. Nothing is recorded or saved.",
  cameraFailed: "The camera could not start. You can type the link from your other device instead.",
} as const;

/** "Connect now" (ADR-0325): reading the code on the other person's screen. */
export const nearbyScannerCopy = {
  ...scannerCopy,
  hint: "Hold your camera steady in front of the code on their screen. Nothing is recorded or saved.",
  cameraFailed: "The camera could not start. You can paste their code instead.",
} as const;

export const recoveryScannerCopy = {
  ...scannerCopy,
  hint: "Hold your camera steady in front of the QR code on your other device. Nothing is recorded or saved.",
  cameraFailed: "The camera could not start. You can type the link from your other device instead.",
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
  readonly footer: { readonly prefix: string; readonly seedlife: string; readonly seedlifeUrl: string; readonly suffix: string};
}

/** Shown only on a copy of OM that someone else deployed (see src/official.ts); the official site never shows it. */
export interface CopyNoticeCopy { readonly text: string; readonly linkLabel: string; readonly url: string }

// The two fixed project links. Built from a scheme and a host so the "no hard-coded remote URL" lint, which protects
// provider endpoints, is not weakened for them; these are navigation links only, never fetched by the app.
/** The private report form named in the beta privacy notice (abuse and security reports). */
export const privateReportForm = https("github.com/lonunjie/om/security/advisories/new");

export const landingCopy: LandingCopy = {
  title: "OM (Oh Messenger) Beta: The messaging app you own",
  description: "OM is a fast, uncluttered, open-source messenger with strong end-to-end encryption, designed so that no single company, server, or app store is indispensable. Beta.",
  brand: "OM",
  beta: "Beta",
  headline: "The messaging app you own",
  lead: "OM is a fast, uncluttered, open-source messenger with strong end-to-end encryption, designed so that no single company, server, or app store is indispensable. It is simple enough for your grandma to use, with advanced controls for anyone who wants them.",
  buttons: ["Say hi"],
  taglines: ["Private chats with your people"],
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
    prefix: "OM is a ", seedlife: "SeedLife", seedlifeUrl: https("lonunjie.org"), suffix: " project.",
  },
};

export const copyNoticeCopy: CopyNoticeCopy = {
  text: "This is a self-hosted copy of OM. The official site is ",
  linkLabel: "om.lonunjie.org",
  url: https("om.lonunjie.org"),
};

export const homeCopy: HomeCopy = {
  heading: "How your messages travel",
  intro: "Your Beacon keeps each message, locked, until the other person's device picks it up. It can't read them.",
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
  changeWarning: "Both people in a chat need the same Beacon. Chats you already have may pause until the other person switches too.",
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
    body: (n) => `OM couldn't set up ${plural(n, "mailbox", "mailboxes")} on this Beacon because something else already uses ${n === 1 ? "it" : "them"}, so messages for ${n === 1 ? "that chat" : "those chats"} won't arrive. That can happen if the address got out before you first used it. Ask the other person to invite you again, or use a different Beacon.`,
    item: (reference) => `Reference ${reference}`,
  },
  back: "Back to settings",
  media: {
    heading: "Calls past the free allowance",
    intro: "Calls that can't connect directly between devices, and calls with more than 4 devices, go through your Beacon. It has a free allowance for them each month.",
    loading: "Checking this month's calls.",
    readFailed: "Couldn't check this month's calls right now.",
    retry: "Try again",
    used: (usedGb, budgetGb) => `${usedGb} GB of ${budgetGb} GB used this month.`,
    resets: (resetsAt) => `It starts again on ${new Date(resetsAt * 1000).toLocaleDateString("en", { month: "long", day: "numeric", timeZone: "UTC" })}.`,
    choiceLabel: "When the allowance is used up",
    end: "End large calls",
    endHint: "Calls that need the allowance end until next month. Nothing is billed. Calls that connect directly carry on.",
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
    listIntro: "OM can use more than one. If one stops working, your messages go through another, and the people you talk to switch by themselves.",
    role: { main: "Main", backup: "Backup", leaving: "Moving away" },
    sameAccount: "In the same account as your main Beacon, so it is not a real backup",
    add: {
      toggle: "Add a backup Beacon",
      intro: "A backup is a second Beacon of your own, set up the same way as the first. Your chats use both, so they keep working if the main one stops.",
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
      body: "First add the one you want to move to as a backup. Then move away from the one you are leaving. OM switches your chats to your other Beacon and keeps collecting from the old one for a while, so nothing sent to it in the meantime is lost.",
      needBackup: "You need a second Beacon to move to. Add a backup first.",
      action: "Move away from this one",
      retry: "Try moving again",
      confirmHeading: "Move away from this Beacon?",
      confirmBody: "Your chats switch to your other Beacon. OM keeps collecting messages from this one for a while, so none are lost.",
      confirmInvites: "Invitations you shared that nobody has accepted yet will stop working. Share a new one afterwards.",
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
  intro: "Keep a copy of your chats in a file of your own. If you lose this device, set up OM again and read your old chats from the file.",
  holds: {
    heading: "What is in a backup file",
    yes: "Your chats: who you talked to and every message, as they are on this device.",
    no: "Not your account, your keys or your safety code. A backup lets you read old chats; it cannot send as you. Channels are the exception: the file holds the keys of channels you made on this device. To talk to someone again after losing a device, ask for a new invite.",
    care: "Anyone who has the file and its password can read your chats and post in your channels, so keep both private. Nobody at OM can open the file or recover the password.",
  },
  save: {
    heading: "Save a backup file",
    password: "Choose a password",
    again: "Type it again",
    warning: "If you forget this password, nobody can open the file. OM never sees it and cannot reset it.",
    slow: "Making the file takes a few seconds, longer on an older phone.",
    action: "Save backup file",
    working: "Making your backup. This takes a few seconds.",
    done: (name: string) => `Saved ${name}. Keep a copy somewhere safe, like your cloud drive or a USB stick.`,
    nothing: "You have no chats to back up yet. Come back after your first conversation.",
    notSaved: "The file was not saved. Try again, or choose another place.",
  },
  restore: {
    heading: "Restore from a backup file",
    hint: "Read the chats in a backup file. They appear in your chat list as saved copies: you can read them but not reply, and OM cannot check that they are genuine.",
    file: "Choose the backup file",
    password: "Password for this file",
    action: "Restore chats",
    working: "Opening the backup. This takes a few seconds.",
    done: (chats: number, messages: number) => `Restored ${plural(chats, "chat", "chats")} with ${plural(messages, "message", "messages")}. They are in your chat list.`,
    nothingNew: "That backup had nothing new for this device.",
    already: (n: number) => `${plural(n, "chat", "chats")} already on this device ${n === 1 ? "was" : "were"} left as ${n === 1 ? "it is" : "they are"}.`,
  },
  errors: {
    not_a_backup: "That does not look like an OM backup file.",
    unsupported_version: "This backup comes from a newer version of OM. Update OM and try again.",
    unsupported_profile: "This backup comes from a newer version of OM. Update OM and try again.",
    unsupported_parameters: "This backup file cannot be opened by this version of OM.",
    truncated: "This file is incomplete. It may not have finished copying. Get the file again and try again.",
    malformed: "This file is damaged, so OM cannot open it. Nothing was restored.",
    wrong_password: "That password does not match this backup. Check it and try again.",
    tampered: "This file was changed or damaged after it was saved, so OM will not open it. Nothing was restored.",
    invalid_content: "This file is not a chat backup that OM can read. Nothing was restored.",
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
  guestWarning: "You have not finished setting up yet, so your chats exist only in this browser. If you delete this profile, or clear this browser\u2019s data, they are gone for good. Finish setting up first to keep them.",
  heading: "Delete this profile",
  intro: "This closes the profile for good. It can't be undone, and there is no way to get it back, even with your recovery key.",
  facts: [
    "The people you talked with are told it's closed and can't send to it any more. They keep their own copies of your conversations.",
    "Contacts who are offline right now find out when they next open OM, or when their messages fail.",
    "Your invitations and your address stop working, and what waits for you at your Beacon is removed.",
    "Your chats and keys are removed from this device. Save a backup file first if you want to keep a copy of your history.",
  ],
  /** Core can tell only people whose connection is finished. */
  unconnected: (n: number): string => `OM can't tell ${n === 1 ? "one person" : `${String(n)} people`}, because your secure connection with ${n === 1 ? "that person" : "them"} isn't finished. They find out when their messages fail.`,
  /** Added for this person's own Beacon and channels (ADR-0377 decision 3). */
  channels: (n: number): string => `${n === 1 ? "Your channel is" : `Your ${String(n)} channels are`} deleted from your Beacon with every post. People who follow ${n === 1 ? "it" : "them"} keep what their device already holds, and copies made elsewhere stay.`,
  devices: "Your other devices lose this profile and can't use your Beacon any more. A channel you made on one of them has to be deleted there first.",
  beaconMine: "Your Beacon stays in your Cloudflare account. OM asks you about it afterwards.",
  beaconGuests: (n: number): string => `${n === 1 ? "One person uses" : `${String(n)} people use`} your Beacon as ${n === 1 ? "a guest" : "guests"}. Nothing changes for them unless you remove the Beacon afterwards.`,
  beaconShared: "Another device of yours set up your Beacon, so OM can't tell from here who else uses it. It stays.",
  beaconInUse: "Your other profiles on this device go on using your Beacon.",
  understand: "I understand this can't be undone",
  action: "Delete this profile",
  failed: "The profile wasn't deleted. Nothing changed. Try again in a moment.",
  notHere: "This profile can't be deleted yet: more than one device controls it, closing it needs all of them, and OM can't gather that yet.",
  wiping: "The profile is closed",
  loading: "Loading",
  loadFailed: "This page couldn't load. Try again in a moment.",
} as const;

/** "Use my existing OM instead", for an invited person who made a new OM and has another (ADR-0377 decision 4): the same closing, then linking. */
export const useExistingCopy = {
  ask: "Already use OM on another device?",
  open: "Use my existing OM instead",
  heading: "Use your existing OM here",
  intro: "This closes the new OM you just made, then connects this device to the one you already have. Closing it can't be undone.",
  facts: [
    "Chats you began in the new OM don't move to the other one, and they are removed from this device.",
    "The people in those chats are told that this one is closed. To go on talking, invite them from your existing OM.",
    "Have your other device with you: it shows the code that connects this one.",
  ],
  understand: "I understand that these chats don't move",
  action: "Close the new OM and continue",
  back: "Keep the new one",
  /** Leaves the page that takes the other device's link, when an invitation is waiting. */
  toInvite: "Back to the invitation",
  failed: "The new OM wasn't closed. Nothing changed. Try again in a moment.",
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
    body: "The profile is closed, but OM could not reach everyone's Beacon to say so. If you don't wait, they find out only when their messages fail.",
    wait: "Keep trying",
    go: "Don't wait",
  },
  stuck: {
    heading: "Some things are still there",
    body: "OM can try again. If you remove the profile from this device now, the keys go with it, and OM can't delete these for you any more.",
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
  wipeFailed: "The profile is closed, but this device couldn't remove every copy. Reload OM to finish.",
} as const;

/** The page after the profile is gone: what is left, and "Remove my Beacon too" (ADR-0377 decision 3). Names Cloudflare, because the person acts there. */
export const leftBehindCopy = {
  heading: "Your profile is deleted",
  removedHeading: "Your Beacon is removed",
  still: "Your Beacon is still in your Cloudflare account, with what is stored on it.",
  checking: "Checking who else uses it",
  nobody: "No guest uses it now.",
  guests: (n: number): string => `${n === 1 ? "One person uses" : `${String(n)} people use`} it as ${n === 1 ? "a guest" : "guests"}. If you remove it, they lose their mailbox and the messages waiting there.`,
  guestsUnknown: "OM could not find out whether anyone else uses it. If someone does, they lose their mailbox and the messages waiting there.",
  remove: "Remove my Beacon too",
  keep: "Keep my Beacon",
  confirm: {
    heading: "Remove your Beacon for good",
    body: "Everything on it is deleted: messages not collected yet, channel pages and your recovery record. This can't be undone.",
    info: "What happens at Cloudflare",
    more: [
      "You sign in to Cloudflare first. While OM removes the Beacon, Cloudflare lets it manage every Worker (small online program) in your account, not only OM's. OM deletes only your Beacon and hands the permission back.",
      "The steps pass through OM's website for that minute. It keeps nothing.",
    ],
    calls: "The permission also covers everything Cloudflare calls Realtime in your account. OM deletes only what it made there for your Beacon's calls.",
    devices: "A device of yours that has not opened OM since may not have heard yet that the profile is closed.",
    yes: "Sign in and remove it",
    no: "Back",
  },
  opening: "Taking you to the sign-in page",
  removing: "Removing your Beacon, then checking that it is gone",
  failed: {
    declined: "You did not allow it on the sign-in page, so your Beacon is still there.",
    refused: "The sign-in turned OM down. That is a problem on our side, not yours. Your Beacon is still there.",
    expired: "That sign-in did not finish here, so your Beacon is still there. Sign in again.",
    sign_in: "The sign-in did not finish, so your Beacon is still there. Try again in a minute.",
    blocked: "You signed in, but OM could not reach Cloudflare from this browser. Your Beacon is still there.",
    wrong_account: "That is not the Cloudflare account your Beacon is in, so nothing was changed. Sign in to the other one.",
    unknown: "OM can't tell whether your Beacon is gone. Try again: OM looks first, and removes it only if it is still there.",
    still_there: "Cloudflare did not remove your Beacon. It is still there.",
    cannot_update: "OM did not set up this Beacon's address, so it can't remove it. It is still there.",
    start: "The sign-in page could not be opened, so your Beacon is still there.",
    deploy: "Cloudflare did not answer as expected, so your Beacon is still there. Try again in a minute.",
    // Never sent by a removal; worded because the reasons are one list.
    release: "Your Beacon is still there.",
    no_account: "Your Beacon is still there.",
    no_free_name: "Your Beacon is still there.",
    not_confirmed: "Your Beacon is still there.",
    same_account: "Your Beacon is still there.",
    calls_refused: "Your Beacon is still there.",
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
    copyHere: "This device could not remove every stored copy of the profile. Clear this site's data in your browser to finish.",
    untold: "Some people have not been told that the profile is closed. They find out when their messages fail.",
    friend: "Your friend's Beacon was not told that you left. Your place there ends by itself within 30 days.",
  },
  byHand: "You can remove a Beacon yourself in Cloudflare",
  byHandInfo: "How to remove a Beacon in Cloudflare",
  byHandSteps: (name: string | undefined): readonly string[] => [
    "Sign in at dash.cloudflare.com with the account the Beacon is in, and open Workers & Pages.",
    `Choose ${name ?? "the one the address starts with"}, open Settings, and press Delete at the end of the page.`,
    "Whoever uses that Beacon loses their mailbox there, and what is stored on it is gone for good.",
  ],
  done: "Done",
  back: "Back",
} as const;

export const helpCopy = {
  heading: "Get help",
  infoLabel: "More about reports",
  intro: "OM is in beta, so tell us what breaks and what you wish it did",
  public: "Reports and ideas go to GitHub, where they are public: anyone can read and answer them. A security problem goes through a private form instead.",
  privacy: "Never paste your messages, your safety code or your password into a report. A problem report starts with OM's version, its build and your browser and system filled in; you can change or delete them before you send. OM sends nothing itself.",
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
    intro: "This is everything in the log. It holds no names, messages, addresses or keys. It stays on this device unless you copy it.",
    header: (version: string, build: string, platform: string, installed: boolean | undefined): string =>
      `OM web ${version}, build ${build}, ${platform}${installed === true ? ", installed app" : installed === false ? ", browser tab" : ""}`,
    empty: "Nothing recorded yet",
    copy: "Copy log",
    clear: "Clear log",
    copied: "Copied. Paste it into your report",
    copyFailed: "Could not copy. Select the text instead",
    cleared: "The log is empty now",
  },
};

// Settings > Help and about > What OM is made of (ROADMAP, operator 2026-12-21). Plain words, no security claims; the beta line stays.
export const madeOfCopy = {
  title: "What OM is made of",
  hint: "The app, your Beacon and your keys, in plain words",
  intro: "OM has three pieces. There is no company in the middle: OM has no server of its own.",
  parts: [
    {
      heading: "The app",
      body: [
        "What you are looking at now. It runs on your phone or computer, in a browser or from its own icon.",
        "Your messages are locked on your device before they leave it, and only the people in the chat can open them.",
        "Its code is open, so anyone can read it and help make it better.",
      ],
    },
    {
      heading: "Your Beacon",
      body: [
        "A small online service that carries your messages between devices. It holds each one, still locked, until the other device collects it.",
        "It cannot read your messages. Usually it runs on a free account that you own. Until you set up your own, you use the Beacon of the person who invited you.",
        "Your Beacon page shows what it can and cannot see.",
      ],
    },
    {
      heading: "Your keys",
      body: [
        "Keys are what lock and unlock your messages. They are made on your device, and the people who make OM never get a copy.",
        "If you lose every device, recovery (with your passkey or your recovery key) gets your account back, and a backup file brings back your chats. Keep them somewhere safe.",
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
  more: ["OM grows when people bring their own people. Money helps too, but it matters less than you think.", "Nothing here posts or sends anything until you press a button, and you can change every word first."],
  invite: { title: "Invite someone", hint: "Send your own invite link to someone you want to talk to" },
  post: {
    title: "Tell more people about OM",
    hint: "A message for your feed or a group, with a link to OM's site",
    label: "Your message",
    noGuestPass: "This links to OM's site, not to your own invite, so strangers cannot use your guest places.",
    shuffle: "Another wording",
    share: "Share",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Could not copy. Select the text instead",
    shareFailed: "Could not open sharing. Copy the message instead",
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
  failed: "Could not read how this device is locked.",
  warning: "Anyone who can use this browser can read your chats.",
  modes: {
    none: { title: "Not locked on this device", body: "OM opens by itself, without asking for a fingerprint, a code or a password." },
    device: { title: "Locked by this device", body: "OM asks for your fingerprint, face or device code each time you open it." },
    "device-shared": { title: "Locked by your passkey", body: "OM asks for your passkey each time you open it. The company or app that keeps your passkey copies it between your devices, so anyone who can sign in there could open your chats." },
    password: { title: "Locked by your password", body: "OM asks for your password each time you open it." },
  },
  changeHeading: "Change how OM opens",
  actions: {
    addPassword: { title: "Add a password", hint: "OM asks for it each time it opens" },
    changePassword: { title: "Change password", hint: "Pick a new one; you need the current one" },
    removePassword: { title: "Remove password", hint: "Keep the device prompt, drop the password" },
    devicePrompt: { title: "Use this device's fingerprint, face or code", hint: "Uses a passkey kept by this device" },
    stop: { title: "Stop locking on this device", hint: "OM will open without asking" },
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
    body: "Your browser will ask you to confirm twice: once to make the passkey, once to check it.",
    start: "Continue",
    waiting: "Confirm on this device.",
    cancel: "Cancel",
    unavailable: "This browser could not use a device prompt, so nothing changed.",
  },
  stop: {
    heading: "Stop locking on this device?",
    warning: "Anyone who can use this browser, or copy its data, can read your chats. Only do this on a device that only you use.",
    confirm: "Stop locking",
    cancel: "Keep locking",
  },
  done: "Saved",
  idle: {
    heading: "Lock when away",
    hint: "OM locks itself and asks again after you have not touched it for a while.",
    never: "Only when I close OM",
    after: (minutes: number) => (minutes === 60 ? "After 1 hour" : minutes === 1 ? "After 1 minute" : `After ${String(minutes)} minutes`),
    needsLock: "Add a password or use this device's prompt first. A device that opens by itself has nothing to lock.",
    now: "Lock now",
  },
} as const;

/** Settings > Display: how OM looks on this device. */
export const displayCopy = {
  heading: "Appearance",
  hint: "These choices apply to OM in this browser only.",
  appearance: { heading: "Light or dark", auto: "Match this device", light: "Light", dark: "Dark" },
  textSize: { heading: "Text size", hint: "Bigger text also makes the space around it bigger.", default: "Standard", large: "Large", larger: "Larger", largest: "Largest" },
  density: { heading: "Spacing", hint: "Compact fits more on the screen. Buttons stay easy to tap.", comfortable: "Comfortable", compact: "Compact" },
  motion: { heading: "Motion", system: "Match this device", reduced: "Less motion" },
  wallpaper: { heading: "Chat wallpaper", none: "None", blue: "Plain blue", grey: "Plain grey", dots: "Dots", stripes: "Stripes" },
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
  mutedForOtherDevice: "Your microphone is off here because your other device is already in this call. Unmute it if you want to talk from this one.",
  preparing: "Getting your call ready…",
  tooMany: "This call is too big for everyone to connect directly, so some can’t be reached.",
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
    noRelay: "Your connection doesn’t offer a private route for people who aren’t your contacts.",
    noForwarder: "This call is too big to join privately: none of your contacts in it is carrying it.",
    allowance: "The person carrying this call has used up their calling allowance for this month.",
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
  noDirect: "Your protection settings need a private route for calls. This connection doesn’t offer one.",
  missed: "Missed call",
  missedSeveral: "Missed calls",
  time: (ms: number) => conversationCopy.view.formatTime(ms),
  errors: {
    unsupported: "This browser can’t make protected calls.",
    privacy: "Your protection settings need a private route for calls. This connection doesn’t offer one.",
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

export const expressiveCopy: ExpressiveCopy = {
  picker: "Stickers",
  reactions: "Custom reactions",
  close: "Close",
  loading: "Loading…",
  loadFailed: "Sticker packs couldn’t be loaded. Try again.",
  empty: "No stickers on this device yet. Add a sticker pack from a file, or open one someone sends you.",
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
    shared_blob_linkage: "If you reuse this upload, your storage service and people who receive it in more than one chat can link those chats.",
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
  removeEffect: "The pack will leave your picker on this device. Items already sent stay in the conversation.",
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
  perDevice: "Sticker packs, favourites and recent items are kept on this device.",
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
      "The bridge can read all content shared while it is a member. Export limits only control what it can send to the other network.",
    remove:
      "Once removal is complete, the bridge loses access to new messages and future sharing stops. The bridge and the other network may keep copies they already received.",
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
      `Use at least ${String(min)} characters. A few unrelated words are easy to remember and hard to guess. If you lose the passphrase, nobody can open this archive, not even OM.`,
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
      "Write it down, print it or keep it in your password manager. It opens this archive without the passphrase, so keep it as safe as the archive. OM can’t show it to you again.",
    recoveryKeyCopy: "Copy recovery key",
    recoveryKeyCopied:
      "Copied. Paste it into your password manager now.",
    recoveryKeyCopiedOpen:
      "Copied. Other apps on this device may be able to read what you copy, so paste the key into your password manager now, then clear your clipboard.",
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
      "Save a new copy in the newest format, so newer versions of OM keep opening it. Your original file isn’t changed or deleted.",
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
      "This service can read only what you choose to share when you use it.",
    full_room_member:
      "This service can read everything in the group while it is a member.",
    local_personal:
      "This service runs on your device. Reading content and sending it off this device need separate permission.",
  },
  requested: "Requested permissions",
  granted: "Granted permissions",
  noCapabilities: "None",
  access: "What can this service read?",
  noRead: "This service has no read access here.",
  localRead: "This service can read the following on this device.",
  noLocalRead: "This service has no permission to read content on this device.",
  triggerClasses: "Events that trigger the service",
  noTriggerFilter: "No trigger filter",
  eventClass: bridgeCopy.eventClass,
  triggerFilter:
    "The trigger filter only limits when the service acts. It can still read everything in the group.",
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
    "This invocation runs on this device. It sends no selected content to a remote service.",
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
      "The conversation’s rules block the service from sending data off this device.",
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
  changeUnknown: "Couldn’t confirm what happened. Check for an update before taking another action.",
  refresh: "Check for updates",
  close: "Close",
  outcome: {
    Committed: "Your change is confirmed.",
    PendingAuthorization: "Waiting for approval.",
    PendingNetwork: "Waiting for a connection.",
    PendingReconciliation: "Still checking what happened.",
  },
  rejected: {
    invalid: "This action couldn’t be completed with the details provided.",
    unsupported: "This action needs a newer version of the app.",
    unauthorized: "You don’t have permission to do this here.",
    revoked: "This invitation or permission was withdrawn.",
    expired: "This invitation or request has expired.",
    stale_state: "The latest information is needed before this can continue.",
    conflict: "Conflicting changes need to be resolved first.",
    policy_denied: "The rules here don’t allow this action.",
    quota: "There’s no room for this change right now.",
    rate_limited: "Too many requests. Check again later.",
    integrity_failure: "The information needed for this action couldn’t be verified.",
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
      orphaned: "Changes that need approval are paused. No one with that authority is available.",
      conflict: "Changes that need approval are paused while conflicting decisions are unresolved.",
    },
    recovery: "People can continue activities that don’t need that approval.",
    fork: "If the people who can approve changes can’t resolve this, members can start a separate successor and share where to go. Joining the successor is a separate choice.",
    openSuccessor: (name) => createElement(Fragment, null, "Open successor ", name),
  },
  room: {
    mode: { chat: "Group chat", forum: "Forum group", announcement: "Announcement group" },
    forum: "Discussions are organized by topic. Topics share this group’s membership.",
    announcement: "This group is for announcements. Check your permissions to see what you can do here.",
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
    followBoundary: "Following saves this feed for you. It doesn’t create a membership.",
    discussion: "Discussion group",
    discussionBoundary: "The discussion group handles its own membership and permissions.",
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
  changeUnknown: "OM couldn’t confirm what happened. Check the current settings before trying again.",
  refresh: "Check again",
  close: "Close",
  empty: "This plugin isn’t installed.",
  publisher: "Publisher",
  version: "Version",
  requested: "Requested permissions",
  granted: "Granted",
  disabled: "Disabled",
  approvalRequired: "This permission stays off until you approve it.",
  beyondCeiling: "This permission doesn’t carry over from the previous version. It stays off until you approve it separately.",
  noCapabilities: "No permissions requested.",
  requestedOrigins: "Requested websites",
  readDoesNotAllowEgress: "Reading does not allow sending data off this device. Access to websites and access to other services each need separate permission.",
  tainted: "This plugin has read chat content.",
  egress: {
    blocked: "OM is blocking this plugin from sending data off this device.",
    policy_authorized: "This chat’s settings allow this plugin to send data off this device.",
    one_shot_selected: "OM allowed one share of the content you selected, to the destination you confirmed.",
    export_authorized: "This chat has separately approved ongoing sharing outside this device.",
  },
  conversationPolicy: {
    one_to_one: "Sharing outside this device needs both people’s permission in this chat, except when you choose what to share and confirm it once.",
    room: "Sharing outside this device needs permission in this chat’s settings, except when you choose what to share and confirm it once.",
  },
  runtime: {
    active: "Installed on this device",
    isolation_unavailable: "Content plugins are off here. This platform can’t run them separately from OM.",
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
    confirm_send: "Review who will receive this message and exactly what will be sent. You confirm every send.",
    revoke: "This ends the plugin’s current permissions. Data already shared may still be held by its recipients.",
    remove: "This removes the plugin from this device and ends its access here. Data already shared may still be held by its recipients.",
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
    2: "The plugin asked for a permission this version of OM doesn’t recognize.",
    3: "The plugin hasn’t been given this permission.",
    4: "The plugin’s permission has expired.",
    5: "OM blocked the plugin from sending chat content off this device under the current sharing rules.",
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
  name_shape: "A name cannot start or end with a dot, dash or underscore, or have two in a row.",
  mixed_script: "That name mixes letters from different alphabets, which is how look-alike names are made.",
  domain_shape: "The part after @ is not a web address.",
  domain_not_ascii: "The part after @ has to be written in plain letters (for example xn--... for other alphabets).",
};
export const discoveryCopy: DiscoveryCopy = {
  find: {
    heading: "Find someone by their address",
    label: "Their address",
    placeholder: "name@example.org",
    privacy: "The site after the @ sees your internet address, not who you are in OM. The person hears nothing until you send a request.",
    search: "Look up",
    searching: "Looking up…",
    invalid: ADDRESS_INVALID,
    notFound: "No one has that address.",
    unreachable: "That address could not be reached. Check it, or try again later.",
    ownAddress: "That is your own address.",
    failed: "That did not work. Try again.",
    resultLabel: "Who answered",
    labelNote: "This is the name they gave themselves. OM has not checked it.",
    keyChanged: "This address answered with a different key than last time. If you did not expect that, check with them another way before you write.",
    looksLike: (a) => `This looks like ${a}, which you wrote to before, but it is a different address.`,
    send: "Send request",
    sent: "Request sent. They will see it when they next open OM.",
    queued: "Request saved. It will be sent when you are back online.",
    rejected: { conflict: "You already asked this person.", expired: "That lookup is too old. Look the address up again.", not_found: "That lookup is gone. Look the address up again." },
  },
  mine: {
    heading: "Your address",
    body: "Anyone who knows your address can ask to talk to you. You decide whether to accept each request. You can take it down at any time.",
    nameLabel: "Pick a name",
    publish: "Publish address",
    addressLabel: "Your address",
    copy: "Copy",
    copied: "Copied.",
    copyFailed: "Could not copy. Select the address and copy it yourself.",
    wellKnownHelp: (d) => `For this address to work, ${d} has to serve this text at /.well-known/om:`,
    unpublish: "Take down",
    unpublishConfirm: "Take down for good",
    queued: "Saved on this device. It will go out when you are back online.",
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
  groupHeading: "You\u2019re invited to a group. Set up first, then ask to join",
  nameLabel: "Your name",
  namePlaceholder: "Your name",
  nameMissing: "Type the name your friend should see.",
  nameTooLong: (max: number): string => `Please use at most ${String(max)} characters.`,
  join: "Join",
  infoLabel: "What can they see?",
  info: [
    "Until you finish setting up, your messages travel through your friend\u2019s own delivery service. It can see who talks to whom and when, never what you write.",
    "Finishing takes a minute and moves everything to your own.",
  ],
  otherDevice: "Already use OM on another device?",
  useExisting: "Use my existing OM",
  joiningLabel: "Joining",
  joiningLines: (name: string | null): readonly string[] => [name === null ? "Saying hi" : `Saying hi to ${name}`, "Making your keys", "Almost there"],
  full: (name: string | null): string => `This invite can\u2019t take a new person right now. Ask ${name ?? "your friend"} for a new one.`,
  normalSetup: "Set up on my own instead",
  failed: "That didn\u2019t work. Check your connection and try again.",
  retry: "Try again",
} as const;

/** "What is a Beacon?" under the setup heading, for everyone who reaches setup (ADR-0376). Plain enough for a child, and true. */
export const beaconExplainerCopy: BeaconExplainerCopy = {
  open: "What is a Beacon?",
  heading: "What is a Beacon?",
  close: "Close",
  picture: "Your own mailbox, with your key",
  lines: [
    "Phones are not always on. When a friend writes, something has to hold the letter until you pick it up. That is your Beacon.",
    "Think of a mailbox. With many apps, everyone\u2019s mail goes through one company\u2019s post office. With OM, you get your own mailbox.",
    "Friends drop locked letters in it, and only your devices have the key.",
    "It sits in your own free Cloudflare account. It is yours. We do not own it, and we have no key to your letters.",
    "Cloudflare runs it, so it can see when letters come and go, how big they are and where from, and may work out who writes to whom. It cannot read them.",
  ],
  link: "How OM works",
  url: https("github.com/lonunjie/om/blob/main/docs/HOW_OM_WORKS.md"),
  opensNewTab: "(opens in a new tab)",
};

/** The gentle bar a guest sees after an hour, and what replaces the writing box after a day (reading always works). */
export const guestCopy = {
  bar: "Finish setting up. It takes a minute",
  waits: "Sending waits until you finish setting up. You can still read everything.",
  /** The inviter's service said this guest place ends (R-266). `date` is the day new messages stop reaching this person. */
  closing: (date: string): string => `Finish setting up by ${date}. After that, new messages can\u2019t reach you.`,
  closed: "New messages can\u2019t reach you until you finish setting up. You can still read everything.",
  start: "Continue with Google or Apple",
  later: "Not now",
} as const;

/** Settings > Message delivery: the people using your Beacon as a first home (ADR-0354). A Beacon knows no names. */
export const guestsListCopy = {
  heading: "People using your Beacon",
  intro: "Friends you invited chat here first, until they set up their own. Your Beacon sees who talks to whom and when, never what.",
  none: "Nobody right now.",
  loadFailed: "Could not ask your Beacon. Try again in a moment.",
  joined: (when: string): string => `Joined ${when}`,
  state: { live: "Using it now", removed: "Removed", expired: "Ended by itself" },
  remove: "Remove",
  removeLabel: (when: string): string => `Remove the guest who joined ${when}`,
  removeNote: "They can still read what is already there. They just cannot start anything new here.",
  removeFailed: "That did not work. Try again.",
} as const;

/** The one early ask for notifications in first run (ADR-UIUX-0019 amendment): one big button, asked again at most once a week. */
export const alertsAskCopy = {
  heading: "Know when someone writes",
  ask: "Turn on notifications to hear about new messages, even when OM is closed",
  yes: "Turn on notifications",
  no: "Not now",
  install: "To get notifications on this iPhone or iPad, add OM to your Home Screen (Share, then Add to Home Screen)",
  gotIt: "Got it",
  label: "Notifications",
} as const;

/** OM's alerts at the top of the chat list (ADR-0359). One line each and no full stop; the rest sits behind the info button. */
export const systemAlertsCopy = {
  label: "From OM",
  more: "More about this",
  later: "Not now",
  joinLine: (n: number, group: string) => (n === 1 ? `Someone is waiting to join ${group}` : `${String(n)} people are waiting to join your groups`),
  joinMore: "They accepted an invitation to a group where an admin lets each new person in.",
  joinDeviceLine: (group: string) => `A new device is waiting to join ${group}`,
  joinDeviceMore: "Someone in the group wants to use it on another device. In this group, an admin approves each new device.",
  joinAction: "Review",
  updateLine: "Beacon update is ready",
  updateAction: "Update",
  repairLine: "Your Beacon isn't answering",
  repairAction: "Repair",
  busyLine: "Your Beacon is unusually busy",
  busyBody: "Today's free use is going much faster than would last the whole day. OM can't tell whether this is your own chats or unwanted requests. If it keeps happening, you can move to a different Beacon. Moving doesn't give back what was used today.",
  busyWait: (resetsAt: number) => `If it runs out, new messages wait on the sender's phone until ${new Date(resetsAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, then arrive by themselves.`,
  busyAction: "Move",
  busyBlock: "Someone you block before you add the new Beacon isn't sent its address. If you already added it, they may have it. Block them on each of your devices, and remove them from groups you share or leave those groups.",
  spentLine: "Today's free use has probably run out",
  spentBody: (resetsAt: number) => `Your Beacon isn't answering, and it was nearly through its free day when OM last heard from it. It starts again at ${new Date(resetsAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Messages you send wait on this device until then.`,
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
  nearBody: (resetsAt) => `It starts again at ${freeUseClock(resetsAt)}. If it runs low before then, photos and files wait first, then new messages.`,
  uploadsTitle: "Photos and files are waiting",
  uploadsBody: (resetsAt) => `Your Beacon holds new photos and files until ${freeUseClock(resetsAt)}, so messages keep arriving. Messages already here are safe.`,
  fullTitle: "New messages are waiting",
  fullBody: (resetsAt) => `New messages and contact requests to you and your guests wait on the sender's phone until ${freeUseClock(resetsAt)}, then arrive by themselves. You can still read everything already here.`,
  storedNearTitle: "Your Beacon is nearly out of space",
  storedNearBody: "New photos and files wait until there is room. Messages keep arriving. Open OM on your devices to collect what is waiting.",
  storedFullTitle: "Your Beacon is out of space",
  storedFullBody: "New messages wait on the sender's phone until there is room. Open OM on your devices to collect what is waiting.",
};

const setupSignIn = onboardingCopy.relay.cloudflare.signIn;
/**
 * Settings > Your Beacon: the update card (ADR-0358). It reuses the setup sign-in's words where they stay true, and keeps the
 * account-wide permission and the pass-through line behind the info button (ADR-0130 rule 2, ADR-0353 decision 8).
 */
export const beaconUpdateCopy: BeaconUpdateCopy = {
  heading: "A new version is ready",
  body: "Your chats, contacts and settings stay as they are.",
  done: "Your Beacon is up to date",
  signIn: {
    ...setupSignIn,
    heading: "Update your Beacon",
    start: "Update your Beacon",
    line: "Sign in once. It takes a minute",
    intro: "OM checks that the new version is signed, then puts it in place of the old one in your own Cloudflare account. Your Beacon may pause for a few seconds. The signature shows the version comes from OM. Nobody independent has checked it yet.",
    permission: "While it updates, Cloudflare lets OM manage every Worker (small online program) in your account, not only OM's. OM changes only your Beacon, and hands the permission back when it is done. Cloudflare only lets OM's own website talk to it, so the update passes through OM's website for that minute. It keeps nothing.",
    account: "Sign in with the same account you used to set up your Beacon.",
    steps: { ...setupSignIn.steps, deploying: "Updating your Beacon. This part takes a minute", checking: "Checking that it works" },
    notAnswering: "OM sent the update, but your Beacon has not confirmed it yet. This can take a minute or two. Wait a little, then press Check again.",
    failed: {
      ...setupSignIn.failed,
      declined: "You did not allow it on the sign-in page, so nothing was changed. Your Beacon keeps working as it is.",
      refused: "The sign-in turned OM down. That is a problem on our side, not yours. Your Beacon keeps working as it is.",
      sign_in: "The sign-in did not finish, so nothing was changed. Try again in a minute.",
      blocked: "You signed in, but OM could not finish from this browser, so nothing was changed. Your Beacon keeps working as it is.",
      release: "OM could not check that the new version is signed, so nothing was changed. Try again later.",
      no_account: "That sign-in did not show your Beacon's account. Sign in with the one you used to set it up.",
      cannot_update: "Your Beacon can't be updated from here right now, so nothing was changed. It keeps working as it is.",
      deploy: "The update did not finish. Your Beacon keeps working as it is. Try again in a minute.",
    },
  },
};

/** Settings > Your Beacon while an up-to-date Beacon has no help for calls (ADR-0381). */
export const beaconCallsCopy: BeaconUpdateCopy = {
  heading: "Help for calls",
  body: "Your Beacon can carry group calls with more than 4 devices, and help calls connect on more networks. It uses your own free Cloudflare account.",
  done: "Help for calls is on",
  signIn: {
    ...beaconUpdateCopy.signIn,
    heading: "Turn on help for calls",
    start: "Turn on help for calls",
    intro: "OM makes two things in your own Cloudflare account, one that carries group calls and one that helps calls connect, and puts their keys on your Beacon. The keys pass through OM's website on the way, which keeps nothing. In a direct call, a Cloudflare server tells your device its internet address, so Cloudflare sees that address and when you call. Your Beacon may pause for a few seconds.",
    permission: beaconUpdateCopy.signIn.permission.replace("While it updates", "While it does this").replace("so the update passes", "so this passes"),
    steps: { ...beaconUpdateCopy.signIn.steps, deploying: "Turning on help for calls. This part takes a minute" },
    notAnswering: "OM turned it on, but your Beacon has not confirmed it yet. This can take a minute or two. Wait a little, then press Check again.",
    failed: {
      ...beaconUpdateCopy.signIn.failed,
      cannot_update: "This can't be turned on from here right now, so nothing was changed. Your Beacon keeps working as it is.",
      deploy: "This did not finish. Your Beacon keeps working as it is. Try again in a minute.",
    },
  },
};

/** When the free daily allowance starts again (midnight UTC), on this device's clock. */
const freeUseRestart = freeUseClock((Math.floor(Date.now() / 86_400_000) + 1) * 86_400);
/** Settings > Your Beacon while the Beacon gives no answer (ADR-0358 amendment). OM cannot tell why, so the words name the causes a repair does not fix. */
export const beaconRepairCopy: BeaconUpdateCopy = {
  heading: "Your Beacon isn't answering",
  body: `It may come back by itself. If today's free use ran out, it starts again at ${freeUseRestart} and a repair won't help. If it has been down for a while, OM can put its newest version in place. Your chats, contacts and settings stay as they are.`,
  done: "Your Beacon is working again",
  signIn: {
    ...beaconUpdateCopy.signIn,
    heading: "Repair your Beacon",
    start: "Repair your Beacon",
    intro: "OM checks that its newest version is signed, then puts it in place of the one in your own Cloudflare account. The signature shows the version comes from OM. Nobody independent has checked it yet.",
    permission: beaconUpdateCopy.signIn.permission.replace("While it updates", "While it repairs").replace("so the update passes", "so the repair passes"),
    steps: { ...beaconUpdateCopy.signIn.steps, deploying: "Repairing your Beacon. This part takes a minute" },
    notAnswering: `OM sent its newest version, but your Beacon still isn't answering. Wait a minute or two, then press Check again. If today's free use ran out, it starts again at ${freeUseRestart}.`,
    failed: {
      ...beaconUpdateCopy.signIn.failed,
      declined: "You did not allow it on the sign-in page, so nothing was changed.",
      refused: "The sign-in turned OM down. That is a problem on our side, not yours. Nothing was changed.",
      blocked: "You signed in, but OM could not finish from this browser, so nothing was changed.",
      cannot_update: "OM can't repair this Beacon safely, so nothing was changed. It may have been removed from that account, or it may already have a newer version than OM can offer right now.",
      deploy: "The repair did not finish. Try again in a minute.",
    },
  },
};

/**
 * iPhone and iPad in a browser tab, before setup (ADR-UIUX-0020): the browser and the Home Screen app keep separate data, so setup
 * belongs in the Home Screen app. One-line text has no full stop; the reason sits behind the info button (operator, 2026-12-19 and -21).
 */
export const homeScreenFirstCopy: HomeScreenFirstCopy = {
  heading: "Add OM to your Home Screen first",
  steps: ["Tap Share", "Choose Add to Home Screen", "Open OM from your Home Screen"],
  why: [
    "On iPhone and iPad, OM in your browser and OM on your Home Screen keep separate chats. If you set up here, the Home Screen app starts empty.",
    "Notifications only work from the Home Screen app, so set up there and everything stays in one place.",
    "Can't find Share? In Safari it's the square with an arrow, at the bottom or top of the screen. In other browsers it may sit in the menu.",
  ],
  whyLabel: "Why the Home Screen",
  continueAnyway: "Continue in the browser anyway",
};

/** An Android browser tab, before setup (ADR-UIUX-0022). Both ways keep the same chats there, so it is an offer, not a warning. */
export const androidHomeScreenCopy: HomeScreenFirstCopy = {
  heading: "Add OM to your Home Screen",
  steps: ["Tap the \u22ee menu", "Choose Add to Home screen or Install app", "Open OM from your Home Screen"],
  why: [
    "It opens full screen, like any other app, and is one tap away.",
    "You can do this later too. On Android, your chats are the same either way.",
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
  title: "Finish in the OM app",
  body: "You signed in from the OM app, but your phone opened this page in the browser. Go back to the app to finish the setup.",
  open: "Open the OM app",
};

/** Inside the Android app OM listens to the person's Beacon itself, with no push service (ADR-0364). */
export const appAlertsCopy: AlertsCopy = {
  ...alertsCopy,
  privacy: "A notification only says New message. No Google or other push service is involved: the app stays connected to your Beacon and keeps what it needs for that in memory, not on disk. Your Beacon sees that this device is connected, and when.",
  limit: "This uses some battery. Alerts can come late or not at all while the phone saves power, and stop when the phone restarts until you open OM again. Nothing is lost: opening OM always brings in everything waiting for you.",
};
export const appAlertsAsk = "Turn on notifications to hear about new messages. This uses some battery";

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
      "The link points to the same delivery service your contacts already know, so people may work out that the channel is yours",
      "Only this device can post",
    ],
  },
  open: {
    label: "Channel link",
    submit: "Open",
    working: "Opening",
    follow: "Follow",
    following: "Following",
    privacy: "Following checks for new posts. The service that holds this channel sees your network address and the time of each check",
    noAlerts: "You get no alerts for channels while OM is closed",
    latest: "Latest posts",
  },
  page: {
    back: "Back to chats",
    log: "Posts",
    share: "Share channel",
    about: "About this channel",
    emptyOwn: "Nothing posted yet. Posts are public: anyone with the link can read them, and copies may remain after you take one back",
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
    body: "It shows as taken back. People who already saw it may keep copies",
    confirm: "Take back post",
  },
  about: {
    unfollow: "Unfollow",
    remove: "Delete channel",
  },
  remove: {
    title: "Delete this channel?",
    body: "The channel and its posts are removed for new readers. People who already read them may keep copies. This cannot be undone",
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
  },
  /** For the Create sheet, where `invalid` is about what was typed. */
  invalidName: "Give the channel a name",
};
export type ChannelsCopy = typeof channelsCopy;
