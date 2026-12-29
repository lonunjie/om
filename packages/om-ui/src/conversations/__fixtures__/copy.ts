import type { RejectReason, SecurityNoticeCode, UserActionCode } from "@om/platform-api";
import type { ConversationCopy } from "../copy";

const REASONS: readonly RejectReason[] = ["invalid", "unsupported", "unauthorized", "revoked", "expired", "stale_state", "conflict", "policy_denied", "quota", "too_large", "peer_recovering", "beacon_too_old", "not_beacon_owner", "rate_limited", "integrity_failure", "unavailable", "not_found"];
const NOTICES: readonly SecurityNoticeCode[] = ["safety_number_changed", "device_added", "unverified_contact", "session_reset", "integrity_failure", "message_not_recovered"];
const ACTIONS: readonly UserActionCode[] = ["authorize_with_device", "confirm_security_change", "reauthenticate", "update_client"];
const rec = <K extends string>(keys: readonly K[], f: (k: K) => string): Readonly<Record<K, string>> => Object.fromEntries(keys.map((k) => [k, f(k)])) as Record<K, string>;

export const testCopy: ConversationCopy = {
  list: { label: "Conversations", empty: "No conversations", noActivity: "No activity", joinedByInvite: "Joined with your invite", unread: (n) => `${String(n)} unread`, you: "You:", draft: "Draft:", securityNotice: "Security notice", muted: "Muted", pinned: "Pinned", markedUnread: "Marked as unread", mentioned: "You were mentioned", actions: { close: "Close", pin: "Pin", unpin: "Unpin", markUnread: "Mark as unread", markRead: "Mark as read", folders: "Folders", block: "Block", unblock: "Unblock" }, showArchived: (n) => `Archived (${String(n)})`, archivedLabel: "Archived chats", hideArchived: "Back to chats" },
  view: { day: (ms) => `day${String(ms)}`, unread: "Unread messages", jump: { newest: "Newest message", fresh: "New messages" }, label: "Messages", empty: "No messages", loadFailed: "Could not load", incoming: "Received:", outgoing: "Sent:", retry: "Retry sending", back: "Back to conversations", formatTime: (ms) => `t${String(ms)}`, notHere: "Not on this device", byAgent: "AI agent" },
  reply: {
    action: "Reply", replyingTo: (n) => `Replying to ${n}`, replyingToSelf: "Replying to yourself", cancel: "Cancel reply",
    inReplyTo: (n) => `In reply to ${n}`, inReplyToSelf: "In reply to you", unavailable: "Original message unavailable", attachment: "Attachment", jump: "Go to the original message",
  },
  change: {
    edit: "Edit", editLabel: "Edit message", save: "Save", cancel: "Cancel", edited: "Edited", editFailed: "The edit could not be sent.",
    delete: "Delete", deleteTitle: "Delete this message?", deleteForMe: "Delete for me", deleteForMeBody: "It goes from this device only. Others keep their copy.", clear: "Clear chat", clearTitle: "Clear this chat?", clearBody: "Every message here goes from this device only.", clearDone: "Chat cleared", clearFailed: "The chat could not be cleared.", deleteBody: "Delete for everyone removes it for everyone in this chat. Someone who already read it may still have a copy.",
    deleteConfirm: "Delete for everyone", deleteFailed: "The message could not be deleted.",
  },
  select: {
    action: "Select", open: "Select messages", message: (g) => `Select: ${g}`, count: (n) => `${String(n)} selected`, forward: "Forward", delete: "Delete for me",
    cancel: "Cancel", confirm: (n) => `Delete ${String(n)} messages from this device?`, failed: "The messages could not be deleted.",
  },
  forward: {
    action: "Forward", title: "Forward to", to: (n) => `Forward to ${n}`, none: "There is no other chat to forward to yet.", cancel: "Cancel", preparing: "Getting the files ready",
    done: (n) => `Forwarded to ${n}`, failed: "The message could not be forwarded.",
  },
  messageActions: { title: "Message options", close: "Close", copyText: "Copy text", copied: "Copied", copyFailed: "The message could not be copied.", keep: "Keep in my storage", kept: "Kept in your storage", keepFailed: "This file could not be kept." },
  react: {
    action: "React", picker: "Choose a reaction", list: "Reactions", set: (k) => `React with ${k}`,
    chip: (k, n, mine) => (mine ? `${k} ${String(n)}, including you. Remove your reaction` : `${k} ${String(n)}. Add yours`), failed: "The reaction could not be sent.",
  },
  joinedByInvite: (name) => `${name} joined with your invite. They chose that name`,
  lost: { line: (name) => `This chat can’t reach ${name} anymore. Send them a new invite to continue here.`, invite: "New invite" },
  closed: (name) => `${name} closed this profile.`,
  contact: {
    report: "Report this person", reportHint: "Nothing from your chat is sent.",
    open: (n) => `About ${n}`, title: (n) => `About ${n}`, close: "Close", theirName: "Their name", nicknameLabel: "Your name for them", allowCalls: "Allow calls", allowCallsFailed: "Couldn’t change this setting.",
    nearby: { label: "Find each other on the same Wi-Fi", hint: "When you are both on the same Wi-Fi, your devices can find each other and send straight across. They can tell when you are nearby. Off unless you turn it on, and only for this person.", on: "On for this person.", off: "Off.", notNow: "Not available right now.", platformUnavailable: "This device can’t do this.", partial: "This device may not find them every time.", failed: "Couldn’t change this setting.", connect: { open: "Connect now", intro: "Do this together, side by side. One of you shows a code and the other scans it. Then you swap.", showFirst: "Show my code", scanFirst: "Scan their code", showHint: "Ask them to tap “Scan their code” and point their camera at this.", showBack: "Now let them scan this code from your screen.", codeLabel: "Your code", copyCode: "Copy my code", copied: "Copied.", noCamera: "No camera? Copy your code and send it to them another way, then paste theirs below. The code only works for the two of you.", readTheirs: "Then read the code on their screen.", part: (n, total) => `Code ${String(n)} of ${String(total)}. Let them scan each one.`, nextPart: "Show the next code", gotPart: (have, total) => `Got ${String(have)} of ${String(total)}. Now scan the next code on their screen.`, scan: "Scan their code", pasteLabel: "Or paste their code", pasteUse: "Use this code", notACode: "That isn’t a code from OM. Check that you copied all of it.", waiting: "Connecting…", connected: "Connected. While you are both on this Wi-Fi, your messages go straight across.", wrongCode: "That code isn’t from them, or it’s old. Start again with the code on their screen now.", connection: "Couldn’t connect. Check that you are both on the same Wi-Fi, then try again.", notAllowed: "Turn on “Find each other on the same Wi-Fi” first.", tryAgain: "Try again", cancel: "Cancel", close: "Done" } },
    mute: { heading: "Mute", hint: "On this device only.", hours: "For 8 hours", week: "For a week", always: "Until I turn it back on", mutedUntil: (t) => `Muted until ${new Date(t).toISOString()}`, mutedAlways: "Muted until you turn it back on", unmute: "Unmute" },
    agents: { theirs: (name) => `${name}'s agent reads this chat`, theirsWrites: (name) => `${name}'s agent reads and writes here`, yours: "Your agent reads this chat", yoursWrites: "Your agent reads and writes here", theirsSends: (name) => `${name}'s agent sends here`, yoursSends: "Your agent sends here" },
    disappearing: { heading: "Disappearing messages", hint: "For both of you.", label: "Timer", off: "Off", after: (s) => `${s}s`, on: (s) => `Disappear after ${s}s`, changed: (s) => (s === 0 ? "From here, messages stay" : `From here, messages disappear after ${s}s`), failed: "Couldn't change the timer." },
    block: { heading: "Block", hint: "They aren't told.", block: "Block", prompt: "Block them?", confirm: "Block", cancel: "Keep", blockedNow: "You blocked them.", unblock: "Unblock", unblockHint: "Earlier messages don't come back.", failed: "Didn't go through." },
    organize: { heading: "Pin and unread", hint: "This device only.", pin: "Pin to top", unpin: "Unpin", markUnread: "Mark as unread", folders: "Folders" },
    archive: { heading: "Archive", hint: "On this device only.", archive: "Archive this chat", unarchive: "Unarchive", archivedNow: "Archived" },
    typing: { heading: "Typing", scope: "For all chats. Only on a direct connection.", sendLabel: "Let them see when I'm typing", sendHint: "They can see when you write.", showLabel: "Show when they're typing", showHint: "Shows a short hint.", maximumWarning: "This shares when you are active.", maximumConfirm: "Turn on anyway", keepOff: "Keep off", failed: "Couldn't change this." },
    nicknamePlaceholder: "A nickname only you see",
    nicknameHint: "Only you see this.", save: "Save", clear: "Remove nickname", saved: "Saved.", cleared: "Removed.", invalid: "That nickname could not be used.", failed: "Could not save.",
    verification: {
      open: "Verify account", hint: "Ask them in person or another trusted way for their account ID.", theirAccount: "Their account ID", ownAccount: "Your account ID",
      input: "Account ID they give you", check: "Check account ID", invalid: "Enter the full account ID.", match: "The account IDs match.", mismatch: "The account IDs differ.",
    },
  },
  delivery: {
    pending: "Sending", pendingNetwork: "Waiting for network", pendingReconciliation: "Confirming delivery", waitingForPeerRecovery: "Waiting for their new device", sent: "Sent", delivered: "Delivered", read: "Read",
    rejected: rec(REASONS, (r) => `Not sent: ${r}`),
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
    introduce: (n) => `Tell ${n} it is from you`, introduces: (n) => `${n} will see who shared this`, shareTo: "Share with",
    to: (n) => `Share with ${n}`,
    none: "There is no other chat to share with yet.",
    sent: (n) => `Shared with ${n}`,
    shareFailed: "The contact could not be shared.",
    setting: { heading: "Contact sharing", label: "Let contacts share my contact", hint: "A contact can pass your card to someone else, who can then send you a request. Turning this off stops every card already shared.", moreLabel: "About contact sharing", more: ["Off stops cards."], failed: "Could not change this." },
  },
  readReceipts: { heading: "Read receipts", label: "Send and see read receipts", hint: "Both ways or not at all.", moreLabel: "About read receipts", more: ["They see it too."], unavailable: "Off at this protection level.", failed: "Not changed." },
  presence: { online: "Online", lastSeen: (at) => `Last seen ${String(at)}`, setting: { heading: "Online and last seen", label: "Show when I am online", hint: "Both ways or not at all.", moreLabel: "About online", more: ["Your Beacon keeps the time."], unavailable: "Off at this protection level.", failed: "Not changed." } },
  typingNow: (n) => `${n} is typing`,
  composer: { label: "Message", placeholder: "Write a message", send: "Send", more: "More", moreClose: "Close", sendFailed: "Send failed", rejected: rec(REASONS, (r) => `Rejected: ${r}`), peerRecovering: (n) => `${n} is recovering`, needsAction: rec(ACTIONS, (a) => `Action: ${a}`) },
  relationship: { awaiting_acceptance: "Waiting for acceptance", accepted_unbound: "Not verified yet", establishing: "Establishing", restored: "Restored from a backup file" },
  pressure: { notice: "Many requests from strangers" },
  request: {
    heading: "Message request", unknownSender: "(not in your contacts)", hint: "Only accept if you know who this is.", unverified: "Unverified", accept: "Accept", ignore: "Ignore", block: "Block", added: "Added", undo: "Undo", addressHint: "They used your public address.", cardHint: "They used your contact card.", introducedBy: (n) => `Introduced by ${n}`,
    blockCancel: "Cancel", report: "Report", reportPrompt: "Report and block this sender?", reportConfirm: "Report and block", reportDone: "Blocked. Now tell us what happened.", reportLink: "Open the private report form", pending: "Pending", done: "Done", rejected: rec(REASONS, (r) => `Request rejected: ${r}`), failed: "Request failed",
  },
  notices: rec(NOTICES, (n) => `Notice: ${n}`),
  attachments: {
    attach: "Attach a file", recordVoice: "Record a voice note", recordVideo: "Record a video message", shareLocation: "Share your location", live: {
      offer: "Or share it live", for15Minutes: "15 minutes", for1Hour: "1 hour", for8Hours: "8 hours", hint: "Only while OM is open.", note: "Sharing my live location", endedNote: "Live location ended",
      card: "Live location", ended: "Live location ended", until: (at) => `Until ${String(at)}`, updated: (at) => `updated ${String(at)}`, stop: "Stop sharing", stopFailed: "Could not stop it.",
      refused: "Moves cannot reach them.", already: "Already sharing here.", sharing: (first, others) => `Sharing with ${first} +${String(others)}`, noPlace: "No place",
    }, removeStaged: (n) => `Remove ${n}`, tray: "Ready to send", waiting: "Waiting to send the files",
    fullQuality: "Send in full quality", fullQualityNote: "Sends the file as it is.", heicAsFile: "Goes as the original file.",
    size: (b) => `${String(b)} bytes`, tooMany: (m) => `Up to ${String(m)} files`, tooBig: (m) => (m === null ? "This file is too big to send right now." : `This file is too big to send right now. Up to ${String(m)} bytes.`),
    refusal: (r) => (r.error === "too_large" ? `Too big: ${String(r.max)}` : `Refused: ${r.error}`),
    file: "File", uploading: "Uploading", keptUntil: (w) => `Kept until ${w}`, download: (n) => `Download ${n}`.trim(), downloading: "Downloading", photo: { open: "View", view: (n) => `View ${n}`, title: (n, t) => `Photo ${String(n)} of ${String(t)}`, previous: "Previous", next: "Next", zoom: "Zoom", save: "Save", close: "Close" }, downloaded: "Download started", saved: "Saved", notSaved: "Not saved", formatDay: (ms) => `day${String(ms)}`,
    direct: {
      tooBigNotSent: (l) => `Too big for the service, not sent. Up to ${String(l)}.`, offer: "Send it straight to them while they are online.", send: "Send it straight to them", unavailable: "Straight to them: not available here yet.",
      alone: "Straight-to-them files go alone.", waiting: "Waiting for them", waitingNoWay: "Not sent: no way to send straight to them here.", sending: "Sending now", peerSaysReceived: "They say they have it, waiting for their device to confirm", delivered: "They have it", notConfirmed: "They said they received it, but OM could not check it", sendAgain: "Send again", notOffered: "No longer offered",
      withdraw: "Take it back", withdrawing: "Taking it back", availableWhileOnline: "Available while they are online", cannotGet: "Offered by them; cannot receive here yet.",
    },
    viewOnce: { toggle: "View once", hint: "They can open it once. A screenshot or another camera can still keep it", groupHint: "Each member can open it once. A screenshot or another camera can still keep it", photo: "View once photo", video: "View once video", voice: "View once voice note", open: "Open once", opened: "Opened", closing: "You cannot open it again after you close this", noWords: "A view once message goes without words or a reply", failed: "It could not be opened. Try again" },
    gif: { play: "Play", stop: "Stop", playName: (name) => `Play ${name}`, stopName: (name) => `Stop ${name}` },
    videoNote: { recording: "Recording video", note: "Video message", review: "Watch before you send", play: "Play video message", loading: "Opening video message", denied: "Camera blocked", failed: "Recording failed" },
    voice: { recording: "Recording", elapsed: (ms) => `${String(Math.round(ms / 1000))}s`, stop: "Stop recording", discard: "Discard", note: "Voice note", review: "Listen before you send", play: "Play voice note", loading: "Opening voice note", denied: "Microphone blocked", failed: "Recording failed", nothing: "Nothing recorded", duration: (ms) => `${String(Math.round(ms / 1000))}s` },
    linkPreview: { card: (host) => `Link preview from ${host}`, offer: "Add link preview", titleLabel: "Preview title", remove: "Remove preview", setting: { heading: "Link previews", label: "Offer a preview for links I send", hint: "OM never opens the link to make one. A preview uses only the page title your browser copied with the link, or one you type, and travels sealed in your message. Chats with disappearing messages send none." } },
    location: { heading: "Share your location?", asking: "Finding where you are", confirm: "This sends where you are right now, once.", send: "Send location", cancel: "Cancel", denied: "Location blocked", unavailable: "Location unavailable", card: "Location", openInMaps: "Open in maps", accuracy: (m) => `About ${String(m)} m`, point: (a, o) => `${a}, ${o}` },
  },
  richText: { opensExternally: "(opens external site)", unsupported: "[unsupported content]", truncated: "[content truncated]", attachment: "[attachment]", unsafeLink: "[link disabled]", showHidden: "Hidden text, show it", mentionsYou: "(mentions you)" },
  status: {
    title: "Status", about: "Gone after a day", unseen: (n) => `${String(n)} new`, back: "Back", add: "New status", words: "Your status", placeholder: "What is happening?", who: "Who can see it",
    all: "Everyone here", post: "Post", cancel: "Cancel", privacy: "Only the people you pick get it.", noPeople: "No people yet.", failed: (first, others) => `Not sent to ${first} +${String(others)}`, yours: "Yours",
    others: "From your people", empty: "Nothing new", sentTo: (n) => `Sent to ${String(n)}`, remove: "Delete", removeFailed: "Could not delete it.", reply: "Reply", left: (ms) => `${String(Math.round(ms / 3_600_000))} h left`,
  },
  schedule: {
    action: "Schedule for later", title: "Schedule this message", when: "Send at", confirm: "Schedule", cancel: "Cancel",
    deviceNote: "OM sends this from this device. It goes out at that time only while OM is open on this device. If OM is closed then, it goes out the next time you open OM, and you are told it went out late. Other people just see a normal message.",
    pastTime: "Choose a time at least a minute from now.", tooMany: "You have too many scheduled messages. Cancel one first.", tooLong: "This message is too long to schedule.", listLabel: "Scheduled messages",
    item: (when) => `scheduled for ${when}`, cancelItem: (excerpt) => `Cancel scheduled message: ${excerpt}`, editItem: (excerpt) => `Edit scheduled message: ${excerpt}`,
    late: (excerpt) => `Sent late: ${excerpt}. This device was not open at the time.`, dropped: (excerpt) => `Not sent: ${excerpt}. The chat can no longer receive it.`, reply: "Reply", dismiss: "Dismiss", filesTooBig: "Too many files are waiting. Cancel one first.", filesWaiting: "Send or remove the files in the box first.", notHeld: "The files could not be kept on this device.",
  },
  folders: { label: "Folders", all: "All", edit: "Edit folders", title: "Folders", chatTitle: (chat) => `Folders for ${chat}`, newName: "New folder name", create: "Create", rename: "Rename", nameOf: (f) => `Name of ${f}`, remove: (f) => `Delete ${f}`, removeAsk: (f) => `Delete ${f}? Its chats are not deleted.`, removeConfirm: "Delete folder", keep: "Keep", close: "Close", empty: "No chats in this folder", line: "On this device only", more: ["A chat can be in several folders.", "Deleting a folder never deletes a chat.", "Nobody is told, and other devices keep their own."], moreLabel: "About folders" },
  info: { action: "Info", title: "Message info", close: "Close", sent: "Sent", delivered: "Delivery receipt received", read: "Read receipt received", notKept: "Time not recorded", note: "A receipt time is when this device got the receipt, which can be later than it happened." },
  notes: {
    title: "Notes to self", back: "Back to chats", onlyHere: "Only on this device", input: "Write a note", add: "Add",
    copy: (start) => `Copy note: ${start}`, copied: "Copied", copyFailed: "The note could not be copied.",
    remove: (start) => `Delete note: ${start}`, deleteConfirm: "Delete", keep: "Keep", full: "Notes are full. Delete one to add more.",
  },
  star: { star: "Star", unstar: "Unstar", marked: "Starred", title: "Starred messages", back: "Back to chats", empty: "No starred messages" },
  mentions: { listLabel: "People you can mention", matches: (n) => `${String(n)} people match`, none: "No one matches", sameName: (name, index, of) => `${name} (${String(index)} of ${String(of)})`, everyone: "Everyone in this group", you: "(mentions you)" },
};
