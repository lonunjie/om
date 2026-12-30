import { celebrate } from "../shell/primitives/celebrate";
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

/** A yes counts for 14 days (ADR-0372); after that nobody can add the person and the card ends by itself. */
export const YES_LASTS_MS = 14 * 24 * 60 * 60 * 1000;

/** When the person said yes on this device and whether they put the card away, per invitation. Ids and times only; this device only. */
export interface WaitingStore { readonly read: () => string | null; readonly write: (value: string) => void }
interface Mark { readonly yesMs?: number; readonly removed?: true }

const browserStore = (profile: () => string): WaitingStore => {
  const key = (): string => `om.group.waiting.${profile()}`;
  return {
    read: () => { try { return globalThis.localStorage.getItem(key()); } catch { return null; } },
    write: (value) => { try { globalThis.localStorage.setItem(key(), value); } catch { /* private mode: the card may show again, which is harmless */ } },
  };
};
const marksOf = (store: WaitingStore): Readonly<Record<string, Mark>> => {
  try {
    const v: unknown = JSON.parse(store.read() ?? "{}");
    return v !== null && typeof v === "object" && !Array.isArray(v) ? v as Readonly<Record<string, Mark>> : {};
  } catch { return {}; }
};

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
  /** Where the marks of the waiting cards are kept; this browser's storage when the host gives none. */
  readonly store?: WaitingStore | undefined;
  readonly now?: () => number;
}

/**
 * Invitations to a group, shown as cards above the chat list like message requests. Joining is a choice: accepting tells the group the
 * person is there, so the card says so first, and an invitation nobody answers changes nothing.
 */
export function GroupInvites({ services, copy, invites, chats, groupIds, onAnswered, store, now = Date.now }: GroupInvitesProps) {
  const c = copy.invites;
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<ReadonlyMap<string, string>>(() => new Map());
  const offered = invites.filter((i) => i.dir === "incoming" && i.state === "offered");
  // Said yes, not in yet: it stays visible while Core lists it, so a person is never left guessing (ADR-0189: "Joining", then the state).
  const kept = store ?? browserStore(() => services.ctx.profileId);
  const [, setMarked] = useState(0);
  const marks = marksOf(kept);
  const mark = (id: string, m: Mark): void => { kept.write(JSON.stringify({ ...marksOf(kept), [id]: { ...marksOf(kept)[id], ...m } })); setMarked((n) => n + 1); };
  const [asking, setAsking] = useState<string | null>(null);
  // Without a time nothing is over; with one, the 14 days of a yes end it.
  const over = (since: number): boolean => since > 0 && now() - since >= YES_LASTS_MS;
  // The person is told nothing when an admin says no or the invitation is withdrawn, so the card ends by itself or they put it away.
  // Core still takes a later yes of the group (ADR-0372 section 4), so putting it away is for this screen only, and says so.
  // A request made through a link (ADR-0373) has no chat behind it and its own words: it is listed apart.
  const linked = invites.filter((i) => i.dir === "incoming" && i.link !== undefined && (i.state === "accepted" || i.state === "admitting" || i.state === "expired"));
  const waiting = invites.filter((i) => i.dir === "incoming" && i.link === undefined && (i.state === "accepted" || i.state === "admitting")
    && marks[i.id]?.removed !== true && !over(marks[i.id]?.yesMs ?? i.createdMs));
  // The groups there were when each yes was first seen: it ended well if there is a new one when it leaves the list. An invitation
  // does not name its group's id, and one that ends any other way just goes.
  const [before, setBefore] = useState<ReadonlyMap<string, ReadonlySet<string>>>(() => new Map());
  const arrived = [...before].filter(([id, had]) => !invites.some((i) => i.id === id && i.state !== "done") && groupIds.some((g) => !had.has(g))).map(([id]) => id);
  const remember = (ids: readonly string[]): void => {
    if (ids.some((id) => !before.has(id))) setBefore((m) => new Map([...ids.map((id) => [id, new Set(groupIds)] as const), ...m]));
  };
  const [late, setLate] = useState<ReadonlySet<string>>(() => new Set());
  const waitingIds = waiting.map((i) => i.id).join();
  useEffect(() => { remember([...waiting, ...linked.filter((i) => i.state !== "expired")].map((i) => i.id)); });
  useEffect(() => {
    if (waitingIds === "") return;
    const t = setTimeout(() => { setLate((l) => new Set([...l, ...waitingIds.split(",")])); }, WAITING_CARD_AFTER_MS);
    return () => { clearTimeout(t); };
  }, [waitingIds]);
  if (offered.length === 0 && waiting.length === 0 && linked.length === 0 && arrived.length === 0 && said.size === 0) return null;
  const names = new Map(chats.map((x) => [x.id as string, nameShown(x)]));
  // An invitation from someone whose name another contact also shows says so before you say yes (section 10).
  const same = findSameNames(chats.map((x) => ({ id: x.id, name: nameShown(x) })));
  const shownName = (id: string): string => { const n = names.get(id) ?? ""; const s = same.of(id); return s === null ? n : copy.sameName.of(n, s.index, s.of); };
  const answer = async (i: GroupInviteView, join: boolean): Promise<void> => {
    setBusy(i.id);
    if (join) { remember([i.id]); mark(i.id, { yesMs: now() }); }
    const r = await runGroupAction(services, join ? "group-accept" : "group-decline", { inviteId: i.id });
    setBusy(null);
    // A yes is not yet being in the group: that is said when the group is here.
    if (!(r.ok && join)) setSaid((m) => new Map(m).set(i.id, r.ok ? c.declined : copy.refused(r.refused)));
    if (r.ok) { if (join) celebrate(); onAnswered(join); }
  };
  const cancel = async (inviteId: string): Promise<void> => {
    setBusy(inviteId);
    const r = await runGroupAction(services, "group-link-cancel", { inviteId });
    setBusy(null);
    if (r.ok) onAnswered(false); else setSaid((m) => new Map(m).set(inviteId, copy.refused(r.refused)));
  };
  const l = copy.links;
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
          {asking === i.id ? (
            <div role="group" aria-label={c.waiting.removeAsk} className="om-request__confirm">
              <Text as="p">{c.waiting.removeAsk}</Text>
              <Text as="p" size="sm" tone="secondary">{c.waiting.removeNote}</Text>
              <Button variant="secondary" onClick={() => { setAsking(null); }}>{c.waiting.keep}</Button>
              <Button variant="primary" onClick={() => { setAsking(null); mark(i.id, { removed: true }); }}>{c.waiting.remove}</Button>
            </div>
          ) : <Button variant="quiet" aria-label={c.waiting.removeLabel(i.groupName)} onClick={() => { setAsking(i.id); }}>{c.waiting.remove}</Button>}
        </div>
      ))}
      {linked.map((i) => (
        <div key={i.id} className="om-card om-group-invite" role="status">
          <Text as="p" weight="bold"><bdi>{l.waitingTitle(i.groupName)}</bdi></Text>
          <Text as="p" size="sm" tone="secondary">{i.state !== "expired" ? l.waiting : i.link?.ended === true ? l.ended : l.unanswered}</Text>
          {i.state === "expired"
            ? <Button variant="quiet" disabled={busy !== null} aria-label={l.clearLabel(i.groupName)} onClick={() => { void cancel(i.id); }}>{l.clear}</Button>
            : <Button variant="quiet" disabled={busy !== null} aria-label={l.withdrawLabel(i.groupName)} onClick={() => { void cancel(i.id); }}>{l.withdraw}</Button>}
          {said.has(i.id) ? <p>{said.get(i.id)}</p> : null}
        </div>
      ))}
      {arrived.map((id) => <p key={id} role="status" className="om-group-invite__said">{c.joined}</p>)}
      {[...said].filter(([id]) => !offered.some((i) => i.id === id) && !linked.some((i) => i.id === id) && !arrived.includes(id)).map(([id, text]) => <p key={id} role="status" className="om-group-invite__said">{text}</p>)}
    </section>
  );
}
