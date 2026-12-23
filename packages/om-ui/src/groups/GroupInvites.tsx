import { shownName as nameShown } from "../conversations/shownName";
import { useEffect, useState } from "react";
import type { ConversationSummary, GroupInviteView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import { PatternAvatar } from "./PatternAvatar";
import { findSameNames } from "./sameName";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { runGroupAction } from "./services";
import "./groups.css";

/** A join that is through this soon shows no waiting card. */
export const WAITING_CARD_AFTER_MS = 1500;

export interface GroupInvitesProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly invites: readonly GroupInviteView[];
  readonly chats: readonly ConversationSummary[];
  /** The groups this person is in: an accepted invitation is over once its group is among them, and not before. */
  readonly groupIds: readonly string[];
  /** After an answer went through; `joined` is true when the person said yes. */
  readonly onAnswered: (joined: boolean) => void;
}

/**
 * Invitations to a group, shown as cards above the chat list like message requests. Joining is a choice: accepting tells the group the
 * person is there, so the card says so first, and an invitation nobody answers changes nothing.
 */
export function GroupInvites({ services, copy, invites, chats, groupIds, onAnswered }: GroupInvitesProps) {
  const c = copy.invites;
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<ReadonlyMap<string, string>>(() => new Map());
  const offered = invites.filter((i) => i.dir === "incoming" && i.state === "offered");
  // Said yes, not in yet: it stays visible while Core lists it, so a person is never left guessing (ADR-0189: "Joining", then the state).
  const waiting = invites.filter((i) => i.dir === "incoming" && (i.state === "accepted" || i.state === "admitting"));
  // The groups there were when each yes was first seen: it ended well if there is a new one when it leaves the list. An invitation
  // does not name its group's id, and one that ends any other way just goes.
  const [before, setBefore] = useState<ReadonlyMap<string, ReadonlySet<string>>>(() => new Map());
  const arrived = [...before].filter(([id, had]) => !invites.some((i) => i.id === id && i.state !== "done") && groupIds.some((g) => !had.has(g))).map(([id]) => id);
  const remember = (ids: readonly string[]): void => {
    if (ids.some((id) => !before.has(id))) setBefore((m) => new Map([...ids.map((id) => [id, new Set(groupIds)] as const), ...m]));
  };
  const [late, setLate] = useState<ReadonlySet<string>>(() => new Set());
  const waitingIds = waiting.map((i) => i.id).join();
  useEffect(() => { remember(waiting.map((i) => i.id)); });
  useEffect(() => {
    if (waitingIds === "") return;
    const t = setTimeout(() => { setLate((l) => new Set([...l, ...waitingIds.split(",")])); }, WAITING_CARD_AFTER_MS);
    return () => { clearTimeout(t); };
  }, [waitingIds]);
  if (offered.length === 0 && waiting.length === 0 && arrived.length === 0 && said.size === 0) return null;
  const names = new Map(chats.map((x) => [x.id as string, nameShown(x)]));
  // An invitation from someone whose name another contact also shows says so before you say yes (section 10).
  const same = findSameNames(chats.map((x) => ({ id: x.id, name: nameShown(x) })));
  const shownName = (id: string): string => { const n = names.get(id) ?? ""; const s = same.of(id); return s === null ? n : copy.sameName.of(n, s.index, s.of); };
  const answer = async (i: GroupInviteView, join: boolean): Promise<void> => {
    setBusy(i.id);
    if (join) remember([i.id]);
    const r = await runGroupAction(services, join ? "group-accept" : "group-decline", { inviteId: i.id });
    setBusy(null);
    // A yes is not yet being in the group: that is said when the group is here.
    if (!(r.ok && join)) setSaid((m) => new Map(m).set(i.id, r.ok ? c.declined : copy.refused(r.refused)));
    if (r.ok) onAnswered(join);
  };
  return (
    <section className="om-page om-stack" aria-label={c.heading}>
      {offered.map((i) => (
        <div key={i.id} className="om-card om-group-invite">
          {same.of(i.relationshipId) === null ? null : <PatternAvatar seed={i.peerAccount} />}
          <Text as="p"><bdi>{c.from(shownName(i.relationshipId), i.groupName)}</bdi></Text>
          {same.of(i.relationshipId) === null ? null : <Text as="p" size="sm" tone="secondary" className="om-group-samename"><bdi>{(same.of(i.relationshipId)?.kind === "alike" ? copy.sameName.alike : copy.sameName.contacts)(same.of(i.relationshipId)?.name ?? "", same.of(i.relationshipId)?.of ?? 0)}</bdi></Text>}
          <Text as="p" size="sm" tone="secondary">{c.hint}</Text>
          <div className="om-request__actions">
            <Button variant="primary" disabled={busy !== null} onClick={() => { void answer(i, true); }}>{busy === i.id ? c.joining : c.join}</Button>
            <Button variant="quiet" disabled={busy !== null} onClick={() => { void answer(i, false); }}>{c.decline}</Button>
          </div>
          {said.has(i.id) ? <p role="status">{said.get(i.id)}</p> : null}
        </div>
      ))}
      {waiting.map((i) => !late.has(i.id) ? <p key={i.id} role="status" className="om-group-invite__said">{c.joining}</p> : (
        <div key={i.id} className="om-card om-group-invite" role="status">
          <Text as="p" weight="bold"><bdi>{c.waiting.title(i.groupName)}</bdi></Text>
          <Text as="p" size="sm" tone="secondary">{c.waiting.body}</Text>
        </div>
      ))}
      {arrived.map((id) => <p key={id} role="status" className="om-group-invite__said">{c.joined}</p>)}
      {[...said].filter(([id]) => !offered.some((i) => i.id === id) && !arrived.includes(id)).map(([id, text]) => <p key={id} role="status" className="om-group-invite__said">{text}</p>)}
    </section>
  );
}
