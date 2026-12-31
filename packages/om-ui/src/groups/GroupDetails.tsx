import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ConversationSummary, GroupDetailView, GroupInviteView, GroupNoticeView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import { Avatar, usePhotoSource } from "../conversations/Avatar";
import { Sheet } from "../shell/layout/Sheet";
import { SecurityNoticeBanner } from "../shell/theme/SecurityNoticeBanner";
import { ClearChatRow } from "../conversations/ClearChatRow";
import { MuteRow } from "../conversations/MuteRow";
import { ArchiveRow } from "../conversations/ArchiveRow";
import type { MuteControl } from "../conversations/mute";
import type { ArchiveControl } from "../conversations/archive";
import { OrganizeRow } from "../conversations/OrganizeRow";
import type { OrganizeControl } from "../conversations/organize";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import type { PeopleNames } from "./hooks";
import { GroupLeave } from "./GroupLeave";
import { CommunityPage } from "./CommunityPage";
import { GroupLinks } from "./GroupLinks";
import { GroupMembers, peopleRows, personLine } from "./GroupMembers";
import { GroupPerson, hasPersonActions } from "./GroupPerson";
import { GroupProfile } from "./GroupProfile";
import { ModerationSettings } from "./GroupModeration";
import { NoticeLine } from "./notices";
import { RoomScope } from "./RoomScope";
import { RoomSettings, type SettingRow } from "./RoomSettings";
import { groupApiOf, runGroupAction, type GroupSharing } from "./services";
import "./groups.css";

/** Above this many devices an admin is offered delivery through their Beacon (ADR-0332 rule 4). */
const DELIVERY_OFFER_DEVICES = 256;

type View =
  | { readonly k: "top" | "people" | "send" | "add" | "more" | "admins" | "can" | "joining" | "community" | "links" | "safety" | "recent" | "profile" | "delivery" }
  | { readonly k: "person"; readonly account: string };

export interface GroupDetailsProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly detail: GroupDetailView;
  readonly names: PeopleNames;
  readonly invites: readonly GroupInviteView[];
  readonly notices: readonly GroupNoticeView[];
  readonly chats: readonly ConversationSummary[];
  readonly onChanged: (what: "invited" | "removed" | "admin") => void;
  readonly onClose: () => void;
  readonly onLeft: () => void;
  /** Start picking several messages in the chat behind this sheet. */
  readonly onSelectMessages?: (() => void) | undefined;
  readonly mute?: MuteControl | undefined;
  readonly archive?: ArchiveControl | undefined;
  readonly organize?: OrganizeControl | undefined;
  /** Start the group's next topic (ADR-0412); offered to whoever may. */
  readonly onNewTopic?: (() => void) | undefined;
  /** Opens the list of reply threads; absent while the group has none. */
  readonly onThreads?: (() => void) | undefined;
  readonly onMarkedUnread?: (() => void) | undefined;
  readonly sharing?: GroupSharing | undefined;
}

/** The host of an address, or the address itself where it cannot be read. */
const hostOf = (url: string): string => { try { return new URL(url).host; } catch { return url; } };

/** What the person using this device may decide, as Core answers it. An older Core says only whether they manage the group. */
export function mayOf(detail: GroupDetailView) {
  const you = detail.people.find((p) => p.you);
  const full = detail.canManageRoles ?? detail.canManageProfile === true;
  const has = (right: "add_people" | "disappearing_messages"): boolean => full || you?.rights?.includes(right) === true;
  const setting = (row: SettingRow): boolean => row === "join" ? has("add_people") : row === "timer" ? has("disappearing_messages") : full;
  return { you, full, addPeople: detail.protection.membersMayInvite || has("add_people"), setting };
}

/**
 * The group's page (ADR-0369): at most five rows, the rest under "More controls" in plain groups. A control the person may not use is
 * not shown. One sheet; each row opens a page inside it with a way back.
 */
export function GroupDetails({ services, copy, detail, names, invites, notices, chats, onChanged, onClose, onLeft, mute, archive, organize, onMarkedUnread, sharing, onNewTopic, onSelectMessages, onThreads }: GroupDetailsProps) {
  const c = copy.page;
  const rows = copy.settings.rows;
  const [path, setPath] = useState<readonly View[]>([{ k: "top" }]);
  const view = path[path.length - 1] ?? { k: "top" };
  const [busy, setBusy] = useState(false);
  const alertsHint = useId();
  const [problem, setProblem] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const photoOf = usePhotoSource();
  const moved = useRef(false);
  // The control that was pressed is gone with its page: keep focus in the sheet, at the top of the new one.
  useEffect(() => { if (moved.current) body.current?.focus({ preventScroll: true }); }, [view]);
  const open = (next: View): void => { moved.current = true; setProblem(null); setPath([...path, next]); };
  const back = (): void => { moved.current = true; setProblem(null); setPath(path.slice(0, -1)); };

  const group = detail.summary.name;
  const may = mayOf(detail);
  const p = detail.protection;
  const own = detail.ownDevice;
  const list = peopleRows(copy, detail, names, invites, chats);
  const person = view.k === "person" ? list.rows.find((r) => r.p.account === view.account) : undefined;
  const owners = detail.people.filter((x) => x.status === "member" && x.owner === true).length;
  const members = detail.people.filter((x) => x.status === "member").length;

  const nav = (label: string, next: View["k"], value?: string): ReactNode => (
    <li key={next}>
      <button type="button" className="om-group-nav" onClick={() => { open({ k: next } as View); }}>
        <span className="om-group-nav__text"><span>{label}</span>{value === undefined ? null : <span className="om-group-nav__value">{value}</span>}</span>
        <Icon name="chevron" size={16} />
      </button>
    </li>
  );
  // Everyone sees where the group goes through a Beacon; an admin of a large group may turn it on.
  const delivery = detail.delivery ?? null;
  const showDelivery = delivery !== null || (detail.canManageDelivery === true && (detail.devices ?? 0) > DELIVERY_OFFER_DEVICES);
  const setDelivery = async (on: boolean): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, "group-delivery", { conversationId: detail.summary.conversationId, on });
    setBusy(false);
    if (r.ok) onChanged("admin"); else setProblem(copy.refused(r.refused));
  };
  const setAlerts = async (on: boolean): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, "group-alerts", { conversationId: detail.summary.conversationId, on });
    setBusy(false);
    if (r.ok) onChanged("admin"); else setProblem(copy.refused(r.refused));
  };
  const answer = async (actionId: "group-approve-join" | "group-decline-join", inviteId: string): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, actionId, { inviteId });
    setBusy(false);
    if (r.ok) onChanged("admin"); else setProblem(copy.refused(r.refused));
  };
  const settings = (show: readonly SettingRow[]): ReactNode => (
    <RoomSettings services={services} copy={copy} detail={detail} show={show} may={may.setting} onChanged={() => { onChanged("admin"); }} />
  );

  const title: Readonly<Record<View["k"], string>> = {
    top: copy.members.title(group), people: c.people, person: person?.text ?? c.people, send: rows.send.title, add: rows.add.title, more: c.more,
    admins: c.admins, can: c.membersCan, joining: c.joining, safety: c.safety, community: copy.community.title, links: copy.links.title, recent: c.recent, profile: c.nameAndDescription,
    delivery: copy.delivery.title,
  };
  // Where the host keeps the list of changes separately from the timeline, ask it; newest first.
  const recent = (): readonly GroupNoticeView[] => {
    try { return [...(groupApiOf(services)?.recentChanges?.(services.ctx, detail.summary.conversationId) ?? notices)].sort((a, b) => b.atMs - a.atMs); } catch { return []; }
  };
  const label = (account: string): string => list.rows.find((r) => r.p.account === account)?.text ?? names.nameOf(account) ?? copy.members.someone(names.unnamedNumber(account));

  const photo = photoOf(detail.summary.conversationId, detail.summary.photoTag);
  // A bot whose keys were withdrawn reads nothing (ADR-0447), nor does a paused one (ADR-0463).
  const present = (detail.automated ?? []).filter((m) => m.kind === "service" && m.endpoints > 0);
  const pausedIds = ((): ReadonlySet<string> => {
    if (present.length === 0) return new Set();
    try { return new Set((groupApiOf(services)?.scope?.(services.ctx, detail.summary.conversationId) ?? []).filter((v) => v.object === "service" && v.paused === true).map((v) => v.id)); } catch { return new Set(); }
  })();
  const pausedBots = present.filter((m) => pausedIds.has(m.id)).length;
  const bots = present.length - pausedBots;

  return (
    <Sheet title={title[view.k]} closeLabel={copy.members.close} onClose={onClose}>
      <div ref={body} tabIndex={-1} className="om-group-page">
        {path.length === 1 ? null : <Button variant="quiet" onClick={back}>{c.back}</Button>}

        {view.k === "top" ? (
          <>
            {(detail.joinRequests?.length ?? 0) === 0 ? null : (
              <section className="om-group-requests" aria-label={c.requests}>
                <Text as="h3" size="md" weight="bold">{c.requests}</Text>
                <ul className="om-group-members__list">
                  {detail.joinRequests?.map((r) => {
                    // Someone another member invited is usually nobody this person has met (ADR-0372): a neutral word, and who invited.
                    const by = r.invitedBy == null ? null : r.invitedByDisplay ?? label(r.invitedBy);
                    // Someone who asked by link says their own name; nobody has checked it (ADR-0373).
                    const claim = r.link != null && r.display === null ? r.claimedName ?? null : null;
                    const name = r.display ?? claim ?? (by === null && r.link == null ? label(r.account) : c.newPerson);
                    const spoken = claim !== null ? copy.links.claimedSpoken(name) : r.display === null && by !== null ? `${name}, ${c.invitedBy(by)}` : r.ownDevice === true ? `${name}, ${c.deviceRequest}` : name;
                    return (
                      <li key={r.inviteId} className="om-group-members__row">
                        <span className="om-group-members__who"><bdi className="om-group-members__name">{name}</bdi>{by === null ? null : <span className="om-group-members__sub"><bdi>{c.invitedBy(by)}</bdi></span>}{r.link == null ? null : <span className="om-group-members__sub">{copy.links.claimed}</span>}{r.ownDevice === true ? <span className="om-group-members__sub">{c.deviceRequest}</span> : null}</span>
                        <Button variant="quiet" disabled={busy} aria-label={c.dontLetIn(spoken)} onClick={() => { void answer("group-decline-join", r.inviteId); }}>{c.dontLetInShort}</Button>
                        <Button variant="secondary" disabled={busy} aria-label={c.letIn(spoken)} onClick={() => { void answer("group-approve-join", r.inviteId); }}>{c.letInShort}</Button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            {own == null ? null : (
              <section aria-label={c.ownDevice.title}>
                <Text as="h3" size="md" weight="bold">{c.ownDevice.title}</Text>
                <Text as="p" size="sm" tone="secondary"><bdi>{own.state === "apps"
                  ? c.ownDevice.apps(own.waitingFor.filter((w) => !w.you).map((w) => w.display ?? label(w.account)), own.waitingFor.some((w) => w.you))
                  : c.ownDevice[own.state]}</bdi></Text>
              </section>
            )}
            {/* Everyone in the group sees who has an AI agent in it (ADR-0421). */}
            {(detail.agents ?? []).map((a) => {
              const t = copy.agents;
              const label = a.you
                ? (a.access === "read" ? t.yours : a.access === "send" ? t.yoursSends : t.yoursWrites)
                : (a.access === "read" ? t.theirs : a.access === "send" ? t.theirsSends : t.theirsWrites)(names.nameOf(a.account) ?? copy.notices.someone);
              return <SecurityNoticeBanner key={`${a.account}-${String(a.you)}`} reasonCode={a.you ? "agent_yours" : "agent_theirs"} label={label} />;
            })}
            {/* And who has a bot: it reads what they say (ADR-0448). */}
            {bots === 0 ? null : <SecurityNoticeBanner reasonCode="group_bot" label={copy.scope.bot.here(bots)} />}
            {pausedBots === 0 ? null : <Text as="p" size="sm">{copy.scope.bot.herePaused(pausedBots)}</Text>}
            {photo === undefined ? null : <div className="om-group-photo"><Avatar name={detail.summary.name} size="lg" photo={photo} /></div>}
            {detail.canManageProfile === true || !detail.description ? null : <Text as="p"><bdi>{detail.description}</bdi></Text>}
            {may.you?.owner === true && owners === 1 && members > 1 ? <Text as="p" size="sm" tone="secondary">{c.secondOwner}</Text> : null}
            <ul className="om-group-navs">
              {nav(c.people, "people", copy.chat.people(detail.summary.members))}
              {detail.community === undefined ? null : nav(copy.community.title, "community", detail.community.name)}
              {may.full ? nav(rows.send.title, "send", p.membersMaySend !== false ? rows.send.everyone : rows.send.admins) : null}
              {may.full ? nav(rows.add.title, "add", p.membersMayInvite ? rows.add.anyone : rows.add.admins) : null}
              {onThreads === undefined ? null : (
                <li><button type="button" className="om-group-nav" onClick={onThreads}><span className="om-group-nav__text">{copy.chat.thread.all}</span><Icon name="chat" size={16} /></button></li>
              )}
              {onNewTopic === undefined || detail.canCreateTopics !== true ? null : (
                <li><button type="button" className="om-group-nav" onClick={onNewTopic}><span className="om-group-nav__text">{copy.topics.create}</span><Icon name="plus" size={16} /></button></li>
              )}
            </ul>
            {mute === undefined ? null : <MuteRow mute={mute} copy={copy.members.mute} />}
            <ul className="om-group-navs">{nav(c.more, "more")}</ul>
          </>
        ) : null}

        {view.k === "people" ? <GroupMembers services={services} copy={copy} detail={detail} names={names} invites={invites} chats={chats} mayAdd={may.addPeople} onChanged={onChanged} onOpenPerson={(account) => { open({ k: "person", account }); }} /> : null}
        {person === undefined ? null : <GroupPerson key={person.p.account} services={services} copy={copy} detail={detail} person={person.p} name={person.text} onChanged={onChanged} onGone={back} />}
        {view.k === "send" ? settings(["send"]) : null}
        {view.k === "add" ? settings(["add"]) : null}

        {view.k === "more" ? (
          <>
            <ul className="om-group-navs">
              {nav(c.admins, "admins")}
              {detail.community !== undefined || detail.canManageProfile !== true || groupApiOf(services)?.communities === undefined ? null : nav(copy.community.title, "community")}
              {may.full ? nav(c.membersCan, "can") : null}
              {may.setting("join") ? nav(c.joining, "joining") : null}
              {detail.links === undefined || (detail.canMakeLink !== true && detail.links.length === 0) ? null : nav(copy.links.title, "links")}
              {nav(c.safety, "safety")}
              {showDelivery ? nav(copy.delivery.title, "delivery", delivery === null ? copy.delivery.direct : copy.delivery.beacon) : null}
              {nav(c.recent, "recent")}
              {detail.canManageProfile === true ? nav(c.nameAndDescription, "profile") : null}
            </ul>
            {organize === undefined ? null : <OrganizeRow organize={organize} copy={copy.members.organize} onMarkedUnread={() => { onClose(); onMarkedUnread?.(); }} />}
            {archive === undefined ? null : <ArchiveRow archive={archive} copy={copy.members.archive} />}
            {onSelectMessages === undefined ? null : <div className="om-contact__actions"><Button onClick={onSelectMessages}>{copy.chat.select.open}</Button></div>}
            <ClearChatRow services={services} conversationId={detail.summary.conversationId} copy={copy.chat.change} onCleared={() => { onChanged("admin"); }} />
            <GroupLeave services={services} copy={copy} detail={detail} rows={list.rows} onChanged={() => { onChanged("admin"); }} onLeft={onLeft} />
            <RoomScope services={services} copy={copy} detail={detail} />
          </>
        ) : null}

        {view.k === "admins" ? (
          <ul className="om-group-navs">
            {list.rows.filter(({ p: x }) => x.status === "member" && (x.owner === true || x.admin === true || x.roles.some((r) => r.toLowerCase() === "admin"))).map(({ p: x, text }) => {
              const inner = <span className="om-group-nav__text"><bdi>{text}</bdi><span className="om-group-nav__value">{personLine(copy, detail, invites, x)}</span></span>;
              return (
                <li key={x.account}>
                  {hasPersonActions(detail, x)
                    ? <button type="button" className="om-group-nav" onClick={() => { open({ k: "person", account: x.account }); }}>{inner}<Icon name="chevron" size={16} /></button>
                    : <div className="om-group-nav">{inner}</div>}
                </li>
              );
            })}
          </ul>
        ) : null}
        {view.k === "can" ? settings(["send", "add", "upload", "react", "pin", "change_info"]) : null}
        {view.k === "joining" ? settings(may.full ? ["join", "device"] : ["join"]) : null}
        {view.k === "safety" ? <>{settings(["level", "history", "timer"])}<ModerationSettings services={services} copy={copy} detail={detail} label={label} onChanged={() => { onChanged("admin"); }} /></> : null}
        {view.k === "community" ? <CommunityPage services={services} copy={copy} detail={detail} onChanged={() => { onChanged("admin"); }} /> : null}
        {view.k === "links" ? <GroupLinks services={services} copy={copy} detail={detail} label={label} isYou={names.isYou} sharing={sharing} onChanged={() => { onChanged("admin"); }} /> : null}
        {view.k === "recent" ? (() => {
          const all = recent();
          return all.length === 0 ? <Text as="p" size="sm" tone="secondary">{c.noRecent}</Text> : (
            <ul className="om-group-recent">
              {all.map((n) => <NoticeLine key={`${String(n.atMs)}-${n.byAccount}-${n.changes.map((x) => `${x.field}:${x.to}:${x.from}`).join()}`} copy={copy} notice={n} when={copy.chat.formatTime(n.atMs)}
                who={names.isYou(n.byAccount) ? copy.notices.youChanged : names.nameOf(n.byAccount) === null ? copy.notices.someone : label(n.byAccount)} whom={(a) => (names.isYou(a) ? null : label(a))} />)}
            </ul>
          );
        })() : null}
        {view.k === "delivery" ? (delivery === null ? (
          <>
            <Text as="p">{copy.delivery.offer}</Text>
            <div className="om-contact__actions"><Button disabled={busy} onClick={() => { void setDelivery(true); }}>{copy.delivery.use}</Button></div>
          </>
        ) : (
          <>
            <Text as="p"><bdi>{copy.delivery.via(hostOf(delivery))}</bdi></Text>
            <label className="om-contact__calls">
              <input type="checkbox" role="switch" checked={detail.alerts === true} disabled={busy} aria-describedby={alertsHint} onChange={(e) => { void setAlerts(e.target.checked); }} />
              {" "}{copy.delivery.alerts}
            </label>
            <Text as="p" size="sm" tone="secondary" id={alertsHint}>{copy.delivery.alertsHint}</Text>
            {detail.canManageDelivery !== true ? null : (
              <>
                <Text as="p" size="sm" tone="secondary">{copy.delivery.stopCost}</Text>
                <div className="om-contact__actions"><Button variant="secondary" disabled={busy} onClick={() => { void setDelivery(false); }}>{copy.delivery.stop}</Button></div>
              </>
            )}
          </>
        )) : null}
        {view.k === "profile" ? <GroupProfile services={services} copy={copy} detail={detail} onChanged={() => { onChanged("admin"); }} /> : null}

        {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
      </div>
    </Sheet>
  );
}
