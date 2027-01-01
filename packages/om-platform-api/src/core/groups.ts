import type { ConversationId, Brand, MessageId, ProfileExecutionContext, ProfileId } from "./ids";
import type { AgentAccess, AttachmentView, ListLine, PresentationView, ViewOnceView } from "./views";

/**
 * Ordinary groups (scope `groups`, ADR-0177): the typed steps a client drives and the views it renders.
 *
 * The wire between two devices (`GroupWire`) is Core-internal JSON that the host only carries, never reads or builds. On the
 * network it is Core that seals it (ADR-0189): Invite, Accept and Decline as events on the 1:1, everything else as sealed
 * `GroupTransportFrame`s to a per-Room route; the host driver only deposits and polls what Core made. Do not persist a
 * `GroupWire` yourself, parse it or treat it as a protocol; no second implementation may rely on it.
 */

/** The random ConversationID of a group (hex). Unrelated to any 1:1 conversation id. */
export type GroupId = Brand<string, "GroupId">;
export const asGroupId = (v: string): GroupId => v as GroupId;

/** Core-internal and opaque: carry it as the reply's `out` says and hand it to `receive`; never inspect it. */
export interface GroupWire { readonly t: string; readonly [field: string]: unknown }

/** A KeyPackage release of one of this person's other devices (own-device sync delivers it). Opaque to the UI. */
export interface GroupDeviceRelease { readonly device: string; readonly keyPackage: string; readonly pk: string }

/** One typed step of the person. `relationshipId`s are the 1:1 conversation ids; only an active one may be invited. */
export type GroupIntent =
  | { readonly kind: "create"; readonly name: string; readonly relationshipIds: readonly ConversationId[] }
  | { readonly kind: "invite"; readonly conversationId: GroupId; readonly relationshipId: ConversationId }
  | { readonly kind: "ask_to_rejoin"; readonly relationshipId: ConversationId; readonly roomHint: string }
  | { readonly kind: "resolve_rejoin"; readonly requestId: string; readonly agree: boolean }
  | { readonly kind: "accept"; readonly inviteId: string; readonly siblings?: readonly GroupDeviceRelease[] }
  | { readonly kind: "decline"; readonly inviteId: string }
  | { readonly kind: "leave"; readonly conversationId: GroupId }
  /**
   * ADR-0330: raise the Room's limit in place (profile 3 to 4). Only the coordinator sends it, and Core refuses it `large_rooms_off`
   * unless the runtime was started with the engineering option `largeRooms` (off in every release; no screen offers it).
   */
  | { readonly kind: "raise_limit"; readonly conversationId: GroupId }
  /**
   * ADR-0331: refresh this device's own keys in a profile-4 Room now. Refused `large_rooms_off` as above and `key_update_not_allowed`
   * in any other Room; the host driver also sends these by itself when they fall due.
   */
  | { readonly kind: "update_keys"; readonly conversationId: GroupId }
  /** `account` is the AccountID (hex) of the person to remove. */
  | { readonly kind: "remove"; readonly conversationId: GroupId; readonly account: string }
  | { readonly kind: "send_text"; readonly conversationId: GroupId; readonly text: string }
  /** A text that answers `replyTo`, a message of this Room. Refused `not_found` when it is not one (D143). */
  | { readonly kind: "send_reply"; readonly conversationId: GroupId; readonly text: string; readonly replyTo: string }
  /** A text with mentions (ADR-0222): each names a code-point range of `text` and a current member of the Room; refused `bad_mention` otherwise. */
  | { readonly kind: "send_mentions"; readonly conversationId: GroupId; readonly text: string; readonly replyTo?: string; readonly mentions: readonly GroupMentionInput[] }
  /** Create a poll (ADR-0223): 2 to 12 options; `maxSelections` only for `multiple`. */
  | { readonly kind: "create_poll"; readonly conversationId: GroupId; readonly question: string; readonly options: readonly string[]; readonly multiple: boolean; readonly maxSelections?: number; readonly visibility: PollVisibility }
  /** Our vote in a poll of the Room: the chosen option ids; empty takes the vote back. The latest vote of a member counts. */
  | { readonly kind: "vote_poll"; readonly conversationId: GroupId; readonly pollId: string; readonly optionIds: readonly number[] }
  /** Close a poll: its author, or a member who may moderate. Votes ordered after the close are ignored. */
  | { readonly kind: "close_poll"; readonly conversationId: GroupId; readonly pollId: string }
  /** Set or remove our reaction `key` on a message of the Room (`reaction.set`). */
  | { readonly kind: "set_reaction"; readonly conversationId: GroupId; readonly messageId: string; readonly key: string; readonly present: boolean }
  /** Replace the text of our own message; refused `not_author` for another member's (`message.edit`). */
  | { readonly kind: "edit_message"; readonly conversationId: GroupId; readonly messageId: string; readonly text: string }
  /** Delete our own message for everyone in the Room; refused `not_author` for another member's (`message.delete`). */
  | { readonly kind: "delete_message"; readonly conversationId: GroupId; readonly messageId: string }
  /**
   * Room topics (ADR-0303 slice 1, ADR-0412).
   * Creating a topic needs `room.create_topic`; renaming or changing its status, its creator or `room.manage_topics`; moving
   * a message, its author or `room.manage_topics`.
   */
  | { readonly kind: "create_topic"; readonly conversationId: GroupId; readonly title: string }
  | { readonly kind: "rename_topic"; readonly conversationId: GroupId; readonly topicId: string; readonly title: string }
  | { readonly kind: "set_topic_status"; readonly conversationId: GroupId; readonly topicId: string; readonly status: GroupTopicStatus }
  | { readonly kind: "send_in_topic"; readonly conversationId: GroupId; readonly topicId: string; readonly text: string; readonly replyTo?: string; readonly mentions?: readonly GroupMentionInput[] }
  | { readonly kind: "move_to_topic"; readonly conversationId: GroupId; readonly messageId: string; readonly topicId?: string }
  /** Pin or unpin a message for everyone in the Room (`pin.set`); needs `room.pin` (ADR-0366 point 5). */
  | { readonly kind: "set_pin"; readonly conversationId: GroupId; readonly messageId: string; readonly present: boolean }
  /** Remove another member's message for everyone; needs `room.redact_others` (ADR-0366 point 4). One's own is `delete_message`. */
  | { readonly kind: "redact"; readonly conversationId: GroupId; readonly messageId: string }
  /** Remove every message `account` posted since `sinceMs` (this device's clock); needs `room.redact_others` (ADR-0369). */
  | { readonly kind: "remove_recent_messages"; readonly conversationId: GroupId; readonly account: string; readonly sinceMs: number }
  /** Where an admin approves each new person: let in, or not, an invited person who accepted (`GroupDetailView.joinRequests`). */
  | { readonly kind: "approve_join" | "decline_join"; readonly inviteId: string }
  /**
   * Make a link by which people ask to join (ADR-0373). `name` is what it says to whoever opens it; `expires` (seconds) is at
   * most 366 days ahead; without `maxUses` any number of people may join. Answers `link_made`; the text to share is in
   * `GroupDetailView.links` once the group has it. In a group without admin approval the first link turns approval on.
   */
  | { readonly kind: "link_create"; readonly conversationId: GroupId; readonly name: string; readonly expires: number; readonly maxUses?: number | null }
  /** End a link (`GroupLinkView.canEnd`). */
  | { readonly kind: "link_end"; readonly conversationId: GroupId; readonly joinRef: string }
  /** Offer to answer another admin's link too, so that it works while they are away (`GroupLinkView.canHelp`). */
  | { readonly kind: "link_help"; readonly conversationId: GroupId; readonly joinRef: string }
  /** Ask to join through a link this person opened. Nothing is sent before this. Answers `link_asked`. */
  | { readonly kind: "link_join"; readonly text: string }
  /** Withdraw a request made through a link, or take one that is over from the list. */
  | { readonly kind: "link_cancel"; readonly inviteId: string }
  /**
   * Communities (ADR-0415). `community_create` answers `community_made`. Only its maker adds or removes groups; a group is
   * added by someone who may edit its profile, who also takes it out (`community_leave`). Only members receive the
   * community: someone in one of its groups asks with `community_join`, and leaves with `community_quit`.
   */
  | { readonly kind: "community_create"; readonly name: string }
  | { readonly kind: "community_add"; readonly spaceId: string; readonly conversationId: GroupId; readonly announcements: boolean }
  | { readonly kind: "community_remove"; readonly spaceId: string; readonly conversationId: GroupId }
  | { readonly kind: "community_rename"; readonly spaceId: string; readonly name: string }
  | { readonly kind: "community_remove_member" | "community_add_back"; readonly spaceId: string; readonly account: string }
  | { readonly kind: "community_make_admin" | "community_drop_admin"; readonly spaceId: string; readonly account: string }
  | { readonly kind: "community_resolve"; readonly spaceId: string; readonly keep: string }
  | { readonly kind: "community_leave"; readonly conversationId: GroupId }
  | { readonly kind: "community_join"; readonly conversationId: GroupId }
  | { readonly kind: "community_quit"; readonly spaceId: string }
  /**
   * Room services and bridges (ADR-0303 slice 3, wire ADR-0307), engineering builds only. `object` 1 is a service, 2 a
   * bridge; byte strings are hex. Core checks each exactly as every member will and refuses with a reason before sending.
   */
  | { readonly kind: "publish_scope_head"; readonly conversationId: GroupId; readonly object: 1 | 2; readonly signed: string }
  | { readonly kind: "announce_scope_record"; readonly conversationId: GroupId; readonly object: 1 | 2; readonly record: string; readonly head?: string }
  /**
   * Admit a service (`object` 1) or bridge (2) whose head the Room holds, with one KeyPackage (hex) per endpoint, or remove
   * one with all its endpoints (ADR-0309, engineering builds only). People cannot be added while the Room holds one.
   */
  | { readonly kind: "admit_scope_member"; readonly conversationId: GroupId; readonly object: 1 | 2; readonly id: string; readonly keyPackages: readonly string[] }
  /** Add the bot a link names, with the card `botFromLink` fetched (ADR-0446). The person adding it becomes its controller. */
  | { readonly kind: "add_bot"; readonly conversationId: GroupId; readonly link: string; readonly blob: string }
  | { readonly kind: "remove_scope_member"; readonly conversationId: GroupId; readonly object: 1 | 2; readonly id: string }
  | { readonly kind: "withdraw_bot_key"; readonly conversationId: GroupId; readonly id: string }
  /** Let a paused bot read and post again (ADR-0463, `GroupScopeView.canApprove`). The person approving it answers for it from then on. */
  | { readonly kind: "approve_bot"; readonly conversationId: GroupId; readonly id: string }
  /** The host reports that the prepared Commit was published to its group (progress only: Core accepts its own Commit itself, ADR-0189 section 2). */
  | { readonly kind: "commit_published"; readonly intentId: string }
  /** Create a Room from a protection level (1 Recommended, 2 Hardened, 3 Maximum Privacy). `create` is Recommended. */
  | { readonly kind: "create_with_protection"; readonly name: string; readonly relationshipIds: readonly ConversationId[]; readonly protection: GroupProtectionLevel; readonly adminsOnly?: boolean }
  /** Change one Room setting. Anything that loosens the Room is refused `loosening_needs_confirmation` unless `confirmed` (ADR-0189 section 3). */
  | { readonly kind: "room_setting"; readonly conversationId: GroupId; readonly setting: GroupRoomSetting; readonly confirmed?: boolean }
  /**
   * ADR-0332: deliver the group through a queue on the person's own Beacon (`on`), or directly again. Asked only after the
   * screen said what the Beacon then sees. The host driver makes the queue; refused `no_beacon`, `beacon_too_old`,
   * `beacon_full` or `unavailable` when it cannot.
   */
  | { readonly kind: "group_delivery"; readonly conversationId: GroupId; readonly on: boolean }
  /**
   * ADR-0332 rule 6: alerts from a group on a queue while the app is closed, for this device only, off until chosen. The group's
   * Beacon is then given the address of this device's own Beacon. Refused `delivery_direct` where the group names no queue.
   */
  | { readonly kind: "group_alerts"; readonly conversationId: GroupId; readonly on: boolean }
  /**
   * Group calls (ADR-0293, ADR-0300): refused `unsupported` unless the host turned group calls on, as production and release builds do (ADR-0340). Join the Room's
   * call `callId`, or start one when it is absent (whoever may send messages, ADR-0382, else `not_authorized`).
   */
  | { readonly kind: "join_call"; readonly conversationId: GroupId; readonly callId?: string; readonly mediaFlags?: number }
  | { readonly kind: "leave_call"; readonly conversationId: GroupId; readonly callId: string }
  /** The host's periodic call tick: catch up with Room changes, rekey where the participants changed, drop expired held key messages. */
  | { readonly kind: "call_tick" }
  /** Seal one direct-connection offer, answer or ICE update for the joined device `to` and send it into the Room (ADR-0300 rule 3). */
  | {
      readonly kind: "describe_call";
      readonly conversationId: GroupId;
      readonly callId: string;
      readonly to: string;
      readonly descriptionKind: GroupCallDescriptionKind;
      readonly description: string;
    }
  /** As the forwarding host, seal the joined device `to` its seat in the forwarding room (ADR-0305 rule 4). Seat 0 is this device; `capability` is hex. */
  | {
      readonly kind: "forward_call";
      readonly conversationId: GroupId;
      readonly callId: string;
      readonly to: string;
      readonly home: string;
      readonly roomId: string;
      readonly capability: string;
      readonly index: number;
      readonly roster: readonly GroupCallForwardSeat[];
    };

/** One seat of a forwarded call: its index on the host's Home and the participation (device and join number) that holds it. */
export interface GroupCallForwardSeat { readonly index: number; readonly device: string; readonly join: number }

/** 1 Recommended, 2 Hardened, 3 Maximum Privacy (`group-policy.security_profile`). */
export type GroupProtectionLevel = 1 | 2 | 3;

/** One Room setting: a whole protection level, or one field by its code (see `GroupProtectionView`). `disappearing_timer` is seconds, `null` off. */
export type GroupRoomSetting =
  | { readonly protection: GroupProtectionLevel }
  | { readonly join_rule: number }
  | { readonly new_device_policy: number }
  | { readonly history_policy: number }
  | { readonly members_may_invite: boolean }
  /** Whether everyone can send messages; `false` is only admins. Never a loosening. */
  | { readonly members_may_send: boolean }
  /** Rename the group and describe it; an empty description removes it. */
  | { readonly profile: { readonly name: string; readonly description: string } }
  /** The group's photo, prepared on the device as a profile photo is (hex `data`); both `null` removes it (ADR-0437). */
  | { readonly photo: { readonly media_type: string | null; readonly data: string | null } }
  /** Give the member `account` (hex) the admin role, or take it away. */
  | { readonly admin: { readonly account: string; readonly admin: boolean } }
  /** Put the member `account` (hex) in charge beside whoever is (ADR-0367): what the last person in charge does before leaving. */
  | { readonly successor: { readonly account: string } }
  /** One thing every member may or may not do (ADR-0369); sending and adding people have their own settings above. */
  | { readonly members_may: { readonly right: GroupMemberRight; readonly allowed: boolean } }
  /** Make `account` an admin with exactly these rights and this title (`""`: none), or change both (ADR-0369). */
  | { readonly admin_rights: { readonly account: string; readonly rights: readonly GroupAdminRight[]; readonly title: string } }
  /** Take `account` out of charge; they keep their role. The last person in charge cannot be taken out. */
  | { readonly remove_owner: { readonly account: string } }
  /** Pause the member `account` (hex) until about `until` (seconds, at most 366 days ahead), or end it with `null` (ADR-0371). */
  | { readonly timeout: { readonly account: string; readonly until: number | null } }
  /** Seconds between two messages of one member, 1 to 86400; `null` off (ADR-0371). Each member's own app keeps it; nobody else can. */
  | { readonly slow_mode: number | null }
  /** Make `account` (hex) a moderator of the topic `topic`, or no longer one (ADR-0434). */
  | { readonly topic_moderator: { readonly topic: string; readonly account: string; readonly on: boolean } }
  /** What the member `account` (hex) may not do: exactly these, none to lift them all (ADR-0371). `until` as for `ban`. */
  | { readonly limits: { readonly account: string; readonly limits: readonly GroupLimit[]; readonly until?: number | null } }
  /**
   * Block `account` (hex) from the group, which takes a member out, or lift it (ADR-0371). `until` (seconds) is when an
   * admin's device lifts it, at most 366 days ahead; without it somebody does.
   */
  | { readonly ban: { readonly account: string; readonly banned: boolean; readonly until?: number | null } }
  | { readonly disappearing_timer: number | null }
  /** The queue of a Beacon the group is delivered through (ADR-0332); all `null` is directly again. Set by the host driver. */
  | { readonly delivery: { readonly url: string | null; readonly queue: string | null; readonly cap: string | null } };

/** `upload` is photos, voice and files; `change_info` the group's name and description. */
export type GroupMemberRight = "upload" | "react" | "pin" | "change_info";
/**
 * One thing a limited member may not do (ADR-0371). `post`: messages, replies, polls, starting calls; `upload`: photos, voice
 * and files; `react`: reactions and votes; `links`: messages and polls with a link (`http://`, `https://`, `www.`).
 */
export type GroupLimit = "post" | "upload" | "react" | "links";
/** `remove_people` also covers blocking, pausing, limits and slow mode (ADR-0371); `add_people` is invite and let in; `add_admins` makes others admins with no more than one's own rights. */
export type GroupAdminRight =
  | "change_info" | "delete_messages" | "remove_people" | "add_people" | "pin" | "disappearing_messages" | "topics" | "add_admins";
/** An invited person who accepted and waits for this person's yes. */
export interface GroupJoinRequestView {
  readonly inviteId: string;
  readonly account: string;
  readonly display: string | null;
  /** The member who invited them, when that was somebody else (ADR-0372). Missing on older Core builds. */
  readonly invitedBy?: string | null;
  readonly invitedByDisplay?: string | null;
  /** They asked through this link of the group (its `joinRef`), and call themselves `claimedName`: nobody has checked that. */
  readonly link?: string | null;
  readonly claimedName?: string | null;
  /** A member's other device, not a new person (ADR-0380). Missing on older Core builds. */
  readonly ownDevice?: boolean;
}

/**
 * Why another device of this person is not in the group yet (ADR-0380): it is being added, `waitingFor` have apps that are too old or
 * were not opened since, an admin has to approve it, a service is in the group, or that device has not answered.
 */
export interface GroupOwnDeviceView {
  readonly state: "adding" | "apps" | "admin" | "service" | "device";
  readonly waitingFor: readonly { readonly account: string; readonly display: string | null; readonly you: boolean }[];
}

/** One link of the group (ADR-0373), as every member sees it. */
export interface GroupLinkView {
  readonly joinRef: string;
  /** The admin who made it. */
  readonly issuer: string;
  readonly issuerDisplay: string | null;
  readonly mine: boolean;
  /** Seconds. */
  readonly expiresAt: number;
  /** How many people may join by it; `null`: any number. */
  readonly maxUses: number | null;
  readonly uses: number;
  /** What to share. Only on a device that answers the link, once its Beacon has it; `null` until then and elsewhere. It changes when somebody starts to help. */
  readonly text: string | null;
  /** Being made: the group does not have it yet. */
  readonly pending: boolean;
  readonly canEnd: boolean;
  readonly canHelp: boolean;
  /** This person offered to help, and the maker's device has not answered. */
  readonly helpAsked: boolean;
  /** The accounts whose Beacons answer it, as far as this device knows. */
  readonly answeredBy: readonly string[];
}

/** What a link says to whoever opens it, read on this device alone: nothing is sent (ADR-0373). */
export interface GroupLinkPreview {
  /** The maker's word: nobody has checked it. */
  readonly name: string;
  /** Seconds. */
  readonly expiresAt: number;
  readonly state: "open" | "expired" | "already_member" | "asked";
  /** The group, for `already_member`. */
  readonly conversationId: GroupId | null;
  /** The request, for `asked`. */
  readonly inviteId: string | null;
}

/**
 * One of this person's own invitations into a group that is not finished (ADR-0372).
 * - `invited`: they have not answered.
 * - `accepted`: they said yes, and are being added or wait for this person's own yes.
 * - `waiting_for_admin`: they said yes; this device asks the admins' devices to add them.
 * - `needs_admin_invite`: they said yes with an app too old to prove it, so only an admin can invite them.
 * - `expired`: nobody added them within 14 days; they can be invited again.
 */
export interface GroupInvitationView {
  readonly inviteId: string;
  readonly account: string;
  readonly display: string | null;
  readonly state: "invited" | "accepted" | "waiting_for_admin" | "needs_admin_invite" | "expired";
}

export type GroupIntentKind = GroupIntent["kind"];

/** What happened; the UI owns the words. */
export type GroupEvent =
  | { readonly kind: "rejoin_changed" }
  | { readonly kind: "device_removed"; readonly conversationId: GroupId }
  | { readonly kind: "created"; readonly conversationId: GroupId }
  | { readonly kind: "invite_sent" | "invite_received" | "invite_accepted" | "invite_declined"; readonly inviteId: string }
  /** A Commit was prepared and is durable; the driver carries it and Core accepts it itself (ADR-0189 section 2). Progress only. */
  | { readonly kind: "commit_prepared"; readonly intentId: string }
  /** The person accepted but the Add cannot be prepared yet (for example `not_authorized`); the invitation stays accepted. */
  | { readonly kind: "admit_blocked"; readonly inviteId: string; readonly reason: string }
  /** The person accepted, and this device asks an admin's device to add them (ADR-0372). */
  | { readonly kind: "waiting_for_admin"; readonly inviteId: string }
  /** This person made a link, or asked to join through one (ADR-0373). */
  | { readonly kind: "link_made"; readonly conversationId: GroupId; readonly joinRef: string }
  | { readonly kind: "link_asked"; readonly inviteId: string }
  | { readonly kind: "community_made"; readonly spaceId: string }
  | { readonly kind: "community_changed"; readonly conversationId: GroupId }
  | { readonly kind: "member_added" | "member_removed"; readonly conversationId: GroupId; readonly account: string }
  | { readonly kind: "joined" | "no_longer_member"; readonly conversationId: GroupId }
  | { readonly kind: "message_sent"; readonly conversationId: GroupId; readonly id: string }
  /** Earlier messages a member shared with this device were checked and kept (ADR-0431). */
  | { readonly kind: "history_received"; readonly conversationId: GroupId }
  | { readonly kind: "message_received"; readonly conversationId: GroupId; readonly id: string; readonly senderAccount: string }
  /** A reaction, an edit or a delete was applied to the message `id` (ours or received). */
  | { readonly kind: "message_changed"; readonly conversationId: GroupId; readonly id: string }
  /** Something arrived that nothing of ours precedes or authorizes; nothing changed. */
  | { readonly kind: "dropped"; readonly reason: string }
  /** A topic of the Room was created, renamed or changed status (ADR-0303, ADR-0412). */
  | { readonly kind: "topics_changed"; readonly conversationId: GroupId }
  /** A service or bridge head or record of the Room was accepted (ADR-0303 slice 3, engineering builds only). */
  | { readonly kind: "scope_changed"; readonly conversationId: GroupId }
  /** This device's admit of a service or bridge was accepted: the host carries `welcome` and `state` (hex) to its endpoints (ADR-0309). */
  | { readonly kind: "scope_member_welcome"; readonly conversationId: GroupId; readonly object: 1 | 2; readonly id: string; readonly welcome: string; readonly state: string }
  /** A service or bridge left the Room with all of its endpoints (ADR-0309). */
  | { readonly kind: "scope_member_removed"; readonly conversationId: GroupId; readonly object: 1 | 2; readonly id: string }
  /** A frame names a device whose account head is missing or stale: it is kept (bounded, expiring) and retried; nothing was accepted. */
  | { readonly kind: "held"; readonly reason: string }
  /** A Room setting changed (on this device too): who and what; every loosening is marked. Never silent. */
  | { readonly kind: "policy_changed"; readonly conversationId: GroupId; readonly byAccount: string; readonly changes: readonly GroupSettingChange[] }
  /** A queued Room setting could not be carried out (for example the person lost the capability meanwhile). */
  | { readonly kind: "room_setting_blocked"; readonly conversationId: GroupId; readonly reason: string }
  /** The group's Beacon is not taking or giving messages (`down`), or takes them again; `waiting`: they wait for Wi-Fi. */
  | { readonly kind: "delivery_down"; readonly conversationId: GroupId; readonly down: boolean; readonly waiting: boolean }
  /** This device's own Commit lost a same-parent race or its parent moved: nothing of it was merged. */
  | { readonly kind: "commit_superseded"; readonly intentId: string }
  /** This device is on the losing side of two changes made at once (ADR-0367). Core repairs it; nothing to show yet. */
  /** This device is on the branch of the group that counts again (ADR-0367). */
  | { readonly kind: "caught_up"; readonly conversationId: GroupId }
  | { readonly kind: "behind"; readonly conversationId: GroupId }
  /** A relay refused a deposit for good, so that frame will not arrive ("could not deliver"); never silent. The wording is for the client. */
  | { readonly kind: "undeliverable"; readonly count: number }
  /** A group call in the Room changed (someone joined or left, or a key changed): read `calls` again and take the keys. */
  | { readonly kind: "call_changed"; readonly conversationId: GroupId; readonly callId: string };

/**
 * One group call as this device sees it. Of several calls of a group Core lists the one to show first (ADR-0383 decision 5). `others` are the DeviceIDs (hex) in the call besides this one; `accounts` holds, in the
 * same order, the account (hex) this device's Room directory holds for each, or `null`. For showing who is there only. Never a key.
 */
export interface GroupCallView {
  readonly callId: string;
  readonly joined: boolean;
  readonly others: readonly string[];
  readonly accounts: readonly (string | null)[];
  /**
   * In the same order, whether each device belongs to an accepted contact (an Active, unblocked relationship; ADR-0300 rule 2).
   * Only then may the host offer it direct candidates; a missing entry means not a contact.
   */
  readonly contacts?: readonly boolean[];
  /** In the same order, each device's join number, and this device's own while joined: a forwarding host seats participations (ADR-0305 rule 4). */
  readonly joins?: readonly number[];
  readonly join?: number | null;
  /** The device this device saw start the call, first in the host order (ADR-0305 rule 5); absent when it came late. */
  readonly starter?: string | null;
}

/**
 * One change to the SFrame keys the media layer holds for a group call (ADR-0293). `base` is a one-shot writable copy: import it and
 * clear it. `send` is this device's current sending key; `receive` is a key of another joined device; `forget` drops a device's keys.
 */
export type GroupCallKeyChange =
  | { readonly kind: "send"; readonly conversationId: GroupId; readonly callId: string; readonly kid: bigint; readonly base: Uint8Array }
  | { readonly kind: "receive"; readonly conversationId: GroupId; readonly callId: string; readonly sender: string; readonly kid: bigint; readonly base: Uint8Array }
  | { readonly kind: "forget"; readonly conversationId: GroupId; readonly callId: string; readonly sender: string }
  /** A direct-connection offer, answer or ICE update from `sender`, opened by Core (ADR-0300 rule 3). */
  | {
      readonly kind: "description";
      readonly conversationId: GroupId;
      readonly callId: string;
      readonly sender: string;
      readonly descriptionKind: GroupCallDescriptionKind;
      readonly description: string;
    }
  /**
   * The forwarding host's grant from `sender`, opened and checked by Core (ADR-0305 rules 4 and 5): publish and pull through
   * `home` with `capability` (a fresh copy the media layer uses as a bearer secret and then clears). It replaces any earlier grant
   * in this call; a `forget` of `sender` ends it.
   */
  | {
      readonly kind: "forward";
      readonly conversationId: GroupId;
      readonly callId: string;
      readonly sender: string;
      readonly home: string;
      readonly roomId: string;
      readonly capability: Uint8Array;
      readonly index: number;
      readonly roster: readonly GroupCallForwardSeat[];
    };

export type GroupCallDescriptionKind = "offer" | "answer" | "ice_update";

/** One visible difference between two states of a Room (`field`: join_rule, new_device_policy, history_policy, members_may_invite, members_may_send, members_may_upload, members_may_react, members_may_pin, members_may_change_info, admin_rights, disappearing_timer, security_profile, link_added, link_ended). */
export interface GroupSettingChange { readonly field: string; readonly from: string; readonly to: string; readonly loosened: boolean }
/** One announced change of a Room's settings, kept so it is never silent. */
export interface GroupNoticeView { readonly atMs: number; readonly byAccount: string; readonly changes: readonly GroupSettingChange[] }

/** Where an outbound goes: over the 1:1 relationship (the host fans out to the person's devices), or to one member device. */
export type GroupTarget =
  | { readonly relationship: ConversationId }
  | { readonly device: string; readonly account: string };

export interface GroupOutbound { readonly to: GroupTarget; readonly wire: GroupWire }

/** What the transport authenticated about whoever sent a wire. */
export type GroupSender = { readonly relationship: ConversationId } | { readonly device: string };

/** One step's answer: events to show and outbounds to send once the step is durable, or a typed refusal (nothing changed). */
export type GroupStep =
  | { readonly ok: true; readonly events: readonly GroupEvent[]; readonly out: readonly GroupOutbound[] }
  | { readonly ok: false; readonly refused: string };

export interface GroupSummaryView {
  readonly conversationId: GroupId;
  readonly name: string;
  readonly members: number;
  readonly invited: number;
  readonly epoch: number;
  /** Present while this device holds the group's photo, and changes with it (ADR-0437). */
  readonly photoTag?: string;
}
export interface GroupMemberView {
  readonly account: string;
  readonly roles: readonly string[];
  /** An invited person is shown, but is not in the group. */
  readonly status: "member" | "invited";
  /**
   * The name this device's own contact list gives that account, as the 1:1 chat shows it (ADR-0189: no new metadata; a name is
   * never sent and never read from the Room). `null` when this device has no contact for the account: say "Someone", never guess.
   */
  readonly display: string | null;
  /** This account is the person using this device (`display` is then `null`; the client says "You"). */
  readonly you: boolean;
  /** Core's answer for the person using this device: they may make this member an admin, or take that away. */
  readonly canMakeAdmin?: boolean;
  readonly canRemoveAdmin?: boolean;
  /** Holds the admin role or a role of their own (ADR-0369). The fields from here on are missing on older Core builds. */
  readonly admin?: boolean;
  /** In charge of the group. */
  readonly owner?: boolean;
  readonly title?: string | null;
  /** What they can do as an admin; empty for a member. */
  readonly rights?: readonly GroupAdminRight[];
  /** The rights this person may give this member now: show no other tick. */
  readonly canGive?: readonly GroupAdminRight[];
  /** `successor` is how a second owner is made; `remove_owner` how one is taken out. */
  readonly canMakeOwner?: boolean;
  readonly canRemoveOwner?: boolean;
  /** This person may block this member now (setting `ban`), which takes them out (ADR-0371). */
  readonly canBlock?: boolean;
  /** Paused until about then (seconds): an admin's device ends it after that time, not the clock. `null`: not paused. */
  readonly pausedUntil?: number | null;
  /** This person may pause this member, or end their pause (setting `timeout`). */
  readonly canPause?: boolean;
  /** What this member may not do, and until about when (seconds; `null`: until somebody lifts it). */
  readonly limits?: readonly GroupLimit[];
  readonly limitsUntil?: number | null;
  /** This person may change that (setting `limits`). */
  readonly canLimit?: boolean;
}
/** Someone who cannot be let into the group until the block is lifted (ADR-0371). Every member may see it. */
export interface GroupBlockedView {
  readonly account: string;
  readonly display: string | null;
  /** Seconds; about when an admin's device lifts it. `null`: until somebody does. */
  readonly until: number | null;
  readonly canUnblock: boolean;
}
/** An account named in the Room's messages or notices that is no longer on its member list (removed or left), so older lines keep their name. */
export interface GroupFormerView { readonly account: string; readonly display: string | null; readonly you: boolean }
/** The Room's protection fields in codes (the client words them; `custom` shows "Custom"). */
export interface GroupProtectionView {
  readonly profile: number;
  readonly custom: boolean;
  readonly joinRule: number;
  readonly newDevicePolicy: number;
  readonly historyPolicy: number;
  readonly membersMayInvite: boolean;
  /** `false`: only admins can send messages. Missing on older Core builds (everyone can). */
  readonly membersMaySend?: boolean;
  /** What else every member may do (ADR-0369). Missing on older Core builds. */
  readonly membersMay?: readonly GroupMemberRight[];
  readonly disappearingTimer: number | null;
}
/** A group in a community (ADR-0415). `link`: its join link, for someone who is not in it. */
export interface CommunityGroupView {
  readonly conversationId: GroupId;
  readonly name: string;
  readonly announcements: boolean;
  readonly joined: boolean;
  readonly link: string | null;
}
/** A community this person made, or one a group of theirs is part of. */
export interface CommunityView {
  readonly id: string;
  readonly name: string;
  /** This person is one of its admins and may change it. */
  readonly mine: boolean;
  readonly groups: readonly CommunityGroupView[];
  /** For an admin: the admins, this person among them (`me`), the other people in it and those taken out, by account;
   * `name` is this device's contact name (ADR-0424, ADR-0467). */
  readonly people?: readonly CommunityPersonView[];
  /** Two admins changed it at once: only removals until an admin keeps one of `choices` (ADR-0467). */
  readonly onHold?: boolean;
  /** For an admin while on hold: the versions that can be kept. `id` is what `community_resolve` takes. */
  readonly choices?: readonly {
    readonly id: string;
    readonly name: string;
    readonly by: CommunityPersonView;
    readonly admins: readonly CommunityPersonView[];
    readonly groups: readonly string[];
  }[];
}
/** Someone in a community, as its admins see them. */
export interface CommunityPersonView {
  readonly account: string;
  readonly name?: string;
  readonly removed: boolean;
  readonly admin?: boolean;
  readonly me?: boolean;
  /** `false`: an admin made before this person, whom they cannot take out. */
  readonly removable?: boolean;
}

export interface GroupDetailView {
  readonly summary: GroupSummaryView;
  /**
   * The community this group is part of. `member`: this person runs it or is in it, so `communities` lists it. `asked`:
   * they asked to join and its maker's device has not answered.
   */
  readonly community?: { readonly id: string; readonly name: string; readonly member?: boolean; readonly asked?: boolean };
  readonly people: readonly GroupMemberView[];
  /** Members whose AI agent can read this group, or send in it (ADR-0421), this person first. Absent when none. */
  readonly agents?: readonly { readonly account: string; readonly access: AgentAccess; readonly you: boolean }[];
  /** Accounts that appear in this Room's messages and notices but are not in `people`. */
  readonly former: readonly GroupFormerView[];
  /** False while a Commit is unmerged or this person is leaving. */
  readonly canSend: boolean;
  /** The committed Room state permits posting attachments. Missing on older Core builds. */
  readonly canUpload?: boolean;
  /** This person may send messages in this Room. Unlike `canSend` it is lasting. Missing on older Core builds. */
  readonly canPost?: boolean;
  readonly description?: string | null;
  /** This person may rename the group and describe it. */
  readonly canManageProfile?: boolean;
  /** This person may remove another member's message. */
  readonly canRedact?: boolean;
  /** This person may pin messages for everyone. */
  readonly canPin?: boolean;
  /** The Beacon whose queue delivers the group (ADR-0332), `null` directly. Missing on older Core builds. */
  readonly delivery?: string | null;
  readonly canManageDelivery?: boolean;
  /** This device asks to be alerted by the group while the app is closed. */
  readonly alerts?: boolean;
  /** Devices in the group. */
  readonly devices?: number;
  /** This person may start a topic (ADR-0412). Missing on older Core builds. */
  readonly canCreateTopics?: boolean;
  /** This person may choose who moderates a topic (ADR-0434). */
  readonly canAppointModerators?: boolean;
  /** This person may change what members may do, and remove people (ADR-0369). */
  readonly canManageRoles?: boolean;
  readonly canRemoveMembers?: boolean;
  /** This person may block people who are not in the group; for a member see `GroupMemberView.canBlock` (ADR-0371). */
  readonly canBlock?: boolean;
  readonly blocked?: readonly GroupBlockedView[];
  /** Seconds between two messages of one member; `null` off (ADR-0371). */
  readonly slowMode?: number | null;
  readonly canSlowMode?: boolean;
  /** When this person may send their next message (ms, may be past); sending earlier is refused with `slow_mode`. `null`: now. */
  readonly nextMessageMs?: number | null;
  readonly joinRequests?: readonly GroupJoinRequestView[];
  /** `null` when every device of this person is in the group. Missing on older Core builds. */
  readonly ownDevice?: GroupOwnDeviceView | null;
  /** This person's own unfinished invitations into the group (ADR-0372). Missing on older Core builds. */
  readonly invitations?: readonly GroupInvitationView[];
  /** The group's links, and whether this person may make one (ADR-0373). Missing on older Core builds. */
  readonly links?: readonly GroupLinkView[];
  readonly canMakeLink?: boolean;
  /** This person is the only one in charge, so they choose who takes over before they can leave (ADR-0367). Missing on older Core builds. */
  readonly leaveNeedsSuccessor?: boolean;
  /** What members shared with this device from before it joined (ADR-0431), per sharer. Missing on older Core builds. */
  readonly earlier?: readonly GroupEarlierView[];
  readonly protection: GroupProtectionView;
  /** Services and bridges that are members and read everything (ADR-0309). Missing on older Core builds. */
  readonly automated?: readonly GroupAutomatedMemberView[];
}
/**
 * Messages one member shared with a newcomer. Only `sharedBy` is proven: the writer and time of each message are what that
 * member says. An archive, never part of the group's log: nothing in it can be answered, edited or reacted to.
 */
export interface GroupEarlierView {
  readonly sharedBy: string;
  readonly messages: readonly GroupEarlierMessage[];
}
export interface GroupEarlierMessage {
  readonly id: string;
  /** The account the sharer names as writer; empty when none. */
  readonly claimedAuthor: string;
  readonly claimedTimeS: number;
  readonly text: string;
  readonly attachmentMessageId?: MessageId;
  readonly attachments?: readonly AttachmentView[];
}
export interface GroupAutomatedMemberView {
  readonly kind: "service" | "bridge";
  readonly id: string;
  readonly endpoints: number;
}
export interface GroupInviteView {
  readonly id: string;
  readonly conversationId: GroupId;
  readonly groupName: string;
  readonly dir: "outgoing" | "incoming";
  readonly state: "offered" | "accepted" | "declined" | "admitting" | "done" | "expired";
  readonly relationshipId: ConversationId;
  /** The other person's account (hex): the invitee on an outgoing invitation, the inviter on an incoming one. */
  readonly peerAccount: string;
  readonly createdMs: number;
  /**
   * This person asked to join through a link (ADR-0373): `relationshipId`, `peerAccount` and `conversationId` are then empty and
   * `groupName` is what the link says. `accepted` waits for an admin; `expired` is over, because the link `ended` or because
   * nobody answered in 14 days. `reached`: the request is at a Beacon.
   */
  readonly link?: { readonly joinRef: string; readonly expiresAt: number; readonly reached: boolean; readonly ended: boolean };
}
/**
 * A group invitation a device holds before it has the group module (ADR-0189 section 1.1; D70). Core verified it and keeps it durably;
 * nothing has been accepted and nothing about the person has reached the group. Names are the client's to resolve: the inviter is
 * the contact of `relationshipId`, as the 1:1 chat shows them.
 */
export interface HeldGroupInvitation {
  readonly relationshipId: ConversationId;
  readonly inviteId: string;
  readonly groupName: string;
  /** When this device received it (local clock, display only), or `null` when unknown. */
  readonly receivedMs: number | null;
}
/** What could not be kept because the held queue was full, until the person acknowledges the notice (D71). */
export interface HeldGroupOverflow {
  /** Invitations lost: the person can ask to be invited again. */
  readonly invites: number;
  /** Answers (accept or decline) lost: the person who invited can invite again. */
  readonly replies: number;
}
export interface HeldGroupInvitations {
  readonly invitations: readonly HeldGroupInvitation[];
  readonly overflow: HeldGroupOverflow;
}
/** When a poll's counts are shown: at once, once you have voted, or once it is closed (a display rule, not secrecy: members' devices can read every vote). */
export type PollVisibility = "immediate" | "after_vote" | "after_close";
export interface GroupPollOptionView { readonly id: number; readonly label: string; /** Absent while the counts are not shown to this person. */ readonly count?: number }
export interface GroupPollView {
  readonly options: readonly GroupPollOptionView[];
  readonly multiple: boolean;
  readonly maxSelections?: number;
  readonly visibility: PollVisibility;
  readonly closed: boolean;
  /** How many members have a vote on record; absent while the counts are not shown. */
  readonly voters?: number;
  /** The option ids this person chose. */
  readonly mine: readonly number[];
  /** This person may close it: its author or a member who may moderate. */
  readonly canClose: boolean;
}
export interface GroupMentionInput { readonly start: number; readonly end: number; readonly account: string }
export interface GroupMessageView {
  readonly id: string;
  readonly senderAccount: string;
  readonly senderDevice: string;
  readonly epoch: number;
  readonly text: string;
  readonly atMs: number;
  readonly outgoing: boolean;
  /** Sent by a member's agent by itself (ADR-0421): 1 shows the mark, 2 does not. Absent on a member's own message. */
  readonly agent?: 1 | 2;
  /** Written by a bot, as itself (ADR-0445): always shown as one. */
  readonly automated?: true;
  /** Room-scoped id for the attachment API. */
  readonly attachmentMessageId?: MessageId;
  readonly attachments?: readonly AttachmentView[];
  /** Voice note or link preview, as on a 1:1 message. */
  readonly presentation?: PresentationView;
  /** The local expressive send committed as a plain image and text. */
  readonly expressiveFallback?: true;
  /** Ours, sent by this device from its schedule: it says nothing about what its writer has read since (ADR-0408, ADR-0414). */
  readonly scheduled?: true;
  /** A view-once message (ADR-0404): no file for its sender; `opened` once this person has opened it. */
  readonly viewOnce?: ViewOnceView;
  /** The id of the message this one answers. Whether it is still here is read from the messages the viewer holds. */
  readonly replyTo?: string;
  /** An accepted edit replaced the text. */
  readonly edited?: boolean;
  /** A member who may moderate removed it for everyone; `text` is empty. */
  readonly redacted?: true;
  /** A moderator of the topic it was sent into: this person may remove or move it (ADR-0434). */
  readonly moderatedHere?: boolean;
  /** Ours, dropped from the queue because this person may no longer send it: it did not reach everyone. */
  readonly notSent?: true;
  /** Pinned for everyone: when, by the pinning device's clock (for order only). Absent when not pinned. */
  readonly pinnedAt?: number;
  /** The Room topic it is placed in (ADR-0303, ADR-0412). */
  readonly topicId?: string;
  /** The message whose reply thread this one is in (ADR-0426). */
  readonly threadRootId?: string;
  /** Present when this message is a poll; `text` is then its question. */
  readonly poll?: GroupPollView;
  /** Mentions inside the text: code-point ranges and the member named. Absent when there are none. */
  readonly mentions?: readonly GroupMentionInput[];
  /** The lines of `text` shown as a list (ADR-0150). */
  readonly lists?: readonly ListLine[];
  /** One entry per reaction key: how many members have it set and whether one is you. */
  readonly reactions?: readonly GroupReactionView[];
  /** When this device deletes it, in ms since the epoch (EVENT_MODEL "Expiry", groups); absent when it does not disappear. */
  readonly expiresAt?: number;
}
/** 1 open, 2 resolved, 3 archived. */
export type GroupTopicStatus = 1 | 2 | 3;
/** A Room topic (ADR-0303, ADR-0412). */
export interface GroupTopicView {
  readonly id: string;
  readonly title: string;
  readonly status: GroupTopicStatus;
  /** The creator's account. */
  readonly createdBy: string;
  /** The person using this device may rename it or change its status. */
  readonly canManage: boolean;
  /** Who moderates this topic (accounts, hex; ADR-0434). Missing on older Core builds. */
  readonly moderators?: readonly string[];
  /** The person using this device is one of them. */
  readonly moderating?: boolean;
}
/** A service or bridge as a Room carries it (ADR-0303 slice 3, engineering builds only). */
export interface GroupScopeView {
  readonly object: "service" | "bridge";
  readonly id: string;
  /** Absent while two competing control heads freeze it. */
  readonly headVersion: number | null;
  readonly frozen: boolean;
  readonly usableEndpoints: number;
  /** Runtime time of the last accepted head. */
  readonly observedAtMs: number;
  /** Live installations (a service) or mappings (a bridge) of this Room: [id, latest version]. */
  readonly records: readonly (readonly [string, number])[];
  /** What a service calls itself; a claim, never identity (ADR-0446). Missing on older Core builds. */
  readonly name?: string | null;
  /** A live installation lets this service post. */
  readonly posts?: boolean;
  /** Whoever let this bot in has left, so nobody's messages go to it until an admin approves it again (ADR-0463). */
  readonly paused?: boolean;
  /** It is paused, and the person using this device may approve it. */
  readonly canApprove?: boolean;
  /** The person using this device controls this bot and may withdraw its key (ADR-0447). */
  readonly mine?: boolean;
}
/** A bot's card as its link led to it, or why it could not be read (ADR-0446). */
export type BotFromLink = { readonly ok: true; readonly name: string; readonly blob: string } | { readonly ok: false; readonly refused: string };
export interface GroupReactionView { readonly key: string; readonly count: number; readonly mine: boolean }

export interface GroupRejoinReviewView {
  readonly id: string;
  readonly conversationId: GroupId;
  readonly relationshipId: ConversationId;
  readonly working: boolean;
  readonly canInvite: boolean;
}

export interface GroupRejoinView {
  readonly contacts: readonly ConversationId[];
  readonly pending: readonly { readonly relationshipId: ConversationId; readonly roomHint: string }[];
  readonly reviews: readonly GroupRejoinReviewView[];
}

/**
 * The groups path of a CoreClient. `do` and `receive` resolve once the step is durable; only then may the host send
 * `out`. A client built without a group engine reports `available() === false` and refuses every step
 * `groups_unavailable`.
 */
export interface GroupApi {
  available(): boolean;
  do(ctx: ProfileExecutionContext, intent: GroupIntent): Promise<GroupStep>;
  receive(ctx: ProfileExecutionContext, from: GroupSender, wire: GroupWire): Promise<GroupStep>;
  list(ctx: ProfileExecutionContext): readonly GroupSummaryView[];
  /** `null` when the group is unknown here. */
  get(ctx: ProfileExecutionContext, conversationId: GroupId): GroupDetailView | null;
  invites(ctx: ProfileExecutionContext): readonly GroupInviteView[];
  /** Read a group link; `null` when the text is none, or on a module without links (ADR-0373). */
  linkPreview?(ctx: ProfileExecutionContext, text: string): GroupLinkPreview | null;
  rejoin?(ctx: ProfileExecutionContext): GroupRejoinView;
  messages(ctx: ProfileExecutionContext, conversationId: GroupId): readonly GroupMessageView[];
  /**
   * The Room's topics, and the services and bridges it carries (ADR-0303). Present only on a client over the engineering module
   * (ADR-0299); a release client has neither, so no screen shows them.
   */
  topics?(ctx: ProfileExecutionContext, conversationId: GroupId): readonly GroupTopicView[];
  /** Communities (ADR-0415). Missing on hosts that do not have them. */
  communities?(ctx: ProfileExecutionContext): readonly CommunityView[];
  scope?(ctx: ProfileExecutionContext, conversationId: GroupId): readonly GroupScopeView[];
  /** Fetch the card an `om:bot/` link names, to show whose it is before `add_bot` (ADR-0446). Present only with `scope`. */
  botFromLink?(ctx: ProfileExecutionContext, link: string): Promise<BotFromLink>;
  /** The announced changes of a Room's settings, oldest first. */
  notices(ctx: ProfileExecutionContext, conversationId: GroupId): readonly GroupNoticeView[];
  /**
   * Who changed what (ADR-0369): the notices plus `member_added` (`to` is the account) and `member_removed` (`from`), oldest
   * first. Only what this device saw happen. Missing on older hosts.
   */
  recentChanges?(ctx: ProfileExecutionContext, conversationId: GroupId): readonly GroupNoticeView[];
  /**
   * Host drivers only (the UI never calls it): Core accepts every own Commit whose three conditions hold (ADR-0189 section 2)
   * and releases its Welcome. The driver calls it after every durable step and at start-up.
   */
  settle(ctx: ProfileExecutionContext): Promise<GroupStep>;
  /**
   * Group invitations held before the group module is loaded, and what could not be kept. A base-module query: it works when
   * `available()` is false (that is its point) and is empty once the module has taken the invitations in. Absent on a client
   * with no Core behind it.
   */
  held?(ctx: ProfileExecutionContext): HeldGroupInvitations;
  /** The person read the overflow notice: clears it (durable when this resolves). */
  ackHeldOverflow?(ctx: ProfileExecutionContext): Promise<void>;
  /**
   * Events that happened in the background (a frame arrived, a Commit settled, a Room setting changed, a frame was held), so a
   * screen can tell the person. Present on a client with a host driver; the state itself is always read through the views.
   */
  onEvents?(listener: (profileId: ProfileId, events: readonly GroupEvent[]) => void): () => void;
  /**
   * The change feed (ADR-0209): `listener` is called with the profile whenever Core made a state change durable for it, which is
   * every moment a group view, the invitation lists, the rejoin view or the held invitations could read differently. It carries no
   * content (re-read through the views) and comes from Core's own commit stream, so it never causes or reveals network traffic.
   * Present on a client with a Core behind it; a screen with no feed re-reads on a calm interval instead.
   */
  onChange?(listener: (profileId: ProfileId) => void): () => void;
}
