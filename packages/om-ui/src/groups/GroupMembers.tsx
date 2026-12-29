import { shownName } from "../conversations/shownName";
import { useState } from "react";
import type { ConversationSummary, GroupDetailView, GroupInviteView, GroupMemberView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import { Avatar } from "../conversations/Avatar";
import { PatternAvatar } from "./PatternAvatar";
import { findSameNames } from "./sameName";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import type { PeopleNames } from "./hooks";
import { runGroupAction } from "./services";
import { hasPersonActions } from "./GroupPerson";
import { moderationLines } from "./GroupModeration";
import "./groups.css";

/** A person of the group as the lists show them: the name as told apart from others, and the pattern seed when two share it. */
export interface PersonRow { readonly p: GroupMemberView; readonly text: string; readonly seed: string | null }

/** Names as this device shows them, and the contacts who could be added (GROUPS_AND_SPACES_UX section 10 for two with one name). */
export function peopleRows(copy: GroupsCopy, detail: GroupDetailView, names: PeopleNames, invites: readonly GroupInviteView[], chats: readonly ConversationSummary[]) {
  const c = copy.members;
  const label = (account: string): string => (names.isYou(account) ? c.you : names.nameOf(account) ?? c.someone(names.unnamedNumber(account)));
  // An invitation that ran out leaves the person free to be invited again.
  const ranOut = new Set((detail.invitations ?? []).filter((i) => i.state === "expired").map((i) => i.account));
  const inGroup = new Set(invites.filter((i) => i.conversationId === detail.summary.conversationId && i.state !== "declined" && i.state !== "expired" && !ranOut.has(i.peerAccount)).map((i) => i.relationshipId as string));
  // A member who is also a contact is not offered again, whoever invited them.
  const members = new Set(detail.people.filter((p) => p.status === "member").map((p) => p.account));
  const addable = chats.filter((x) => x.relationship === "active" && !inGroup.has(x.id) && (x.peerAccount === undefined || !members.has(x.peerAccount)));
  // The rule counts distinct ACCOUNTS: a member who is also a contact is one person, so both entries share the account's key.
  const keyOfMember = (account: string): string => `a:${account}`;
  const keyOfContact = (x: ConversationSummary): string => (x.peerAccount === undefined ? `c:${x.id}` : keyOfMember(x.peerAccount));
  const same = findSameNames([
    ...detail.people.flatMap((p) => (p.display === null || names.isYou(p.account) ? [] : [{ id: keyOfMember(p.account), name: p.display }])),
    ...addable.map((x) => ({ id: keyOfContact(x), name: shownName(x) })),
  ]);
  const shown = (key: string, name: string): string => { const s = same.of(key); return s === null ? name : copy.sameName.of(name, s.index, s.of); };
  const rows: readonly PersonRow[] = detail.people.map((p) => ({ p, text: shown(keyOfMember(p.account), label(p.account)), seed: same.of(keyOfMember(p.account)) === null ? null : p.account }));
  return { rows, addable, same, shown, keyOfContact };
}

/** "Owner" and the admin's title (or "Admin") under a name; an invited person says what is awaited. */
export function personLine(copy: GroupsCopy, detail: GroupDetailView, invites: readonly GroupInviteView[], p: GroupMemberView): string {
  if (p.status === "invited") {
    // Core's own account of an invitation this person sent (ADR-0372); it names no request that was never sent.
    const mine = detail.invitations?.find((i) => i.account === p.account);
    if (mine !== undefined && mine.state !== "invited" && mine.state !== "accepted") return copy.members.invitation[mine.state];
    const accepted = invites.some((i) => i.conversationId === detail.summary.conversationId && i.peerAccount === p.account && i.state === "accepted");
    return accepted && detail.protection.joinRule === 2 ? copy.members.waiting : copy.members.invited;
  }
  const admin = p.admin === true || p.roles.some((r) => r.toLowerCase() === "admin");
  const role = p.title ?? (admin ? copy.person.admin : copy.person.member);
  const held = p.owner === true ? (admin || p.title != null ? `${copy.person.owner}, ${role}` : copy.person.owner) : role;
  return [held, ...moderationLines(copy, p)].join(" · ");
}

export interface GroupMembersProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly detail: GroupDetailView;
  readonly names: PeopleNames;
  readonly invites: readonly GroupInviteView[];
  readonly chats: readonly ConversationSummary[];
  /** Whether adding someone is offered to this person. */
  readonly mayAdd: boolean;
  /** A step went through (the caller refreshes and may say it aloud). */
  readonly onChanged: (what: "invited") => void;
  /** Opens a person's own page. */
  readonly onOpenPerson: (account: string) => void;
}

/** Who is in a group, and adding someone. Whether a person may add is Core's call and its refusal is said plainly. */
export function GroupMembers({ services, copy, detail, names, invites, chats, mayAdd, onChanged, onOpenPerson }: GroupMembersProps) {
  const c = copy.members;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { rows, addable, same, shown, keyOfContact } = peopleRows(copy, detail, names, invites, chats);
  const invite = async (relationshipId: string): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, "group-invite", { conversationId: detail.summary.conversationId, relationshipId });
    setBusy(false);
    if (r.ok) onChanged("invited"); else setProblem(copy.refused(r.refused));
  };
  return (
    <div className="om-group-members">
      {same.groups.map((g) => <Text key={g.name} as="p" size="sm" tone="secondary" className="om-group-samename"><bdi>{(g.kind === "alike" ? copy.sameName.alike : copy.sameName.here)(g.name, g.count)}</bdi></Text>)}
      <ul className="om-group-members__list" aria-label={c.listLabel}>
        {rows.map(({ p, text, seed }) => {
          const inner = (
            <>
              {seed === null ? <Avatar name={text} /> : <PatternAvatar seed={seed} />}
              <span className="om-group-members__who">
                <bdi className="om-group-members__name">{text}</bdi>
                <span className="om-group-members__sub">{personLine(copy, detail, invites, p)}</span>
              </span>
            </>
          );
          return (
            <li key={p.account} data-status={p.status}>
              {hasPersonActions(detail, p) ? (
                <button type="button" className="om-group-members__row om-group-members__open" data-status={p.status} onClick={() => { onOpenPerson(p.account); }}>
                  {inner}<Icon name="forward" size={16} />
                </button>
              ) : <div className="om-group-members__row" data-status={p.status}>{inner}</div>}
            </li>
          );
        })}
      </ul>
      {/* Invitations this person sent that the member list does not hold (ADR-0372). */}
      {(detail.invitations ?? []).filter((i) => !detail.people.some((x) => x.account === i.account)).map((i) => (
        <Text key={i.inviteId} as="p" size="sm" tone="secondary"><bdi>{i.display ?? c.invited}</bdi>{`: ${i.state === "invited" || i.state === "accepted" ? c.invited : c.invitation[i.state]}`}</Text>
      ))}

      {!mayAdd ? null : <section className="om-group-members__add" aria-label={c.add}>
        <Text as="h3" size="md" weight="bold">{c.add}</Text>
        {addable.length === 0 ? <Text as="p" size="sm" tone="secondary">{c.addNobody}</Text> : (
          <ul className="om-group-members__candidates">
            {addable.map((x) => (
              <li key={x.id}>
                <Button variant="secondary" disabled={busy} aria-label={c.addLabel(shown(keyOfContact(x), shownName(x)))} onClick={() => { void invite(x.id); }}>
                  {same.of(keyOfContact(x)) === null ? null : <PatternAvatar seed={x.id} />}
                  <bdi>{shown(keyOfContact(x), shownName(x))}</bdi>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>}

      <Text as="p" size="sm" tone="secondary">{c.membersSeeNote}</Text>
      <Text as="p" size="sm" tone="secondary">{detail.protection.historyPolicy === 1 ? c.historyNote : c.historyShownNote}</Text>
      <Text as="p" size="sm" tone="secondary">{c.proofNote}</Text>
      {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
    </div>
  );
}
