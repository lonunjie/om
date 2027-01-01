import type { PhotoPickerCopy } from "../profile/PhotoPicker";
import type { GroupAdminRight, GroupLimit, GroupMemberRight } from "@om/platform-api";
import type { ConversationCopy } from "../conversations/copy";
import type { MentionsCopy } from "../conversations/MentionPicker";

/** All user-visible strings for ordinary groups. Components contain no copy; callers supply (localized) text. */
export interface PollCopy {
  readonly create: string;
  readonly title: string;
  readonly question: string;
  readonly questionPlaceholder: string;
  readonly option: (n: number) => string;
  readonly addOption: string;
  readonly removeOption: (n: number) => string;
  readonly duplicate: string;
  readonly multiple: string;
  readonly visibilityLabel: string;
  readonly visibility: Readonly<Record<"immediate" | "after_vote" | "after_close", string>>;
  readonly notSecret: string;
  readonly submit: string;
  readonly cancel: string;
  readonly close: string;
  readonly chooseOne: string;
  readonly chooseMany: (max: number) => string;
  readonly vote: string;
  readonly changeVote: string;
  readonly takeBack: string;
  readonly votes: (n: number) => string;
  readonly voters: (n: number) => string;
  readonly hiddenUntilVote: string;
  readonly hiddenUntilClose: string;
  readonly closed: string;
  readonly closeConfirm: string;
  readonly closeNow: string;
  readonly keepOpen: string;
  readonly yourChoice: string;
  readonly failed: string;
}

export interface GroupsCopy {
  /** Polls in a Room (ADR-0223). */
  readonly poll: PollCopy;
  /** The list of people a message can mention, and how a mention is read (ADR-0222). */
  readonly mentions: MentionsCopy;
  readonly richText: ConversationCopy["richText"];
  readonly list: {
    /** Accessible name of the marker on a group row: "Group, 3 people". */
    readonly mark: (people: number) => string;
    readonly noActivity: string;
  };
  readonly newGroup: {
    /** The list-header button, the Omnibar action and the sheet title. */
    readonly action: string;
    readonly close: string;
    readonly nameLabel: string;
    readonly namePlaceholder: string;
    /** Shown for a group with no name: "Maya, Joe and Ana". */
    readonly unnamed: (names: readonly string[]) => string;
    readonly pick: string;
    /** Nobody to put in a group yet: groups are made from people you already chat with. */
    readonly nobody: string;
    readonly selected: (n: number) => string;
    readonly create: string;
    readonly creating: string;
    /** Said under the button: nobody is added until they say yes. */
    readonly consent: string;
    /** A choice at creation, off by default. */
    readonly adminsOnly: string;
  };
  /** The three protection levels (ADR-0189 section 3), by their existing names, each with what it means for the group in one line. */
  readonly protection: {
    /** Heading of the choice, and of the level in Room settings. */
    readonly legend: string;
    /** The collapsed choice at creation: "Protection: Recommended". */
    readonly summary: (levelLabel: string) => string;
    readonly levels: Readonly<Record<1 | 2 | 3, { readonly label: string; readonly line: string }>>;
    /** Shown instead of a level name when a Room's settings no longer match one level. */
    readonly custom: string;
    /** Said once under the choice: stricter later is easy, looser later is asked first. */
    readonly later: string;
  };
  readonly rejoin: {
    readonly ask: string;
    readonly contact: string;
    readonly choose: string;
    readonly room: string;
    readonly send: string;
    readonly pending: (room: string) => string;
    readonly review: (name: string) => string;
    readonly invite: string;
    readonly decline: string;
    readonly working: string;
    readonly sendFailed: string;
    readonly inviteFailed: string;
    readonly policyPending: string;
  };
  readonly invites: {
    readonly heading: string;
    readonly from: (inviter: string, group: string) => string;
    /** What joining means, in plain words. */
    readonly hint: string;
    readonly join: string;
    readonly decline: string;
    readonly joining: string;
    readonly declined: string;
    readonly joined: string;
    /** An accepted invitation whose add is not done yet. */
    readonly waiting: {
      readonly title: (group: string) => string; readonly body: string;
      /** The quiet button that puts the card away on this device; its accessible name holds the visible word. */
      readonly remove: string; readonly removeLabel: (group: string) => string; readonly removeAsk: string; readonly removeNote: string; readonly keep: string;
    };
  };
  /**
   * Invitations a device holds before it has the group files (D70): a calm entry, never an acceptance. Tapping it gets the groups
   * ready and the ordinary invitation card then offers Join. `overflow` says, without alarm, that some could not be kept.
   */
  readonly held: {
    readonly heading: string;
    readonly title: (n: number) => string;
    readonly from: (inviter: string, group: string) => string;
    /** "Received Tuesday, 10:55 AM": when this device got it. */
    readonly received: (epochMs: number) => string;
    /** Said once: nothing was accepted, nobody was told. */
    readonly body: string;
    readonly open: (n: number) => string;
    /** Invitations beyond the ones listed. */
    readonly more: (n: number) => string;
    readonly overflow: {
      readonly title: string;
      /** What the person can do: ask to be invited again. */
      readonly invites: string;
      /** An answer (yes or no) that did not get kept; the person who invited can invite again. */
      readonly repliesTitle: string;
      readonly replies: string;
      readonly dismiss: string;
    };
  };
  /** ADR-0421: who has an AI agent in this group. `name` is the member. */
  readonly agents: {
    readonly theirs: (name: string) => string;
    readonly theirsWrites: (name: string) => string;
    readonly theirsSends: (name: string) => string;
    readonly yours: string;
    readonly yoursWrites: string;
    readonly yoursSends: string;
  };
  readonly chat: {
    /** Under a message a member's agent sent by itself. */
    readonly byAgent: string;
    /** On a message its author marked as forwarded (ADR-0440). */
    readonly forwarded: string;
    /** Before the first author's name, when the forward carries one (ADR-0442). */
    readonly forwardedFrom: string;
    readonly label: string;
    readonly jump: { readonly newest: string; readonly fresh: string };
    readonly day: (epochMs: number) => string;
    readonly unread: string;
    readonly back: string;
    readonly people: (n: number) => string;
    /** The name of the button showing how many people are in a group; it repeats the count the button shows. */
    readonly openPeople: (group: string, count: string) => string;
    readonly empty: string;
    readonly incoming: string;
    readonly outgoing: string;
    readonly formatTime: (epochMs: number) => string;
    readonly composerLabel: string;
    readonly more: string;
    readonly moreClose: string;
    readonly placeholder: string;
    readonly send: string;
    readonly sendFailed: string;
    /** `canSend` is false while the group is changing or this person is leaving. */
    readonly paused: string;
    /** Said where the composer is, to a person Core reports may not send. */
    readonly adminsOnly: string;
    /** Reply threads under a message (ADR-0426). */
    readonly thread: {
      /** Starts or opens the thread of a message. */
      readonly action: string;
      readonly title: string;
      readonly placeholder: string;
      /** Under the first message; `fresh` of them came in since the group was last read. */
      readonly replies: (n: number, fresh: number) => string;
      /** Above the messages while a thread has replies not seen yet. */
      readonly fresh: string;
      /** The list of every thread in the group. */
      readonly all: string;
      /** Under follow and mute for one thread. */
      readonly followNote: string;
    };
    /** Shared pins: everyone in the group sees them. */
    readonly star: { readonly star: string; readonly unstar: string; readonly marked: string };
    readonly pin: {
      readonly pin: string;
      readonly unpin: string;
      readonly label: string;
      /** Before the words of the pinned message. */
      readonly pinned: string;
      /** A pinned message with no words. */
      readonly attachment: string;
      readonly all: (n: number) => string;
      readonly failed: string;
    };
    /** An admin removing another member's message for everyone. */
    readonly remove: { readonly action: string; readonly ask: string; readonly note: string; readonly confirm: string; readonly failed: string };
    /** In place of a message an admin removed. */
    readonly removed: string;
    /** On a queued message of ours that was dropped because we may no longer send it. */
    readonly notSent: string;
    readonly notMember: string;
    readonly loadFailed: string;
    /** Reply, reactions, edit and delete are the chat's own words (the same strings, so a group speaks them as a chat does). */
    readonly reply: ConversationCopy["reply"];
    readonly react: ConversationCopy["react"];
    readonly change: ConversationCopy["change"];
    readonly select: ConversationCopy["select"];
    readonly report: ConversationCopy["report"];
    readonly messageActions: ConversationCopy["messageActions"];
    readonly info: ConversationCopy["info"];
  };
  /** Two people who show the same name (GROUPS_AND_SPACES_UX section 10): calm, one line, nothing to dismiss. */
  readonly sameName: {
    /** "Maria (1 of 2)": the name with its place among the people who share it. */
    readonly of: (name: string, index: number, of: number) => string;
    /** One line for a room or sheet where people share a name. */
    readonly here: (name: string, count: number) => string;
    /** The same for a list of your own contacts. */
    readonly contacts: (name: string, count: number) => string;
    /** Names that are not the same but look similar (ADR-0197); a calm hint, never an accusation. */
    readonly alike: (name: string, count: number) => string;
  };
  readonly members: {
    readonly title: (group: string) => string;
    readonly close: string;
    readonly listLabel: string;
    readonly you: string;
    /** A person the screen has no name for yet. */
    readonly someone: (n: number) => string;
    readonly invited: string;
    /** An invited person who said yes where an admin approves each new person. */
    readonly waiting: string;
    /** Where an invitation this person sent stands, when it is neither unanswered nor being done (ADR-0372). */
    readonly invitation: Readonly<Record<"waiting_for_admin" | "needs_admin_invite" | "expired", string>>;
    /** The full accessible name of the button that removes someone. */
    readonly remove: (name: string) => string;
    readonly removeAsk: (name: string, group: string) => string;
    readonly removeConfirm: string;
    readonly removeKeep: string;
    readonly add: string;
    readonly addNobody: string;
    readonly addLabel: (name: string) => string;
    readonly adding: string;
    readonly leave: string;
    readonly leaveAsk: (group: string) => string;
    readonly leaveConfirm: string;
    readonly leaveStay: string;
    /** What leaving and removing do not do. */
    readonly leaveNote: string;
    /** The last person in charge chooses who takes over before the leave question (ADR-0367). */
    readonly takeOver: string;
    readonly takeOverNote: string;
    readonly takeOverAsk: (name: string) => string;
    /** What the person chosen will be able to do. */
    readonly takeOverAskNote: string;
    readonly takeOverConfirm: string;
    readonly removeNote: string;
    /** People who join later see only what is said after they join. */
    readonly historyNote: string;
    /** The same line when the group shares earlier messages (ADR-0431). */
    readonly historyShownNote: string;
    /** What a member shared with a newcomer: `name` is empty for what this person shared. Only the sharer is proven. */
    readonly earlier: { readonly heading: (name: string) => string; readonly note: string; readonly someone: string };
    /** Messages in a group can be shown to others as proof of who wrote them (ADR-0138: no deniability). */
    readonly proofNote: string;
    readonly makeAdminAsk: (name: string) => string;
    /** What an admin can and cannot do. */
    readonly makeAdminNote: string;
    readonly makeAdminConfirm: string;
    readonly removeAdminShort: string;
    readonly removeAdminAsk: (name: string) => string;
    readonly removeAdminConfirm: string;
    readonly cancel: string;
    /** Said once in the details: membership is known to everyone in the group (ADR-0189 "Hide the member list" is not offered). */
    readonly membersSeeNote: string;
    /** Mute this group on this device (ADR-0311 amendment): the same choices as a chat's, said for a group. */
    readonly mute: ConversationCopy["contact"]["mute"];
    /** Archive this group on this device (ADR-0316 amendment): the same row as a chat's, said for a group. */
    readonly archive: ConversationCopy["contact"]["archive"];
    /** Pin or mark unread from the group's page (ADR-0384). */
    readonly organize: ConversationCopy["contact"]["organize"];
  };
  /** The group's page and the pages under "More controls" (ADR-0369). */
  readonly page: {
    readonly back: string;
    readonly people: string;
    readonly more: string;
    /** Heading of the join requests at the top of the page. */
    readonly requests: string;
    readonly letIn: (name: string) => string;
    readonly letInShort: string;
    readonly dontLetIn: (name: string) => string;
    readonly dontLetInShort: string;
    /** Someone another member invited, whom this person has never met. */
    readonly newPerson: string;
    readonly invitedBy: (name: string) => string;
    /** Under the name of a member whose other device waits for an admin (ADR-0380). */
    readonly deviceRequest: string;
    /** Why another device of this person is not in the group yet (ADR-0380). */
    readonly ownDevice: {
      readonly title: string;
      readonly adding: string;
      /** `names` are other people; `you` when another device of this person has an older app too. */
      readonly apps: (names: readonly string[], you: boolean) => string;
      readonly admin: string;
      readonly service: string;
      readonly device: string;
    };
    /** With one owner only, a quiet line suggests a second. */
    readonly secondOwner: string;
    readonly admins: string;
    readonly membersCan: string;
    readonly joining: string;
    readonly safety: string;
    readonly recent: string;
    readonly noRecent: string;
    readonly nameAndDescription: string;
  };
  /** Communities (ADR-0415): the group's page about its community. */
  readonly community: {
    readonly title: string;
    /** The list of the person's communities, from the chat list. */
    readonly list: string;
    readonly listNone: string;
    readonly intro: string;
    readonly none: string;
    readonly name: string;
    readonly create: string;
    readonly addTo: (community: string) => string;
    readonly useForAnnouncements: string;
    readonly announcements: string;
    readonly joined: string;
    readonly askToJoin: string;
    readonly askToJoinLabel: (group: string) => string;
    readonly asked: string;
    readonly askAdmin: string;
    readonly addMore: string;
    readonly rename: string;
    readonly saveName: string;
    readonly remove: string;
    readonly removeLabel: (group: string) => string;
    readonly removeAsk: (group: string) => string;
    readonly removeNote: string;
    readonly leave: string;
    readonly leaveAsk: string;
    readonly keep: string;
    /** Shown to someone in a group of a community they are not in. */
    readonly joinNote: string;
    readonly join: string;
    readonly joinAsked: string;
    readonly takeOut: string;
    readonly takeOutAsk: string;
    readonly quitNote: string;
    /** The maker's list of the people in the community (ADR-0424). */
    readonly people: string;
    readonly unnamedPerson: (n: number) => string;
    readonly removePersonNote: string;
    /** The tick that also takes them out of the maker's own groups (ADR-0441), and the note while it is ticked. */
    readonly alsoRemove: (groups: string) => string;
    readonly removePersonAllNote: string;
    readonly stillIn: (groups: string) => string;
    readonly removed: string;
    readonly addBack: string;
    readonly addBackLabel: (name: string) => string;
    /** More than one admin (ADR-0467). */
    readonly admin: string;
    readonly you: string;
    readonly makeAdmin: string;
    readonly makeAdminLabel: (name: string) => string;
    readonly makeAdminAsk: (name: string) => string;
    readonly makeAdminNote: string;
    readonly dropAdmin: string;
    readonly dropAdminLabel: (name: string) => string;
    readonly dropAdminAsk: (name: string) => string;
    readonly dropAdminNote: string;
    readonly stepDown: string;
    readonly stepDownAsk: string;
    readonly stepDownNote: string;
    readonly onHold: string;
    readonly onHoldWait: string;
    readonly onHoldPick: string;
    readonly version: (name: string) => string;
    readonly versionAdmins: (names: string) => string;
    readonly versionGroups: (names: string) => string;
    readonly noGroups: string;
    readonly keepVersion: string;
    readonly keepVersionLabel: (name: string) => string;
    readonly keepVersionAsk: (name: string) => string;
    readonly keepVersionNote: string;
  };
  /** Links that let people ask to join (ADR-0373): the admin's page, the sheet of whoever opens one, and their waiting card. */
  readonly links: {
    readonly title: string;
    readonly intro: string;
    readonly none: string;
    readonly make: string;
    readonly makeTitle: string;
    readonly name: string;
    readonly ends: string;
    /** "1 day", "30 days". */
    readonly lasting: (seconds: number) => string;
    readonly custom: string;
    readonly customLabel: string;
    readonly maxUses: string;
    readonly maxUsesHint: string;
    readonly create: string;
    /** Said before the first link: older versions of OM stop following the group. */
    readonly olderNote: string;
    readonly approvalNote: string;
    readonly openNote: string;
    readonly by: (name: string | null) => string;
    readonly endsOn: (epochMs: number) => string;
    readonly used: (uses: number, max: number | null) => string;
    readonly answeredBy: (names: readonly string[]) => string;
    readonly you: string;
    readonly beingMade: string;
    readonly notReady: string;
    readonly notHere: string;
    readonly copy: string;
    readonly copied: string;
    readonly copyFailed: string;
    readonly share: string;
    readonly showQr: string;
    readonly hideQr: string;
    readonly qr: string;
    readonly help: string;
    readonly helpAsk: string;
    readonly helpNote: string;
    readonly helpAsked: string;
    readonly end: string;
    readonly endAsk: string;
    readonly endNote: string;
    readonly keep: string;
    /** A request made by link, at the top of the group's page: the name is the person's own claim. */
    readonly claimed: string;
    readonly claimedSpoken: (name: string) => string;
    readonly joinTitle: string;
    readonly joinName: (name: string) => string;
    readonly joinUnchecked: string;
    readonly joinSeen: string;
    readonly ask: string;
    readonly notNow: string;
    readonly asked: string;
    readonly askedNote: string;
    readonly ended: string;
    readonly member: string;
    readonly open: string;
    readonly invalid: string;
    readonly close: string;
    readonly waitingTitle: (name: string) => string;
    readonly waiting: string;
    readonly unanswered: string;
    readonly withdraw: string;
    readonly withdrawLabel: (name: string) => string;
    readonly clear: string;
    readonly clearLabel: (name: string) => string;
  };
  /** One person's page, and what an admin may do. */
  readonly person: {
    readonly owner: string;
    readonly admin: string;
    readonly member: string;
    readonly right: Readonly<Record<GroupAdminRight, string>>;
    /** "Can remove messages, pin messages". */
    readonly canList: (rights: readonly string[]) => string;
    readonly choose: string;
    readonly titleLabel: string;
    readonly changeRights: string;
    readonly changeAsk: (name: string) => string;
    readonly makeAdmin: string;
    readonly save: string;
    readonly makeOwner: string;
    readonly makeOwnerAsk: (name: string) => string;
    /** One sentence: an owner can take out any other owner. */
    readonly makeOwnerNote: string;
    readonly removeOwner: string;
    /** `name` is null for the person using this device. */
    readonly removeOwnerAsk: (name: string | null) => string;
    readonly removeOwnerNote: string;
    readonly removeMessages: string;
    readonly removeMessagesAsk: (name: string) => string;
    readonly since: string;
    /** How far back, in ms; 0 is everything. */
    readonly window: (ms: number) => string;
    readonly removeMessagesNote: string;
    readonly messagesRemoved: string;
    readonly remove: string;
  };
  /** Pause, limits, block and slow mode (ADR-0371). Ends are said as "about": an admin's device ends them, not the clock. */
  readonly moderation: {
    /** "about 6 PM", with the day when it is not today. */
    readonly about: (epochMs: number) => string;
    readonly until: (about: string) => string;
    readonly pausedUntil: (about: string) => string;
    /** "Cannot react until about 6 PM"; `about` is null until somebody lifts it. */
    readonly limited: (what: readonly string[], about: string | null) => string;
    /** The same, said to the limited person where they would write. */
    readonly youLimited: (what: readonly string[], about: string | null) => string;
    readonly youPaused: (about: string) => string;
    /** What a limit stops, inside a sentence. */
    readonly limit: Readonly<Record<GroupLimit, string>>;
    /** The same as a tick. */
    readonly cannot: Readonly<Record<GroupLimit, string>>;
    readonly pause: string;
    readonly endPause: string;
    readonly pauseAsk: (name: string) => string;
    readonly pauseNote: string;
    readonly length: string;
    /** "1 hour", "30 seconds". */
    readonly span: (seconds: number) => string;
    readonly custom: string;
    readonly customLabel: string;
    readonly untilLifted: string;
    readonly addLimits: string;
    readonly changeLimits: string;
    readonly limitsAsk: (name: string) => string;
    readonly limitsLegend: string;
    readonly linksNote: string;
    readonly saveLimits: string;
    readonly block: string;
    readonly blockAsk: (name: string, group: string) => string;
    readonly blockNote: string;
    readonly everyoneSees: string;
    readonly blockedHeading: string;
    readonly unblock: string;
    readonly unblockLabel: (name: string) => string;
    readonly slowTitle: string;
    readonly slowOff: string;
    readonly slowOn: (seconds: number) => string;
    readonly slowLabel: string;
    readonly off: string;
    readonly slowLeft: (seconds: number) => string;
  };
  /** The group's name and description, in its settings. */
  readonly profile: {
    readonly heading: string;
    readonly nameLabel: string;
    readonly descriptionLabel: string;
    readonly save: string;
    readonly saved: string;
    /** The group's photo (ADR-0437). */
    readonly photo: PhotoPickerCopy;
  };
  /** Room settings: tighten at once, loosen only after a confirmation that names what changes. */
  readonly settings: {
    readonly level: string;
    /** "Current level" next to the level that is in force. */
    readonly current: string;
    readonly useLevel: (levelLabel: string) => string;
    readonly rows: {
      readonly send: { readonly title: string; readonly everyone: string; readonly admins: string; readonly restrict: string; readonly restrictCost: string; readonly open: string };
      readonly add: { readonly title: string; readonly anyone: string; readonly admins: string; readonly tighten: string; readonly tightenCost: string; readonly loosen: string };
      readonly join: { readonly title: string; readonly auto: string; readonly approval: string; readonly open: string; readonly tighten: string; readonly tightenCost: string; readonly loosen: string };
      readonly device: { readonly title: string; readonly auto: string; readonly approval: string; readonly tighten: string; readonly tightenCost: string; readonly loosen: string };
      /** What members may do besides sending and adding. */
      readonly may: Readonly<Record<GroupMemberRight, { readonly title: string; readonly everyone: string; readonly admins: string; readonly allow: string; readonly restrict: string }>>;
    };
    /** "New people see only new messages", the value of the earlier-messages row. */
    readonly history: string;
    /** The earlier-messages row (ADR-0431). */
    readonly earlierRow: { readonly title: string; readonly shared: string; readonly share: string; readonly stop: string };
    readonly timerOff: string;
    readonly timerOn: (seconds: number) => string;
    /** The Room's disappearing-messages timer (EVENT_MODEL "Expiry", groups): one picker, off or an offered timer. */
    readonly timer: { readonly title: string; readonly hint: string; readonly label: string; readonly off: string; readonly after: (seconds: number) => string };
    /** One line per level cost shown before choosing it comes from `protection.levels`. */
    readonly confirm: {
      readonly heading: string;
      readonly lead: string;
      /** What a loosening changes, by key (see `LoosenKey`). */
      readonly lines: Readonly<Record<"add" | "join" | "device" | "history" | "timer", string>>;
      readonly level: (levelLabel: string) => string;
      /** Used when Core asks for a confirmation the screen did not predict. */
      readonly generic: string;
      readonly announce: string;
      readonly confirm: string;
      readonly keep: string;
    };
    readonly applied: string;
    readonly saving: string;
  };
  /** Policy-change notices, shown as system lines in the timeline. */
  readonly notices: {
    readonly label: string;
    /** "Alice changed who can add people: now anyone in the group." */
    readonly line: (who: string, field: string, value: string | null) => string;
    /** Text marker on a notice that made the group less strict (never colour alone). */
    readonly loosened: string;
    readonly field: Readonly<Record<string, string>>;
    /** The words for the new value of a field; `null` when the code is not known here. */
    readonly value: (field: string, code: string) => string | null;
    /** "Alice made Ben an admin"; `whom` is null for the person using this device. */
    readonly admin: (who: string, whom: string | null, added: boolean) => string;
    /** `whom` is null for the person using this device. */
    readonly memberAdded: (who: string, whom: string | null) => string;
    readonly memberRemoved: (who: string, whom: string | null) => string;
    /** A bot coming or going changes who reads the group (ADR-0448). */
    readonly botAdded: (who: string) => string;
    readonly botRemoved: (who: string) => string;
    readonly adminRights: (who: string, whom: string | null) => string;
    /** What an admin did to one person; `whom` is null for the person reading. */
    readonly person: Readonly<Record<"person_blocked" | "person_unblocked" | "person_paused" | "person_unpaused" | "person_limits", (who: string, whom: string | null) => string>>;
    readonly slowMode: (who: string, seconds: number | null) => string;
    readonly linkAdded: (who: string) => string;
    readonly linkEnded: (who: string) => string;
    /** `whom` is null for the person reading. */
    readonly ownerRemoved: (who: string, whom: string | null) => string;
    /** `whom` is null for the person reading. */
    readonly inCharge: (who: string, whom: string | null) => string;
    /** A change of this person that lost against another made at the same time and is no longer possible (ADR-0367). */
    readonly notKept: string;
    readonly youChanged: string;
    readonly someone: string;
    /** The line for a change of the disappearing timer, naming who changed it; `seconds` is null when it was turned off. One line, no full stop. */
    readonly timer: (who: string, seconds: number | null) => string;
  };
  /** Honest states of the group carriage. A state names the thing, what it means and what happens next. */
  readonly states: {
    /** A group update is kept until what it needs arrives. */
    readonly held: { readonly title: string; readonly body: string };
    /** A delivery service refused for good: the messages will not arrive by themselves. */
    readonly undeliverable: { readonly title: (n: number) => string; readonly body: string; readonly dismiss: string };
    /** A queued settings change could not be carried out. */
    readonly settingBlocked: { readonly title: (group: string) => string; readonly dismiss: string };
    /** Someone said yes but the add is not done. */
    readonly admitBlocked: { readonly title: (who: string) => string; readonly dismiss: string };
    /** The group's Beacon is not taking or giving messages (ADR-0332); `group` may be "". */
    readonly deliveryDown: { readonly title: (group: string) => string; readonly direct: string; readonly waiting: string; readonly sendAnyway: string };
    /** Plain words for the reason codes of the two blocked states. */
    readonly reason: (code: string, kind: "admit" | "setting") => string;
    readonly label: string;
  };
  /** Delivery through the queue of an admin's Beacon (ADR-0332), offered to large groups. */
  readonly delivery: {
    readonly title: string;
    readonly direct: string;
    readonly beacon: string;
    /** What turning it on gives and what the Beacon then sees, before the button. */
    readonly offer: string;
    readonly use: string;
    /** Everyone's view while it is on. */
    readonly via: (host: string) => string;
    readonly stop: string;
    readonly stopCost: string;
    /** This device's switch for alerts while the app is closed, and what turning it on reveals (ADR-0332 rule 6). */
    readonly alerts: string;
    readonly alertsHint: string;
  };
  /** Topics of a group (ADR-0412). */
  readonly topics: {
    /** Names the row of topic buttons. */
    readonly label: string;
    readonly all: string;
    /** The sheet and button that start one. */
    readonly create: string;
    readonly createButton: string;
    readonly name: string;
    readonly tooLong: string;
    readonly options: (title: string) => string;
    readonly rename: string;
    readonly resolve: string;
    readonly reopen: string;
    readonly resolved: string;
    readonly archive: string;
    readonly archiveNote: string;
    readonly close: string;
    readonly openTopic: (title: string) => string;
    /** The button and sheet every member has: follow, mute, and who moderates (ADR-0434). */
    readonly view: (title: string) => string;
    readonly follow: string;
    readonly mute: string;
    readonly followNote: string;
    readonly mutedMark: string;
    readonly moderators: string;
    readonly moderatorsNote: string;
    readonly addModerator: string;
    readonly removeModerator: (name: string) => string;
    readonly move: string;
    readonly noTopic: string;
    readonly moveFailed: string;
    readonly empty: string;
    readonly placeholder: (title: string) => string;
  };
  /** A Room's services and bridges (ADR-0303). Shown only in the engineering build, whose client exposes them. */
  readonly scope: {
    readonly title: string;
    /** The title where the group also has a bridge (engineering builds only, ADR-0345). */
    readonly titleWithBridges: string;
    readonly noServices: string;
    readonly bridges: string;
    readonly version: (n: number) => string;
    /** Two different updates of one service or bridge arrived: it is paused until its owner publishes a new one. */
    readonly frozen: string;
    readonly endpoints: (n: number) => string;
    readonly mappings: (n: number) => string;
    /** Bots (ADR-0446): a member program that reads everything, added from its `om:bot/` link. */
    readonly bot: {
      /** Beside every message a bot wrote. */
      readonly mark: string;
      readonly unnamed: string;
      /** The list of every bot in Settings (ADR-0448). */
      readonly listTitle: string;
      readonly listEmpty: string;
      readonly inGroup: (group: string) => string;
      readonly addedBy: (who: string, date: string) => string;
      /** On the group's first page while it has bots. */
      readonly here: (count: number) => string;
      /** On the same page, for the ones that are paused (ADR-0463). */
      readonly herePaused: (count: number) => string;
      readonly reads: string;
      readonly posts: string;
      readonly silent: string;
      readonly withdrawn: string;
      /** Whoever added it left (ADR-0463): shown to every member. */
      readonly paused: string;
      readonly approve: string;
      readonly approveAsk: (name: string) => string;
      readonly approveNote: string;
      readonly withdraw: string;
      readonly withdrawAsk: (name: string) => string;
      readonly withdrawNote: string;
      readonly add: string;
      readonly link: string;
      readonly linkHint: string;
      readonly check: string;
      readonly confirm: (name: string) => string;
      /** What adding does, said before the yes. */
      readonly warning: string;
      readonly yes: string;
      readonly added: string;
      readonly remove: string;
      readonly removeAsk: (name: string) => string;
      readonly removeNote: string;
      readonly cancel: string;
      /** A one-to-one chat with a bot (ADR-0468): the way in, the question, what it means, and the yes. */
      readonly chatStart: string;
      readonly chatConfirm: (name: string) => string;
      readonly chatWarning: string;
      readonly chatYes: string;
      /** Under the bot's name at the top of that chat. */
      readonly chatLine: string;
    };
  };
  /** Plain words for what Core refused; `code` is its machine code. */
  readonly refused: (code: string) => string;
  /** Said once a step went through, for screen readers. */
  readonly done: {
    readonly created: (group: string) => string;
    readonly invited: string;
    readonly removed: string;
    readonly left: string;
  };
}
