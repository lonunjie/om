// DEV/TEST ONLY: a simulated `GroupApi` for UI tests (no MLS, no wire, nothing leaves the process). It mirrors the typed
// surface of the real Core (`GroupIntent`, events, views, refusal codes) so screens can be built and tested without the
// engine, which depends on the proposed ADR-0187. Every other person is simulated: `simulateInvite`, `simulateAnswer` and
// `simulateMessage` play what the other side would do. `out` is always empty: the harness has no transport.
import { asGroupId } from "@om/platform-api";
import type {
  MentionInput,
  ConversationId, GroupApi, GroupDetailView, GroupEvent, GroupId, GroupIntent, GroupInviteView, GroupMemberView, GroupMessageView, GroupNoticeView, GroupProtectionView,
  GroupRoomSetting, GroupSettingChange, GroupStep, GroupSummaryView, HeldGroupInvitation, HeldGroupInvitations, HeldGroupOverflow, ProfileExecutionContext, ProfileId,
} from "@om/platform-api";

const SELF = "acct-self";
const hex = (n: number): string => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

interface Member { account: string; status: "member" | "invited"; invite?: string; admin?: boolean }
/** The Room fields of ADR-0189 section 3 (codes as Core's `GroupProtectionView`). */
interface Policy { profile: number; joinRule: number; newDevicePolicy: number; historyPolicy: number; membersMayInvite: boolean; membersMaySend: boolean; timer: number | null }
interface Group { id: GroupId; description?: string; name: string; members: Member[]; messages: GroupMessageView[]; epoch: number; policy: Policy; notices: GroupNoticeView[]; quorum: boolean; canManage: boolean; inCharge: string[]; votes?: Map<string, Map<string, readonly number[]>> }
const BUNDLES: Readonly<Record<number, Policy>> = {
  1: { profile: 1, joinRule: 1, newDevicePolicy: 1, historyPolicy: 1, membersMayInvite: true, membersMaySend: true, timer: null },
  2: { profile: 2, joinRule: 2, newDevicePolicy: 1, historyPolicy: 1, membersMayInvite: false, membersMaySend: true, timer: null },
  3: { profile: 3, joinRule: 2, newDevicePolicy: 2, historyPolicy: 1, membersMayInvite: false, membersMaySend: true, timer: null },
};
const JOIN = (v: number): [string, number] => (v === 1 ? ["invite_only", 1] : v === 2 ? ["admin_approval", 2] : ["open", 0]);
const NEWDEV = (v: number): [string, number] => (v === 2 ? ["admin_approval", 1] : ["automatic", 0]);
const HIST = (v: number): [string, number] => (v === 1 ? ["since_join", 2] : v === 2 ? ["recent_window", 1] : ["full_shared_history", 0]);
const PROF = (v: number): [string, number] => (v === 1 ? ["recommended", 1] : v === 2 ? ["hardened", 2] : v === 3 ? ["maximum_privacy", 3] : ["reserved", 0]);
/** Every visible difference, each marked loosened when the Room became less strict (the same rule as Core's `room::diff`). */
function diffPolicy(b: Policy, a: Policy): GroupSettingChange[] {
  const out: GroupSettingChange[] = [];
  const add = (field: string, from: [string, number], to: [string, number]): void => { out.push({ field, from: from[0], to: to[0], loosened: to[1] < from[1] }); };
  if (b.joinRule !== a.joinRule) add("join_rule", JOIN(b.joinRule), JOIN(a.joinRule));
  if (b.newDevicePolicy !== a.newDevicePolicy) add("new_device_policy", NEWDEV(b.newDevicePolicy), NEWDEV(a.newDevicePolicy));
  if (b.historyPolicy !== a.historyPolicy) add("history_policy", HIST(b.historyPolicy), HIST(a.historyPolicy));
  if (b.profile !== a.profile) add("security_profile", PROF(b.profile), PROF(a.profile));
  if (b.membersMayInvite !== a.membersMayInvite) out.push({ field: "members_may_invite", from: b.membersMayInvite ? "anyone" : "admins_only", to: a.membersMayInvite ? "anyone" : "admins_only", loosened: a.membersMayInvite });
  if (b.membersMaySend !== a.membersMaySend) out.push({ field: "members_may_send", from: b.membersMaySend ? "everyone" : "admins_only", to: a.membersMaySend ? "everyone" : "admins_only", loosened: false });
  if (b.timer !== a.timer) {
    const loosened = b.timer !== null && (a.timer === null || a.timer > b.timer);
    out.push({ field: "disappearing_timer", from: b.timer === null ? "off" : String(b.timer), to: a.timer === null ? "off" : String(a.timer), loosened });
  }
  return out;
}
function applySetting(p: Policy, s: GroupRoomSetting): Policy | null {
  if ("protection" in s) { const bundle = BUNDLES[s.protection]; return bundle === undefined ? null : { ...bundle, membersMaySend: p.membersMaySend }; }
  if ("members_may_send" in s) return { ...p, membersMaySend: s.members_may_send };
  if ("join_rule" in s) return s.join_rule === 1 || s.join_rule === 2 ? { ...p, joinRule: s.join_rule } : null; // `open` is never reachable from here
  if ("new_device_policy" in s) return s.new_device_policy === 1 || s.new_device_policy === 2 ? { ...p, newDevicePolicy: s.new_device_policy } : null;
  if ("history_policy" in s) return s.history_policy === 1 || s.history_policy === 2 || s.history_policy === 3 ? { ...p, historyPolicy: s.history_policy } : null;
  if ("members_may_invite" in s) return { ...p, membersMayInvite: s.members_may_invite };
  return "disappearing_timer" in s ? { ...p, timer: s.disappearing_timer } : null;
}
/** Content sent while the Room's timer is on disappears that long after it was sent (EVENT_MODEL "Expiry", groups). */
const expiringAt = (g: Group, now: number): { expiresAt?: number } => (g.policy.timer === null ? {} : { expiresAt: now + g.policy.timer * 1000 });
interface Invite { id: string; groupId: GroupId; groupName: string; dir: "outgoing" | "incoming"; state: GroupInviteView["state"]; relationshipId: ConversationId; peerAccount: string; createdMs: number }
interface Store { groups: Map<GroupId, Group>; invites: Map<string, Invite>; held: Invite[]; overflow: HeldGroupOverflow }

export interface GroupSim extends GroupApi {
  held(ctx: ProfileExecutionContext): HeldGroupInvitations;
  ackHeldOverflow(ctx: ProfileExecutionContext): Promise<void>;
  /** Someone with an active 1:1 invites this person to a group; returns the invitation id. */
  simulateInvite(ctx: ProfileExecutionContext, relationshipId: ConversationId, name: string): string;
  /**
   * The device has (`true`, the default) or has not (`false`) loaded the group module. Without it every group view is empty and every
   * step is refused `groups_unavailable`, and an invitation that arrives is held (see `held`); loading the module hands the held
   * invitations to the group flow as ordinary pending invitations, never accepted.
   */
  setModuleLoaded(loaded: boolean): void;
  /** "Delete for me" (`ids`) or "clear chat" (`null`) in a group: this device only. `false`: not a group here. */
  dropLocal(ctx: ProfileExecutionContext, conversationId: ConversationId, ids: ReadonlySet<string> | null): boolean;
  /** `SendMessage` into a group (ADR-0414): the new message's id, `false` when refused, `null` when not a group here. */
  sendPlain(ctx: ProfileExecutionContext, conversationId: ConversationId, text: string, scheduled: boolean, extra?: { readonly replyTo?: string; readonly topicId?: string; readonly threadRootId?: string; readonly mentions?: readonly MentionInput[] }): string | false | null;
  /** Invitations that were lost because the held queue was full (what the real Core counts). */
  simulateHeldOverflow(ctx: ProfileExecutionContext, invites: number, replies?: number): void;
  /** The other person answers an invitation this person sent. `false`: no such outgoing invitation. */
  simulateAnswer(ctx: ProfileExecutionContext, inviteId: string, answer: "accept" | "decline"): boolean;
  /**
   * Somebody this person has no 1:1 chat with is in the Room (another member added them): a member with no name on this device, as in a
   * Room of three accounts. `false`: not a group or already there.
   */
  simulateMember(ctx: ProfileExecutionContext, conversationId: GroupId, account: string): boolean;
  /** A member sends a text. `false`: not a group or not a member. */
  simulateMessage(ctx: ProfileExecutionContext, conversationId: GroupId, fromAccount: string, text: string): boolean;
  /** Another member changes a Room setting (everyone gets the notice). `false`: not a group or the setting is not reachable. */
  simulateSettingChange(ctx: ProfileExecutionContext, conversationId: GroupId, fromAccount: string, setting: GroupRoomSetting): boolean;
  /** A change of ours lost against another one and could not be made again (Core's `change_not_kept` notice, ADR-0367). */
  simulateNotKept(ctx: ProfileExecutionContext, conversationId: GroupId): boolean;
  /** A queued message of ours that this person may no longer send (Core's `notSent`). `false`: no such message. */
  simulateNotSent(ctx: ProfileExecutionContext, conversationId: GroupId, messageId: string): boolean;
  /** The Room needs more than one holder's agreement to loosen: a loosening is refused `quorum_not_supported` (Core deviation D39). */
  simulateQuorum(ctx: ProfileExecutionContext, conversationId: GroupId): boolean;
  /** This person stops holding the capability to change Room settings: `room_setting` is refused `not_authorized`. */
  simulateNoAuthority(ctx: ProfileExecutionContext, conversationId: GroupId): boolean;
  /** Background events as a host driver reports them (`held`, `undeliverable`, `room_setting_blocked`, ...), delivered to `onEvents` listeners. */
  simulateEvent(ctx: ProfileExecutionContext, event: GroupEvent): void;
}

/** `stateFor` validates the context (and throws for a stale or foreign one); `hasRelationship` is the 1:1 conversation check. */
function protectionOf(p: Policy): GroupProtectionView {
  const b = BUNDLES[p.profile];
  const custom = b === undefined || b.joinRule !== p.joinRule || b.newDevicePolicy !== p.newDevicePolicy || b.historyPolicy !== p.historyPolicy || b.membersMayInvite !== p.membersMayInvite;
  return { profile: p.profile, custom, joinRule: p.joinRule, newDevicePolicy: p.newDevicePolicy, historyPolicy: p.historyPolicy, membersMayInvite: p.membersMayInvite, membersMaySend: p.membersMaySend, disappearingTimer: p.timer };
}

export function createGroupSim(opts: { readonly stateFor: (ctx: ProfileExecutionContext) => unknown; readonly hasRelationship: (ctx: ProfileExecutionContext, id: ConversationId) => boolean; readonly clock: () => number; readonly contactName?: (ctx: ProfileExecutionContext, id: ConversationId) => string | null }): GroupSim {
  const stores = new Map<string, Store>();
  const expiring = (g: Group): { expiresAt?: number } => expiringAt(g, opts.clock());
  const listeners = new Set<(profileId: ProfileId, events: readonly GroupEvent[]) => void>();
  const changeListeners = new Set<(profileId: ProfileId) => void>();
  const emit = (ctx: ProfileExecutionContext, events: readonly GroupEvent[]): void => { for (const l of [...listeners]) l(ctx.profileId, events); };
  const store = (ctx: ProfileExecutionContext): Store => {
    opts.stateFor(ctx);
    let s = stores.get(ctx.profileId);
    if (!s) { s = { groups: new Map(), invites: new Map(), held: [], overflow: { invites: 0, replies: 0 } }; stores.set(ctx.profileId, s); }
    return s;
  };
  const acct = (rel: ConversationId): string => `acct-${rel}`;
  /** As Core does: the name comes only from this device's own contact list (here the 1:1 chat of that account), never from the Room. */
  const displayOf = (ctx: ProfileExecutionContext, account: string): string | null => (account.startsWith("acct-") && account !== SELF ? opts.contactName?.(ctx, account.slice(5) as ConversationId) ?? null : null);
  const refuse = (refused: string): GroupStep => ({ ok: false, refused });
  const done = (events: GroupEvent[]): GroupStep => ({ ok: true, events, out: [] });
  const summary = (g: Group): GroupSummaryView => ({ conversationId: g.id, name: g.name, members: g.members.filter((m) => m.status === "member").length, invited: g.members.filter((m) => m.status === "invited").length, epoch: g.epoch });
  const newInvite = (s: Store, i: Omit<Invite, "id" | "createdMs">): Invite => {
    const inv: Invite = { ...i, id: hex(16), createdMs: opts.clock() };
    s.invites.set(inv.id, inv);
    return inv;
  };
  // The person here, and whoever made the group, are admins until a step says otherwise.
  const isAdmin = (g: Group, m: Member): boolean => m.admin ?? (m.account === SELF || m === g.members[0]);
  // The simulation has one kind of authority: whoever may change the settings is an admin.
  const needsSuccessor = (g: Group): boolean => g.members.filter((m) => m.status === "member").length > 1 && g.inCharge.length === 1 && g.inCharge[0] === SELF;
  const mayPost = (g: Group): boolean => g.policy.membersMaySend || g.canManage;
  let loaded = true;
  const none = (): Promise<GroupStep> => Promise.resolve(refuse("groups_unavailable"));
  const selfIn = (g: Group): boolean => g.members.some((m) => m.account === SELF && m.status === "member");

  const sim: GroupSim = {
    available: () => loaded,
    dropLocal(ctx, conversationId, ids) {
      const g = store(ctx).groups.get(conversationId as string as GroupId);
      if (g === undefined) return false;
      g.messages = g.messages.filter((m) => ids !== null && !ids.has(m.id));
      for (const l of [...changeListeners]) l(ctx.profileId);
      return true;
    },
    sendPlain(ctx, conversationId, text, scheduled, extra) {
      const g = store(ctx).groups.get(conversationId as string as GroupId);
      if (g === undefined) return null;
      if (!loaded || !selfIn(g) || !mayPost(g) || text.trim() === "") return false;
      const id = hex(16);
      if (extra?.replyTo !== undefined && !g.messages.some((m) => m.id === extra.replyTo)) return false;
      // As Core: the thread asked for, else the one of the message answered.
      const asked = extra?.threadRootId ?? extra?.replyTo;
      const found = g.messages.find((m) => m.id === asked);
      if (extra?.threadRootId !== undefined && found === undefined) return false;
      const root = found?.threadRootId ?? extra?.threadRootId;
      g.messages.push({ id, senderAccount: SELF, senderDevice: "dev-self", epoch: g.epoch, text, atMs: opts.clock(), outgoing: true, ...expiring(g), ...(extra?.replyTo === undefined ? {} : { replyTo: extra.replyTo }), ...(extra?.topicId === undefined ? {} : { topicId: extra.topicId }), ...(root === undefined ? {} : { threadRootId: root }), ...(extra?.mentions === undefined || extra.mentions.length === 0 ? {} : { mentions: extra.mentions.map((m) => ({ start: m.start, end: m.end, account: m.accountId })) }), ...(scheduled ? { scheduled: true as const } : {}) });
      for (const l of [...changeListeners]) l(ctx.profileId);
      return id;
    },
    do(ctx, intent: GroupIntent) {
      if (!loaded) return none();
      const s = store(ctx);
      const g = "conversationId" in intent ? s.groups.get(intent.conversationId) : undefined;
      switch (intent.kind) {
        case "ask_to_rejoin": case "resolve_rejoin": return Promise.resolve(refuse("unsupported"));
        case "remove_recent_messages": case "approve_join": case "decline_join":
        case "link_create": case "link_end": case "link_help": case "link_join": case "link_cancel": return Promise.resolve(refuse("unsupported")); // ADR-0369: no screen yet
        case "community_create": case "community_add": case "community_remove": case "community_rename": case "community_remove_member": case "community_add_back": case "community_make_admin": case "community_drop_admin": case "community_resolve": case "community_leave": case "community_join": case "community_quit": return Promise.resolve(refuse("unsupported")); // ADR-0415: the fake has no communities
        // ADR-0330, ADR-0331: larger Rooms are off here, as in every release.
        case "raise_limit": case "update_keys": return Promise.resolve(refuse("large_rooms_off"));
        case "join_call": case "leave_call": case "call_tick": case "describe_call": case "forward_call": return Promise.resolve(refuse("unsupported")); // group calls are engineering-only (ADR-0300)
        // Room topics, moderator removal, services and bridges are engineering-only (ADR-0303), as in a release Core.
        case "create_topic": case "rename_topic": case "set_topic_status": case "send_in_topic": case "move_to_topic":
        case "publish_scope_head": case "announce_scope_record":
        case "admit_scope_member": case "add_bot": case "remove_scope_member": case "withdraw_bot_key": case "approve_bot": return Promise.resolve(refuse("not_in_this_build"));
        case "create": case "create_with_protection": {
          for (const r of intent.relationshipIds) if (!opts.hasRelationship(ctx, r)) return Promise.resolve(refuse("unknown_relationship"));
          if (intent.name.trim() === "") return Promise.resolve(refuse("invalid_name"));
          const id = asGroupId(hex(16));
          const level = intent.kind === "create_with_protection" ? intent.protection : 1;
          const bundle = BUNDLES[level];
          if (bundle === undefined) return Promise.resolve(refuse("security_profile_reserved"));
          const policy = intent.kind === "create_with_protection" && intent.adminsOnly === true ? { ...bundle, membersMaySend: false } : bundle;
          const grp: Group = { id, name: intent.name.trim(), members: [{ account: SELF, status: "member" }], messages: [], epoch: 0, policy, notices: [], quorum: false, canManage: true, inCharge: [SELF] };
          s.groups.set(id, grp);
          const events: GroupEvent[] = [{ kind: "created", conversationId: id }];
          for (const r of intent.relationshipIds) {
            const inv = newInvite(s, { groupId: id, groupName: grp.name, dir: "outgoing", state: "offered", relationshipId: r, peerAccount: acct(r) });
            grp.members.push({ account: acct(r), status: "invited", invite: inv.id });
            events.push({ kind: "invite_sent", inviteId: inv.id });
          }
          return Promise.resolve(done(events));
        }
        case "invite": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          if (!opts.hasRelationship(ctx, intent.relationshipId)) return Promise.resolve(refuse("unknown_relationship"));
          if (g.members.some((m) => m.account === acct(intent.relationshipId))) return Promise.resolve(refuse("already_member"));
          const inv = newInvite(s, { groupId: g.id, groupName: g.name, dir: "outgoing", state: "offered", relationshipId: intent.relationshipId, peerAccount: acct(intent.relationshipId) });
          g.members.push({ account: acct(intent.relationshipId), status: "invited", invite: inv.id });
          return Promise.resolve(done([{ kind: "invite_sent", inviteId: inv.id }]));
        }
        case "accept": case "decline": {
          const inv = s.invites.get(intent.inviteId);
          if (inv?.dir !== "incoming" || inv.state !== "offered") return Promise.resolve(refuse("unknown_invite"));
          if (intent.kind === "decline") { inv.state = "declined"; return Promise.resolve(done([{ kind: "invite_declined", inviteId: inv.id }])); }
          inv.state = "done";
          s.groups.set(inv.groupId, { id: inv.groupId, name: inv.groupName, members: [{ account: inv.peerAccount, status: "member" }, { account: SELF, status: "member" }], messages: [], epoch: 1, policy: BUNDLES[1] as Policy, notices: [], quorum: false, canManage: true, inCharge: [inv.peerAccount] });
          return Promise.resolve(done([{ kind: "invite_accepted", inviteId: inv.id }, { kind: "joined", conversationId: inv.groupId }]));
        }
        case "leave": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          if (needsSuccessor(g)) return Promise.resolve(refuse("governance_would_empty"));
          s.groups.delete(g.id);
          return Promise.resolve(done([{ kind: "no_longer_member", conversationId: g.id }]));
        }
        case "remove": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          if (intent.account === SELF || !g.members.some((m) => m.account === intent.account && m.status === "member")) return Promise.resolve(refuse("not_a_member"));
          g.members = g.members.filter((m) => m.account !== intent.account);
          g.epoch += 1;
          return Promise.resolve(done([{ kind: "member_removed", conversationId: g.id, account: intent.account }]));
        }
        case "send_text": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          if (!mayPost(g)) return Promise.resolve(refuse("not_authorized"));
          if (intent.text.trim() === "") return Promise.resolve(refuse("empty_message"));
          const id = hex(16);
          g.messages.push({ id, senderAccount: SELF, senderDevice: "dev-self", epoch: g.epoch, text: intent.text, atMs: opts.clock(), outgoing: true, ...expiring(g) });
          return Promise.resolve(done([{ kind: "message_sent", conversationId: g.id, id }]));
        }
        case "send_reply": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          if (intent.text.trim() === "") return Promise.resolve(refuse("empty_message"));
          if (!g.messages.some((m) => m.id === intent.replyTo)) return Promise.resolve(refuse("not_found"));
          const id = hex(16);
          g.messages.push({ id, senderAccount: SELF, senderDevice: "dev-self", epoch: g.epoch, text: intent.text, atMs: opts.clock(), outgoing: true, ...expiring(g), replyTo: intent.replyTo });
          return Promise.resolve(done([{ kind: "message_sent", conversationId: g.id, id }]));
        }
        case "send_mentions": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          if (intent.text.trim() === "") return Promise.resolve(refuse("empty_message"));
          if (intent.replyTo !== undefined && !g.messages.some((m) => m.id === intent.replyTo)) return Promise.resolve(refuse("not_found"));
          const n = Array.from(intent.text).length;
          let at = 0;
          for (const m of intent.mentions) {
            if (!g.members.some((x) => x.account === m.account && x.status === "member") || m.start < at || m.end <= m.start || m.end > n) return Promise.resolve(refuse("bad_mention"));
            at = m.end;
          }
          const id = hex(16);
          g.messages.push({ id, senderAccount: SELF, senderDevice: "dev-self", epoch: g.epoch, text: intent.text, atMs: opts.clock(), outgoing: true, ...expiring(g), ...(intent.replyTo === undefined ? {} : { replyTo: intent.replyTo }), mentions: intent.mentions });
          return Promise.resolve(done([{ kind: "message_sent", conversationId: g.id, id }]));
        }
        case "create_poll": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          const labels = intent.options.map((o) => o.trim());
          if (intent.question.trim() === "" || labels.length < 2 || labels.length > 12 || labels.some((o) => o === "") || new Set(labels).size !== labels.length) return Promise.resolve(refuse("unsupported_event"));
          const id = hex(16);
          g.messages.push({
            id, senderAccount: SELF, senderDevice: "dev-self", epoch: g.epoch, text: intent.question.trim(), atMs: opts.clock(), outgoing: true,
            poll: { options: labels.map((label, i) => ({ id: i, label })), multiple: intent.multiple, ...(intent.maxSelections === undefined ? {} : { maxSelections: intent.maxSelections }), visibility: intent.visibility, closed: false, mine: [], canClose: true },
          });
          return Promise.resolve(done([{ kind: "message_sent", conversationId: g.id, id }]));
        }
        case "vote_poll": case "close_poll": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          const at = g.messages.findIndex((m) => m.id === intent.pollId);
          const m = g.messages[at];
          if (m?.poll === undefined) return Promise.resolve(refuse("not_found"));
          if (intent.kind === "close_poll") { g.messages[at] = { ...m, poll: { ...m.poll, closed: true } }; return Promise.resolve(done([])); }
          const ids = intent.optionIds;
          if (m.poll.closed || new Set(ids).size !== ids.length || ids.some((x) => !m.poll?.options.some((o) => o.id === x)) || (!m.poll.multiple && ids.length > 1) || ids.length > (m.poll.maxSelections ?? 32)) return Promise.resolve(refuse("unsupported_event"));
          (g.votes ??= new Map()).set(m.id, new Map(g.votes.get(m.id)).set(SELF, ids));
          return Promise.resolve(done([]));
        }
        case "set_reaction": case "edit_message": case "delete_message": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          const at = g.messages.findIndex((m) => m.id === intent.messageId);
          const m = g.messages[at];
          if (m === undefined) return Promise.resolve(refuse("not_found"));
          if (intent.kind !== "set_reaction" && m.senderAccount !== SELF) return Promise.resolve(refuse("not_author"));
          if (intent.kind === "delete_message") g.messages.splice(at, 1);
          else if (intent.kind === "edit_message") {
            if (intent.text.trim() === "") return Promise.resolve(refuse("bad_text"));
            g.messages[at] = { ...m, text: intent.text, edited: true };
          } else {
            const others = (m.reactions ?? []).filter((r) => r.key !== intent.key);
            const was = (m.reactions ?? []).find((r) => r.key === intent.key);
            const count = Math.max(0, (was?.count ?? 0) + (intent.present === (was?.mine === true) ? 0 : intent.present ? 1 : -1));
            g.messages[at] = { ...m, reactions: count === 0 ? others : [...others, { key: intent.key, count, mine: intent.present }] };
          }
          return Promise.resolve(done([{ kind: "message_changed", conversationId: g.id, id: m.id }]));
        }
        case "set_pin": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          const at = g.messages.findIndex((m) => m.id === intent.messageId);
          const m = g.messages[at];
          if (m === undefined || m.redacted === true) return Promise.resolve(refuse("not_found"));
          const rest: { -readonly [K in keyof GroupMessageView]: GroupMessageView[K] } = { ...m };
          delete rest.pinnedAt;
          g.messages[at] = intent.present ? { ...rest, pinnedAt: opts.clock() } : rest;
          return Promise.resolve(done([{ kind: "message_changed", conversationId: g.id, id: m.id }]));
        }
        case "redact": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("unknown_group"));
          const at = g.messages.findIndex((m) => m.id === intent.messageId);
          const m = g.messages[at];
          if (m === undefined || m.redacted === true) return Promise.resolve(refuse("not_found"));
          if (m.senderAccount === SELF) return Promise.resolve(refuse("own_message"));
          if (!g.canManage) return Promise.resolve(refuse("not_authorized"));
          g.messages[at] = { id: m.id, senderAccount: m.senderAccount, senderDevice: m.senderDevice, epoch: m.epoch, text: "", atMs: m.atMs, outgoing: m.outgoing, redacted: true };
          return Promise.resolve(done([{ kind: "message_changed", conversationId: g.id, id: m.id }]));
        }
        case "group_delivery": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("not_a_member"));
          if (!g.canManage) return Promise.resolve(refuse("not_authorized"));
          return Promise.resolve(done([]));
        }
        case "group_alerts": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("not_a_member"));
          return Promise.resolve(done([]));
        }
        case "room_setting": {
          if (!g || !selfIn(g)) return Promise.resolve(refuse("not_a_member"));
          if (!g.canManage) return Promise.resolve(refuse("not_authorized"));
          if ("profile" in intent.setting) {
            const { name, description } = intent.setting.profile;
            const changes: GroupSettingChange[] = [];
            if (name !== g.name) changes.push({ field: "name", from: g.name, to: name, loosened: false });
            if (description !== (g.description ?? "")) changes.push({ field: "description", from: g.description ?? "", to: description, loosened: false });
            if (changes.length === 0) return Promise.resolve(done([]));
            g.name = name;
            g.description = description;
            g.epoch += 1;
            g.notices.push({ atMs: opts.clock(), byAccount: SELF, changes });
            return Promise.resolve(done([{ kind: "policy_changed", conversationId: g.id, byAccount: SELF, changes }]));
          }
          if ("admin" in intent.setting) {
            const { account, admin } = intent.setting.admin;
            const m = g.members.find((x) => x.account === account && x.status === "member");
            if (m === undefined) return Promise.resolve(refuse("not_a_member"));
            if (account === SELF && !admin) return Promise.resolve(refuse("last_admin"));
            if (isAdmin(g, m) === admin) return Promise.resolve(done([]));
            m.admin = admin;
            g.epoch += 1;
            const changes: GroupSettingChange[] = [admin ? { field: "admin_added", from: "", to: account, loosened: false } : { field: "admin_removed", from: account, to: "", loosened: false }];
            g.notices.push({ atMs: opts.clock(), byAccount: SELF, changes });
            return Promise.resolve(done([{ kind: "policy_changed", conversationId: g.id, byAccount: SELF, changes }]));
          }
          if ("successor" in intent.setting) {
            const { account } = intent.setting.successor;
            const m = g.members.find((x) => x.account === account && x.status === "member");
            if (m === undefined || account === SELF) return Promise.resolve(refuse("not_a_member"));
            if (!g.inCharge.includes(SELF)) return Promise.resolve(refuse("not_authorized"));
            if (g.inCharge.includes(account)) return Promise.resolve(done([]));
            const changes: GroupSettingChange[] = isAdmin(g, m) ? [] : [{ field: "admin_added", from: "", to: account, loosened: false }];
            m.admin = true;
            changes.push({ field: "in_charge_added", from: "", to: account, loosened: false });
            g.inCharge.push(account);
            g.epoch += changes.length;
            for (const c of changes) g.notices.push({ atMs: opts.clock(), byAccount: SELF, changes: [c] });
            return Promise.resolve(done([{ kind: "policy_changed", conversationId: g.id, byAccount: SELF, changes }]));
          }
          if ("disappearing_timer" in intent.setting && intent.setting.disappearing_timer !== null && ![300, 3_600, 28_800, 86_400, 604_800, 2_419_200].includes(intent.setting.disappearing_timer)) return Promise.resolve(refuse("bad_timer"));
          const next = applySetting(g.policy, intent.setting);
          if (next === null) return Promise.resolve(refuse("setting_not_reachable"));
          const changes = diffPolicy(g.policy, next);
          const loosens = changes.some((c) => c.loosened);
          if (loosens && intent.confirmed !== true) return Promise.resolve(refuse("loosening_needs_confirmation"));
          if (loosens && g.quorum) return Promise.resolve(refuse("quorum_not_supported"));
          if (changes.length === 0) return Promise.resolve(done([]));
          g.policy = next;
          g.epoch += 1;
          g.notices.push({ atMs: opts.clock(), byAccount: SELF, changes });
          return Promise.resolve(done([{ kind: "policy_changed", conversationId: g.id, byAccount: SELF, changes }]));
        }
        case "commit_published":
          return Promise.resolve(refuse("unknown_intent")); // the simulation commits at once: there is never a prepared Commit
      }
    },
    receive: () => Promise.resolve(refuse("no_transport")),
    list: (ctx) => (loaded ? [...store(ctx).groups.values()].map(summary) : []),
    get(ctx, id): GroupDetailView | null {
      const g = loaded ? store(ctx).groups.get(id) : undefined;
      if (!g) return null;
      const people: GroupMemberView[] = g.members.map((m) => ({ account: m.account, roles: isAdmin(g, m) ? ["admin"] : ["member"], status: m.status, display: displayOf(ctx, m.account), you: m.account === SELF,
        canMakeAdmin: g.canManage && m.status === "member" && !isAdmin(g, m), canRemoveAdmin: g.canManage && m.status === "member" && m.account !== SELF && isAdmin(g, m),
      }));
      const seen = [...g.messages.map((m) => m.senderAccount), ...g.notices.map((n) => n.byAccount)];
      const former = [...new Set(seen)].filter((a) => !g.members.some((m) => m.account === a)).map((a) => ({ account: a, display: displayOf(ctx, a), you: a === SELF }));
      return { summary: summary(g), people, former, canSend: selfIn(g), canPost: mayPost(g), description: g.description ?? null, canManageProfile: g.canManage, canRedact: g.canManage, canPin: true, leaveNeedsSuccessor: needsSuccessor(g), protection: protectionOf(g.policy) };
    },
    invites: (ctx) => (loaded ? [...store(ctx).invites.values()] : []).map((i): GroupInviteView => ({ id: i.id, conversationId: i.groupId, groupName: i.groupName, dir: i.dir, state: i.state, relationshipId: i.relationshipId, peerAccount: i.peerAccount, createdMs: i.createdMs })),
    messages: (ctx, id) => {
      const g = store(ctx).groups.get(id);
      return (g?.messages ?? []).map((m) => {
        if (m.poll === undefined || g === undefined) return m;
        // The tally is derived from the votes held, then shown by the poll's own rule (ADR-0223).
        const votes = g.votes?.get(m.id) ?? new Map<string, readonly number[]>();
        const mine = votes.get(SELF) ?? [];
        const show = m.poll.closed || m.poll.visibility === "immediate" || (m.poll.visibility === "after_vote" && mine.length > 0);
        const options = m.poll.options.map((o) => (show ? { id: o.id, label: o.label, count: [...votes.values()].filter((v) => v.includes(o.id)).length } : { id: o.id, label: o.label }));
        return { ...m, poll: { ...m.poll, options, mine, ...(show ? { voters: [...votes.values()].filter((v) => v.length > 0).length } : {}) } };
      });
    },
    notices: (ctx, id) => [...(store(ctx).groups.get(id)?.notices ?? [])],
    onEvents: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    settle: (ctx) => { store(ctx); return loaded ? Promise.resolve(done([])) : none(); },
    held(ctx): HeldGroupInvitations {
      const s = store(ctx);
      const invitations: HeldGroupInvitation[] = loaded ? [] : s.held.map((i) => ({ relationshipId: i.relationshipId, inviteId: i.id, groupName: i.groupName, receivedMs: i.createdMs }));
      return { invitations, overflow: { ...s.overflow } };
    },
    ackHeldOverflow(ctx) { store(ctx).overflow = { invites: 0, replies: 0 }; return Promise.resolve(); },
    setModuleLoaded(next) {
      loaded = next;
      if (!next) return;
      for (const s of stores.values()) { for (const i of s.held) s.invites.set(i.id, i); s.held = []; } // the lane is pumped: pending, not accepted
    },
    simulateHeldOverflow(ctx, invites, replies = 0) { store(ctx).overflow = { invites, replies }; },

    simulateInvite(ctx, relationshipId, name) {
      const s = store(ctx);
      if (!opts.hasRelationship(ctx, relationshipId)) throw new Error("unknown relationship");
      if (!loaded) {
        const inv: Invite = { id: hex(16), groupId: asGroupId(hex(16)), groupName: name, dir: "incoming", state: "offered", relationshipId, peerAccount: acct(relationshipId), createdMs: opts.clock() };
        s.held.push(inv);
        return inv.id;
      }
      return newInvite(s, { groupId: asGroupId(hex(16)), groupName: name, dir: "incoming", state: "offered", relationshipId, peerAccount: acct(relationshipId) }).id;
    },
    simulateAnswer(ctx, inviteId, answer) {
      const s = store(ctx);
      const inv = s.invites.get(inviteId);
      const g = inv ? s.groups.get(inv.groupId) : undefined;
      if (inv?.dir !== "outgoing" || inv.state !== "offered" || !g) return false;
      const m = g.members.find((x) => x.invite === inviteId);
      if (!m) return false;
      if (answer === "decline") { inv.state = "declined"; g.members = g.members.filter((x) => x !== m); return true; }
      inv.state = "done";
      m.status = "member";
      g.epoch += 1;
      return true;
    },
    simulateNotKept(ctx, conversationId) {
      const g = store(ctx).groups.get(conversationId);
      if (!g) return false;
      const changes = [{ field: "change_not_kept", from: "", to: "", loosened: false }];
      g.notices.push({ atMs: opts.clock(), byAccount: SELF, changes });
      emit(ctx, [{ kind: "caught_up", conversationId }, { kind: "policy_changed", conversationId, byAccount: SELF, changes }]);
      return true;
    },
    simulateSettingChange(ctx, conversationId, fromAccount, setting) {
      const g = store(ctx).groups.get(conversationId);
      if (!g) return false;
      const next = applySetting(g.policy, setting);
      if (next === null) return false;
      const changes = diffPolicy(g.policy, next);
      if (changes.length === 0) return false;
      g.policy = next;
      g.epoch += 1;
      g.notices.push({ atMs: opts.clock(), byAccount: fromAccount, changes });
      emit(ctx, [{ kind: "policy_changed", conversationId, byAccount: fromAccount, changes }]);
      return true;
    },
    simulateNotSent(ctx, conversationId, messageId) {
      const g = store(ctx).groups.get(conversationId);
      const at = g?.messages.findIndex((m) => m.id === messageId) ?? -1;
      const m = g?.messages[at];
      if (g === undefined || m === undefined) return false;
      g.messages[at] = { ...m, notSent: true };
      return true;
    },
    simulateQuorum(ctx, conversationId) {
      const g = store(ctx).groups.get(conversationId);
      if (!g) return false;
      g.quorum = true;
      return true;
    },
    simulateNoAuthority(ctx, conversationId) {
      const g = store(ctx).groups.get(conversationId);
      if (!g) return false;
      g.canManage = false;
      return true;
    },
    simulateEvent(ctx, event) { store(ctx); emit(ctx, [event]); },
    simulateMember(ctx, conversationId, account) {
      const g = store(ctx).groups.get(conversationId);
      if (!g || g.members.some((m) => m.account === account)) return false;
      g.members.push({ account, status: "member" });
      g.epoch += 1;
      return true;
    },
    simulateMessage(ctx, conversationId, fromAccount, text) {
      const g = store(ctx).groups.get(conversationId);
      if (!g || !g.members.some((m) => m.account === fromAccount && m.status === "member")) return false;
      g.messages.push({ id: hex(16), senderAccount: fromAccount, senderDevice: `dev-${fromAccount}`, epoch: g.epoch, text, atMs: opts.clock(), outgoing: false, ...expiring(g) });
      return true;
    },
  };
  // The change feed (ADR-0209): every call that changes what a view reads reports it, as Core's commit stream does.
  const changed = (ctx: ProfileExecutionContext): void => { for (const l of [...changeListeners]) l(ctx.profileId); };
  const mutating = new Set(["do", "receive", "ackHeldOverflow", "settle"]);
  const wrapped: Record<string, unknown> = { ...sim };
  for (const [name, fn] of Object.entries(sim)) {
    if (typeof fn !== "function") continue;
    if (name === "setModuleLoaded") {
      wrapped[name] = (next: boolean) => { (fn as (n: boolean) => void)(next); for (const id of stores.keys()) for (const l of [...changeListeners]) l(id as ProfileId); };
    } else if (name === "simulateHeldOverflow" || name.startsWith("simulate")) {
      wrapped[name] = (ctx: ProfileExecutionContext, ...rest: unknown[]) => { const r = (fn as (...a: unknown[]) => unknown)(ctx, ...rest); changed(ctx); return r; };
    } else if (mutating.has(name)) {
      wrapped[name] = (ctx: ProfileExecutionContext, ...rest: unknown[]) => {
        const r = (fn as (...a: unknown[]) => unknown)(ctx, ...rest);
        if (r instanceof Promise) return r.then((v: unknown) => { changed(ctx); return v; });
        changed(ctx);
        return r;
      };
    }
  }
  wrapped["onChange"] = (listener: (profileId: ProfileId) => void) => { changeListeners.add(listener); return () => { changeListeners.delete(listener); }; };
  return wrapped as unknown as GroupSim;
}
