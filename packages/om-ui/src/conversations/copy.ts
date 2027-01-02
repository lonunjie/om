import type { LiveCopy, StatusCopy } from "./liveCopy";
import type { ScheduleCopy } from "./Schedule";
import type { MentionsCopy } from "./MentionPicker";
import type { AttachmentRefusal, RejectReason, RelationshipStateCode, SecurityNoticeCode, UserActionCode } from "@om/platform-api";

export interface ContactCardCopy {
  readonly title: string;
  readonly heading: (name: string) => string;
  readonly unchecked: string;
  readonly sameName: string;
  readonly connect: string;
  readonly requested: string;
  readonly contact: string;
  readonly own: string;
  readonly expired: string;
  readonly failed: string;
  readonly share: string;
  readonly shareTo: string;
  /** The switch, off unless chosen, that signs the introduction for `name` (ADR-0435). */
  readonly introduce: (name: string) => string;
  /** On a received card that says who shared it: `name` will see that. */
  readonly introduces: (name: string) => string;
  readonly to: (name: string) => string;
  readonly none: string;
  readonly sent: (name: string) => string;
  readonly shareFailed: string;
  readonly setting: { readonly heading: string; readonly label: string; readonly hint: string; readonly moreLabel: string; readonly more: readonly string[]; readonly failed: string };
}

/** All user-visible strings for the conversation slice. Components contain no copy; callers supply (localized) text. */
export interface ConversationCopy {
  readonly list: {
    readonly label: string;
    readonly empty: string;
    readonly noActivity: string;
    /** Preview of a chat with someone added through an invite, before anything is said (ADR-0361). */
    readonly joinedByInvite: string;
    readonly unread: (count: number) => string;
    /** Marks a preview that is the last thing you sent: "You:". */
    readonly you: string;
    /** Marks unsent text kept for this chat in place of the preview: "Draft:". */
    readonly draft: string;
    /** Leads the preview when the newest message of a live chat was read from a backup file (ADR-0438). */
    readonly backup: string;
    readonly securityNotice: string;
    /** Spoken after the name of a muted chat. */
    readonly muted: string;
    /** Spoken after the name of a pinned chat. */
    readonly pinned: string;
    /** Spoken for the unread dot of a chat the person marked unread. */
    readonly markedUnread: string;
    /** Spoken for the mention mark: a group has an unread message that mentions you (ADR-0393). */
    readonly mentioned: string;
    /** The menu of a chat row (ADR-0384). */
    readonly actions: { readonly close: string; readonly pin: string; readonly unpin: string; readonly markUnread: string; readonly markRead: string; readonly folders: string; readonly block: string; readonly unblock: string; readonly archive: string; readonly unarchive: string; readonly archived: string };
    /** Below the chat list: opens the archived chats (ADR-0316), with how many there are. */
    readonly showArchived: (count: number) => string;
    /** Heading and accessible name of the archived list. */
    readonly archivedLabel: string;
    /** Leaves the archived list for the chat list. */
    readonly hideArchived: string;
  };
  readonly view: {
    /** The way back down while reading further up: its name, and its words once something new arrived. */
    readonly jump: { readonly newest: string; readonly fresh: string };
    /** The heading where a new day starts. */
    readonly day: (epochMs: number) => string;
    /** The line above what arrived since this chat was last looked at. */
    readonly unread: string;
    readonly label: string;
    readonly empty: string;
    readonly loadFailed: string;
    readonly incoming: string;
    readonly outgoing: string;
    readonly retry: string;
    /** Accessible name of the control that leaves a conversation for the list. */
    readonly back: string;
    readonly formatTime: (epochMs: number) => string;
    /** A message whose words are empty and whose file is not here: history on a new device or from a backup carries words only. */
    readonly notHere: string;
    /** The mark on a message an AI agent sent by itself (ADR-0421). */
    readonly byAgent: string;
    /** On a message its author marked as forwarded (ADR-0440). */
    readonly forwarded: string;
    /** Before the first author's name, when the forward carries one (ADR-0442). */
    readonly forwardedFrom: string;
    /** History from a backup file above a live chat (ADR-0438): the lines before and after it, and the mark under it. */
    readonly backupStart: string;
    readonly backupEnd: string;
    readonly backupMark: string;
  };
  /** Replying to a message (`reply_to`): the quoted block in a bubble and the chip above the composer. */
  readonly reply: {
    /** Accessible name of the per-message control that starts a reply. */
    readonly action: string;
    /** The chip above the composer: "Replying to Maria" / "Replying to yourself". */
    readonly replyingTo: (name: string) => string;
    readonly replyingToSelf: string;
    readonly cancel: string;
    /** The quoted block of a reply, by name of the person who wrote the original. */
    readonly inReplyTo: (name: string) => string;
    readonly inReplyToSelf: string;
    /** Shown in place of the quote when the original is not on this device (never arrived, deleted, or expired). */
    readonly unavailable: string;
    /** Stands in for an attachment-only original. */
    readonly attachment: string;
    /** Accessible name of the quoted block: it moves to the original. */
    readonly jump: string;
  };
  /** Editing and deleting one of your own messages (`message.edit`, `message.delete`). */
  readonly change: {
    readonly edit: string;
    /** Label of the text box while editing. */
    readonly editLabel: string;
    readonly save: string;
    readonly cancel: string;
    /** The small marker on a message whose text was replaced. */
    readonly edited: string;
    readonly editFailed: string;
    readonly delete: string;
    readonly deleteTitle: string;
    /** Delete for me: this device only, nothing sent. */
    readonly deleteForMe: string;
    readonly deleteForMeBody: string;
    /** Chat info: drop every message of this chat from this device. */
    readonly clear: string;
    readonly clearTitle: string;
    readonly clearBody: string;
    readonly clearDone: string;
    readonly clearFailed: string;
    /** Both choices, with their scope plainly: this device only, or everyone, and that a copy already read cannot be called back. */
    readonly deleteBody: string;
    readonly deleteConfirm: string;
    readonly deleteFailed: string;
  };
  /** Forward a message into another chat: the control beside it and the short list of chats to pick from. */
  readonly forward: {
    /** Accessible name of the per-message control. */
    readonly action: string;
    /** Name of the list of chats to pick from. */
    readonly title: string;
    /** One chat in the list: "Forward to Maria". */
    readonly to: (name: string) => string;
    readonly none: string;
    readonly cancel: string;
    /** Shown while the message's files are fetched and sealed for the other chat. */
    readonly preparing: string;
    /** The switch that puts "Forwarded from" and the name on the new message (ADR-0440, ADR-0442). */
    readonly mark: string;
    /** Said once it went: "Forwarded to Maria". */
    readonly done: (name: string) => string;
    readonly failed: string;
  };
  /** Picking several messages: to forward them, or delete them from this device. */
  readonly select: {
    /** In a message's menu. */
    readonly action: string;
    /** In chat or group info. */
    readonly open: string;
    /** Accessible name of the box beside a message. */
    readonly message: (gist: string) => string;
    readonly count: (n: number) => string;
    readonly forward: string;
    readonly delete: string;
    readonly cancel: string;
    readonly confirm: (n: number) => string;
    readonly failed: string;
  };
  /** The report a person builds from picked messages (ADR-0436): the sheet, and the words of the saved file. */
  readonly report: {
    /** In a message's menu and in the selection bar. */
    readonly action: string;
    readonly title: string;
    readonly sends: string;
    readonly proof: string;
    readonly you: string;
    readonly someone: string;
    readonly idsDirect: string;
    readonly idsGroup: string;
    readonly files: (n: number) => string;
    readonly filesHint: string;
    readonly getting: string;
    readonly filesFailed: (n: number) => string;
    readonly disappearing: (n: number) => string;
    readonly disappearingHint: string;
    readonly viewOnce: string;
    readonly unclassified: (n: number) => string;
    readonly unavailable: (n: number) => string;
    readonly nothing: string;
    readonly statement: string;
    readonly save: string;
    readonly share: string;
    readonly cancel: string;
    readonly saved: string;
    readonly failed: string;
    readonly file: {
      readonly title: string;
      readonly made: (at: string) => string;
      readonly chat: (name: string) => string;
      readonly group: (name: string) => string;
      readonly account: (id: string) => string;
      readonly happened: string;
      readonly messages: string;
      readonly me: string;
      readonly someone: string;
      readonly writer: (name: string, id: string) => string;
      readonly voice: string;
      readonly video: string;
      readonly location: (place: string) => string;
      readonly contact: (name: string) => string;
      readonly link: (url: string) => string;
      readonly poll: (options: string) => string;
      readonly attached: (name: string, bytes: number) => string;
      readonly edited: string;
      readonly agent: string;
      readonly notSent: string;
      readonly savedWith: (names: string) => string;
      /** A file that came without a name. */
      readonly fallback: string;
      readonly privacy: string;
      /** Above the same report written for software. */
      readonly software: string;
    };
  };
  /** Reactions (`reaction.set`): the picker beside a message and the chips under it. */
  readonly react: {
    /** The picker of any emoji (ADR-UIUX-0025). */
    readonly any: {
      /** The control that opens it. */
      readonly more: string;
      readonly title: string;
      readonly close: string;
      /** The box the keyboard's own emoji are typed into. */
      readonly input: string;
      readonly recent: string;
      readonly clear: string;
      /** Headings of the kinds, in the order of `EMOJI_GROUPS`. */
      readonly groups: readonly string[];
    };
    /** Accessible name of the per-message control that opens the picker. */
    readonly action: string;
    readonly picker: string;
    /** Accessible name of the list of reactions under a message. */
    readonly list: string;
    /** Accessible name of one choice in the picker. */
    readonly set: (key: string) => string;
    /** Accessible name of a chip under a message: it adds your reaction, or removes it when it is yours. */
    readonly chip: (key: string, count: number, mine: boolean) => string;
    readonly failed: string;
  };
  /** The contact detail sheet and the nickname (ADR-0196). */
  /** The menu of one message's actions, opened from the message on a touch screen (ADR-UIUX-0021). */
  readonly messageActions: {
    /** Title of the menu. */
    readonly title: string;
    readonly close: string;
    readonly copyText: string;
    /** Under the lifted message: copy the selected words, and select them all. */
    readonly copySelected: string;
    readonly selectAll: string;
    /** Keep a message's files in the person's own storage (ADR-0419), where they turned it on. */
    readonly keep: string;
    readonly kept: string;
    readonly keepFailed: string;
    readonly copied: string;
    readonly copyFailed: string;
  };
  /** Stars on messages and the "Starred messages" list (ADR-0385). */
  /** Folders for chats and groups, on this device (ADR-0386). */
  readonly folders: {
    /** Accessible name of the folder choices above the chat list. */
    readonly label: string;
    readonly all: string;
    readonly edit: string;
    readonly title: string;
    readonly chatTitle: (chat: string) => string;
    readonly newName: string;
    readonly create: string;
    readonly rename: string;
    readonly nameOf: (folder: string) => string;
    readonly remove: (folder: string) => string;
    readonly removeAsk: (folder: string) => string;
    readonly removeConfirm: string;
    readonly keep: string;
    readonly close: string;
    /** Shown in an empty folder. */
    readonly empty: string;
    /** One line in the folder sheets, and the rest behind the info button. */
    readonly line: string;
    readonly more: readonly string[];
    readonly moreLabel: string;
  };
  /** Notes to self, kept on this device (ADR-0397). */
  readonly notes: {
    readonly title: string;
    readonly back: string;
    /** That the notes are nowhere else. */
    readonly onlyHere: string;
    readonly input: string;
    readonly add: string;
    readonly copy: (start: string) => string;
    readonly copied: string;
    readonly copyFailed: string;
    readonly remove: (start: string) => string;
    readonly deleteConfirm: string;
    readonly keep: string;
    readonly full: string;
  };
  readonly star: {
    readonly star: string;
    readonly unstar: string;
    /** Said of a starred message. */
    readonly marked: string;
    readonly title: string;
    readonly back: string;
    readonly empty: string;
  };
  /** A message's details (ADR-0395, ADR-UIUX-0025): for our own, what this device knows; a receipt's time is when it arrived here. */
  readonly info: {
    readonly from: string;
    /** Said in place of a name for our own message. */
    readonly you: string;
    readonly edited: string;
    readonly disappears: string;
    readonly action: string;
    readonly title: string;
    readonly close: string;
    readonly sent: string;
    readonly delivered: string;
    readonly read: string;
    readonly notKept: string;
    readonly note: string;
  };
  /** Said in the chat of someone added without asking (ADR-0361). The name is the one they typed. */
  readonly joinedByInvite: (name: string) => string;
  /** Above the conversation, once this contact closed their profile (ADR-0294). */
  readonly closed: (name: string) => string;
  /** In place of the message box when every way to this person has ended (ADR-0352). */
  readonly lost: { readonly line: (name: string) => string; readonly invite: string };
  readonly contact: {
    /** Opens the private report form; nothing from the chat goes with it. */
    readonly report: string;
    readonly reportHint: string;
    /** Accessible name of the header control that opens the sheet. */
    readonly open: (name: string) => string;
    readonly title: (name: string) => string;
    readonly close: string;
    /** Label before the name the contact chose for themselves: "Their name". */
    readonly theirName: string;
    readonly nicknameLabel: string;
    readonly allowCalls: string;
    readonly allowCallsFailed: string;
    /** "Find each other on the same Wi-Fi" (LAN_RENDEZVOUS_AND_OFFLINE_LOCAL_MODE 2.1). Never says "LAN". */
    readonly nearby: {
      readonly label: string;
      /** What it does and the cost: the other person can tell when you are on the same Wi-Fi. Off unless turned on, for this person only. */
      readonly hint: string;
      readonly on: string;
      readonly off: string;
      /** Core does not allow it now: the protection level or an inactive chat. */
      readonly notNow: string;
      readonly platformUnavailable: string;
      /** The browser can do it only in part. */
      readonly partial: string;
      readonly failed: string;
      /** Connecting now by passing two codes between the screens (ADR-0325). Plain words: never "LAN", "offer" or "signal". */
      readonly connect: {
        readonly open: string;
        /** Before choosing: do it together, one shows a code and the other scans it, then swap. */
        readonly intro: string;
        readonly showFirst: string;
        readonly scanFirst: string;
        /** Under this device's code when it goes first: ask them to scan it, then read theirs. */
        readonly showHint: string;
        /** Under this device's code after theirs was read: let them scan this one. */
        readonly showBack: string;
        readonly codeLabel: string;
        readonly copyCode: string;
        readonly copied: string;
        /** No camera: copy the code and send it another way. */
        readonly noCamera: string;
        /** A long code shown as several QR codes, one at a time (ADR-0334): which one is on screen. */
        readonly part: (n: number, total: number) => string;
        readonly nextPart: string;
        /** After a part was read: how many are in, and to scan the next one. */
        readonly gotPart: (have: number, total: number) => string;
        readonly readTheirs: string;
        readonly scan: string;
        readonly pasteLabel: string;
        readonly pasteUse: string;
        readonly notACode: string;
        readonly waiting: string;
        readonly connected: string;
        readonly wrongCode: string;
        readonly connection: string;
        readonly notAllowed: string;
        readonly tryAgain: string;
        readonly cancel: string;
        readonly close: string;
      };
    };
    /** Typing hints (ADR-0288). Two switches for the whole profile, both off unless turned on. Never promises that hints always work. */
    readonly typing: {
      readonly heading: string;
      /** For all chats on this device; works only while a direct connection to the person is already open. */
      readonly scope: string;
      readonly sendLabel: string;
      /** The cost: they can see when you are writing, even if you never send it. */
      readonly sendHint: string;
      readonly showLabel: string;
      readonly showHint: string;
      /** Maximum Privacy: a separate step that says activity timing is shared. */
      readonly maximumWarning: string;
      readonly maximumConfirm: string;
      readonly keepOff: string;
      readonly failed: string;
    };
    /** Mute this chat on this device (ADR-0311): no alerts for it while OM is closed; messages still arrive. */
    readonly mute: {
      readonly heading: string;
      /** What it does, on this device only. */
      readonly hint: string;
      readonly hours: string;
      readonly week: string;
      readonly always: string;
      /** Shown while muted; `until` in ms since the epoch. */
      readonly mutedUntil: (until: number) => string;
      readonly mutedAlways: string;
      readonly unmute: string;
    };
    /** The disappearing-messages timer of this chat (ADR-0318), for both people. */
    /** ADR-0421: who has an AI agent in this chat. `name` is the contact. */
    readonly agents: {
      readonly theirs: (name: string) => string;
      readonly theirsWrites: (name: string) => string;
      readonly theirsSends: (name: string) => string;
      readonly yoursSends: string;
      readonly yours: string;
      readonly yoursWrites: string;
    };
    readonly disappearing: {
      readonly heading: string;
      /** What it does, and that it is no guarantee against copies. */
      readonly hint: string;
      /** Accessible name of the timer choice. */
      readonly label: string;
      readonly off: string;
      /** A timer's name from its length in seconds. */
      readonly after: (seconds: number) => string;
      /** Shown at the top of the chat while a timer is on. */
      readonly on: (seconds: number) => string;
      /**
       * A line in the chat before the first message whose timer differs from the one before it (ADR-0318 amendment of
       * 2026-12-18); 0 is off. It says what the messages carry, not who changed the setting.
       */
      readonly changed: (seconds: number) => string;
      readonly failed: string;
    };
    /** "Delete contact" (ADR-0476). The three paragraphs say what goes, what they see, and that it is not a block. */
    readonly remove: {
      readonly button: string;
      readonly prompt: string;
      readonly removes: string;
      readonly theirs: string;
      readonly notBlock: string;
      readonly confirm: string;
      readonly cancel: string;
      readonly failed: string;
    };
    /** Block or unblock this contact (ADR-0319). Blocking asks once; unblocking does not. */
    readonly block: {
      readonly heading: string;
      /** What blocking does: they aren't told, their messages are dropped, nothing can be sent. */
      readonly hint: string;
      readonly block: string;
      readonly prompt: string;
      readonly confirm: string;
      readonly cancel: string;
      /** Shown while blocked, here and above the conversation. */
      readonly blockedNow: string;
      readonly unblock: string;
      /** What unblocking does, including that messages sent while blocked don't come back. */
      readonly unblockHint: string;
      readonly failed: string;
    };
    /** Pin or mark unread from the chat's details (ADR-0384). */
    readonly organize: {
      readonly heading: string;
      readonly hint: string;
      readonly pin: string;
      readonly unpin: string;
      readonly markUnread: string;
      readonly folders: string;
    };
    /** Archive this chat on this device (ADR-0316): out of the chat list until a new message, unless muted. */
    readonly archive: {
      readonly heading: string;
      /** What it does, on this device only. */
      readonly hint: string;
      readonly archive: string;
      readonly unarchive: string;
      /** Shown while archived. */
      readonly archivedNow: string;
    };
    readonly nicknamePlaceholder: string;
    /** One plain sentence: only you see it, it is kept on this device and backup, never sent. */
    readonly nicknameHint: string;
    readonly save: string;
    readonly clear: string;
    readonly saved: string;
    readonly cleared: string;
    /** The nickname was refused (too long or has hidden direction characters). */
    readonly invalid: string;
    readonly failed: string;
    readonly verification: {
      readonly open: string;
      readonly hint: string;
      readonly theirAccount: string;
      readonly ownAccount: string;
      readonly input: string;
      readonly check: string;
      readonly invalid: string;
      readonly match: string;
      readonly mismatch: string;
    };
  };
  readonly delivery: {
    readonly pending: string;
    readonly pendingNetwork: string;
    readonly pendingReconciliation: string;
    /** Kept on this device while the contact recovers their account; sent once their new device is confirmed (ADR-0190 section 5). */
    readonly waitingForPeerRecovery: string;
    readonly sent: string;
    readonly delivered: string;
    readonly read: string;
    readonly rejected: Readonly<Record<RejectReason, string>>;
  };
  /** The one switch for read receipts (ADR-0388). */
  readonly readReceipts: { readonly heading: string; readonly label: string; readonly hint: string; readonly moreLabel: string; readonly more: readonly string[]; readonly unavailable: string; readonly failed: string };
  /** Online and last seen (ADR-0403): the line under a contact's name, and the one switch. */
  readonly presence: {
    readonly online: string;
    readonly lastSeen: (epochMs: number) => string;
    readonly setting: { readonly heading: string; readonly label: string; readonly hint: string; readonly moreLabel: string; readonly more: readonly string[]; readonly unavailable: string; readonly failed: string };
  };
  /** The account's two choices about forwarding, in Settings (ADR-0442). */
  readonly forwardSettings: Record<"showSender" | "allowMyName", { readonly heading: string; readonly label: string; readonly hint: string; readonly moreLabel: string; readonly more: readonly string[]; readonly failed: string }>;
  /** Sharing a contact (ADR-0401). */
  readonly contactCard: ContactCardCopy;
  /** The quiet line under the timeline while the other person's typing hint is up: "Ana is typing". */
  readonly typingNow: (name: string) => string;
  readonly composer: {
    readonly label: string;
    readonly placeholder: string;
    readonly send: string;
    /** The "+" button and the heading of its sheet, and the sheet's close control. */
    readonly more: string;
    readonly moreClose: string;
    readonly sendFailed: string;
    readonly rejected: Readonly<Record<RejectReason, string>>;
    /** Said in place of the generic refusal when the contact is recovering their account (ADR-0190 section 5): nothing is sent or queued. */
    readonly peerRecovering: (name: string) => string;
    readonly needsAction: Readonly<Record<UserActionCode, string>>;
  };
  /** Status lines for a relationship that is not active yet (first contact, ADR-0181). */
  readonly relationship: Readonly<Record<Exclude<RelationshipStateCode, "active">, string>>;
  /** Shown when requests from strangers are being dropped; people you invited can still reach you. */
  readonly pressure: { readonly notice: string };
  readonly request: {
    readonly heading: string;
    readonly unknownSender: string;
    /** One plain sentence on what the name means and when to accept. */
    readonly hint: string;
    /** Marks a requester whose name is self-chosen and not tied to any verified account. */
    readonly unverified: string;
    readonly accept: string;
    readonly ignore: string;
    readonly block: string;
    readonly blockCancel: string;
    /** Report beside Block: it blocks the sender, then offers the private report form. */
    readonly report: string;
    readonly reportPrompt: string;
    readonly reportConfirm: string;
    /** Shown once blocked, with the link to the form. */
    readonly reportDone: string;
    readonly reportLink: string;
    /** Shown from the moment of Accept, while it can still be undone and nothing has been sent (ADR-0362). */
    readonly added: string;
    readonly undo: string;
    /** Instead of `hint` when the request came through the public address. */
    readonly addressHint: string;
    /** The request came through the person's own contact card (ADR-0401). */
    readonly cardHint: string;
    /** `name` is the contact who signed that they introduced the requester (ADR-0435). */
    readonly introducedBy: (name: string) => string;
    readonly pending: string;
    readonly done: string;
    readonly rejected: Readonly<Record<RejectReason, string>>;
    readonly failed: string;
  };
  readonly notices: Readonly<Record<SecurityNoticeCode, string>>;
  /** Files, voice notes and location cards: plain words, no jargon. */
  readonly attachments: AttachmentCopy;
  readonly richText: {
    readonly opensExternally: string;
    readonly unsupported: string;
    readonly truncated: string;
    readonly attachment: string;
    readonly unsafeLink: string;
    /** The name of the control that uncovers hidden words. */
    readonly showHidden: string;
    /** Read after a mention that names the reader. */
    readonly mentionsYou: string;
  };
  /** The list of people a message can mention (ADR-0222). */
  readonly mentions: MentionsCopy;
  /** Device-local scheduled send (ADR-0224). */
  readonly schedule: ScheduleCopy;
  /** Status (ADR-0405). */
  readonly status: StatusCopy;
}

export interface AttachmentCopy {
  /** Composer controls. Each names its own action (a voice note is not the Omnibar's voice command). */
  readonly attach: string;
  readonly recordVoice: string;
  readonly recordVideo: string;
  /** A video message (ADR-0402). */
  readonly videoNote: { readonly recording: string; readonly note: string; readonly review: string; readonly play: string; readonly loading: string; readonly denied: string; readonly failed: string };
  readonly shareLocation: string;
  /** Sharing it for a time (ADR-0405). */
  readonly live: LiveCopy;
  readonly removeStaged: (name: string) => string;
  /** The tray of things waiting to be sent with the message. */
  readonly tray: string;
  /** A group send with files, until every file is stored. */
  readonly waiting: string;
  /** "12 KB", "3.4 MB". */
  readonly size: (bytes: number) => string;
  /** The file is over what the delivery service takes: said before anything is sent. */
  readonly tooBig: (maxBytes: number | null) => string;
  /** More files than one message takes: the first `max` stay. */
  readonly tooMany: (max: number) => string;
  /** The switch that sends photos as picked instead of the smaller copy (ADR-0406), and what that adds. */
  readonly fullQuality: string;
  readonly fullQualityNote: string;
  /** A HEIC photo this device cannot redraw: it goes as the file it is. */
  readonly heicAsFile: string;
  /** Typed refusals from Core when a file is prepared or opened. */
  readonly refusal: (r: AttachmentRefusal) => string;
  /** On a message. */
  readonly file: string;
  readonly uploading: string;
  readonly keptUntil: (when: string) => string;
  readonly download: (name: string) => string;
  readonly downloading: string;
  /** The photo viewer. `view` names the control on one picture. */
  readonly photo: {
    readonly tile: string; readonly tap: string;
    readonly open: string;
    readonly view: (name: string) => string;
    readonly title: (n: number, total: number) => string;
    readonly previous: string;
    readonly next: string;
    readonly zoom: string;
    readonly save: string;
    readonly close: string;
  };
  /** View once (ADR-0400). `photo`, `video` and `voice` label the message. */
  readonly viewOnce: { readonly toggle: string; readonly hint: string; readonly groupHint: string; readonly photo: string; readonly video: string; readonly voice: string; readonly open: string; readonly opened: string; readonly closing: string; readonly noWords: string; readonly failed: string };
  /** A GIF plays in the chat on a press (ADR-0399). */
  readonly gif: { readonly play: string; readonly stop: string; readonly playName: (name: string) => string; readonly stopName: (name: string) => string };
  readonly downloaded: string;
  /** Said instead of `downloaded` where the host has its own file saver (ADR-0364). */
  readonly saved: string;
  readonly notSaved: string;
  readonly formatDay: (epochMs: number) => string;
  /**
   * A file too big for the delivery service can be offered to go straight to the other person while they are online.
   * Without a way to do that on this device (`ConversationServices.directChannel` unset) every state says so plainly
   * instead of promising it (2026-11-14 decision: say what is true, never "waiting" for something that cannot happen).
   */
  readonly direct: {
    /** Refused before anything was sent: over what the delivery service takes. `limit` null: no limit known. */
    readonly tooBigNotSent: (limit: number | null) => string;
    /** Said when a way to send it straight to them exists. */
    readonly offer: string;
    /** The tray button that sends such a file straight to them. */
    readonly send: string;
    /** Said when no way exists on this device. */
    readonly unavailable: string;
    /** A file that goes straight to them cannot share a message with ordinary files. */
    readonly alone: string;
    /** A large file in pieces (ADR-0465): what both people must do until it arrives. */
    readonly keepOpen: string;
    /** Over what can go straight to them; `limit` is the largest such file. */
    readonly tooBigDirect: (limit: number) => string;
    /** No room among the live offers until others finish or are taken back. */
    readonly busy: string;
    /** The same-Wi-Fi choice for this contact is off, and it is the way to send it. */
    readonly needNearby: string;
    /** Outgoing states. */
    readonly waiting: string;
    readonly waitingNoWay: string;
    readonly sending: string;
    /** Their device acknowledged every byte but nothing has checked it (ADR-0194): never worded as delivered. */
    readonly peerSaysReceived: string;
    /** Their device checked the file and has it (an authenticated receipt). */
    readonly delivered: string;
    /** They said they had it, the offer lapsed, and it was never confirmed. */
    readonly notConfirmed: string;
    /** The button beside `notConfirmed`, shown only when the host can start another send. */
    readonly sendAgain: string;
    readonly notOffered: string;
    readonly withdraw: string;
    readonly withdrawing: string;
    /** Incoming. */
    readonly availableWhileOnline: string;
    readonly cannotGet: string;
  };
  readonly voice: {
    readonly recording: string;
    readonly elapsed: (ms: number) => string;
    readonly stop: string;
    readonly discard: string;
    readonly note: string;
    readonly review: string;
    readonly play: string;
    readonly loading: string;
    readonly denied: string;
    readonly failed: string;
    readonly nothing: string;
    readonly duration: (ms: number) => string;
  };
  /** A sender-built link card (ADR-0320). */
  readonly linkPreview: {
    /** Accessible name of the card, naming the site the link goes to. */
    readonly card: (host: string) => string;
    /** Composer (ADR-0327): offers a card for the draft's first link; the person then types its title. */
    readonly offer: string;
    readonly titleLabel: string;
    readonly remove: string;
    /** The Settings switch (ADR-0327). */
    readonly setting: { readonly heading: string; readonly label: string; readonly hint: string };
  };
  readonly location: {
    readonly heading: string;
    readonly asking: string;
    readonly confirm: string;
    readonly send: string;
    readonly cancel: string;
    readonly denied: string;
    readonly unavailable: string;
    readonly card: string;
    readonly accuracy: (m: number) => string;
    readonly point: (lat: string, lon: string) => string;
    /** On a shared place, where the device has a maps app. */
    readonly openInMaps: string;
  };
}
