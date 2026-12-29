// SPDX-License-Identifier: MPL-2.0
import { useState, useSyncExternalStore } from "react";
import type { GroupId, GroupTopicView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { IconButton } from "../shell/primitives/IconButton";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import { Sheet } from "../shell/layout/Sheet";
import { MAX_TOPIC_TITLE_BYTES } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { groupApiOf, runGroupAction } from "./services";
import "./groups.css";

// Which topic of a group is open. The timeline and the box to write in are placed apart by the host, so both read it here;
// it is a view choice on this screen only, never saved and never sent.
const chosen = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function chooseTopic(services: ConversationServices, groupId: GroupId, topicId: string | null): void {
  const key = `${services.ctx.profileId}:${groupId}`;
  if (topicId === null) chosen.delete(key);
  else chosen.set(key, topicId);
  for (const l of listeners) l();
}

function topicsOf(services: ConversationServices, groupId: GroupId): readonly GroupTopicView[] {
  try { return groupApiOf(services)?.topics?.(services.ctx, groupId) ?? []; } catch { return []; }
}

export interface Topics {
  /** Every topic of the group, oldest first, archived ones included. */
  readonly all: readonly GroupTopicView[];
  /** The one being looked at; `null` is the whole group. */
  readonly open: GroupTopicView | null;
}

/** Read again on each render: the caller renders again whenever the group changes. */
export function useTopics(services: ConversationServices, groupId: GroupId): Topics {
  const key = `${services.ctx.profileId}:${groupId}`;
  const id = useSyncExternalStore(subscribe, () => chosen.get(key) ?? null, () => null);
  const all = topicsOf(services, groupId);
  return { all, open: all.find((t) => t.id === id && t.status !== 3) ?? null };
}

const tooLong = (title: string): boolean => new TextEncoder().encode(title).length > MAX_TOPIC_TITLE_BYTES;

function TitleForm({ copy, initial, submit, busy, onSubmit }: { readonly copy: GroupsCopy; readonly initial: string; readonly submit: string; readonly busy: boolean; readonly onSubmit: (title: string) => void }) {
  const c = copy.topics;
  const [title, setTitle] = useState(initial);
  const long = tooLong(title);
  return (
    <form className="om-group-form" onSubmit={(e) => { e.preventDefault(); if (title.trim() !== "" && !long) onSubmit(title.trim()); }}>
      <label className="om-group-form__field">
        <Text as="span">{c.name}</Text>
        <input className="om-group-form__input" autoComplete="off" data-sheet-initial value={title} onChange={(e) => { setTitle(e.target.value); }} aria-invalid={long ? "true" : undefined} />
      </label>
      {long ? <Text as="p" size="sm" role="status">{c.tooLong}</Text> : null}
      <Button type="submit" variant="primary" disabled={busy || title.trim() === "" || long}>{submit}</Button>
    </form>
  );
}

/** The sheet that starts a topic, and then opens it. */
export function NewTopicSheet({ services, copy, groupId, onClose }: { readonly services: ConversationServices; readonly copy: GroupsCopy; readonly groupId: GroupId; readonly onClose: () => void }) {
  const c = copy.topics;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const create = async (title: string): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const before = new Set(topicsOf(services, groupId).map((t) => t.id));
    const r = await runGroupAction(services, "group-create-topic", { conversationId: groupId, title });
    setBusy(false);
    if (!r.ok) { setProblem(copy.refused(r.refused)); return; }
    const made = topicsOf(services, groupId).find((t) => !before.has(t.id));
    if (made !== undefined) chooseTopic(services, groupId, made.id);
    onClose();
  };
  return (
    <Sheet title={c.create} closeLabel={c.close} onClose={onClose}>
      <TitleForm copy={copy} initial="" submit={c.createButton} busy={busy} onSubmit={(t) => { void create(t); }} />
      {problem === null ? null : <p className="om-composer__notice" role="alert">{problem}</p>}
    </Sheet>
  );
}

/** What this person asked of one topic for themselves (ADR-0434). It tells nobody else anything. */
export type TopicAttention = "follow" | "mute";
export interface TopicAttentionControl {
  readonly get: (topicId: string) => TopicAttention | null;
  readonly set: (topicId: string, value: TopicAttention | null) => void;
}

/** A member of the group as the topic's page names them. */
export interface TopicPerson {
  readonly account: string;
  readonly name: string;
}

export interface TopicBarProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly groupId: GroupId;
  readonly topics: Topics;
  readonly canCreate: boolean;
  /** Follow and mute; without it neither is offered. */
  readonly attention?: TopicAttentionControl | undefined;
  readonly people: readonly TopicPerson[];
  /** This person may choose who moderates a topic. */
  readonly canAppoint: boolean;
  /** Read the group again after a topic changed. */
  readonly onChanged: () => void;
}

/** "All" and one button per topic, shown only once the group has a topic. */
export function TopicBar({ services, copy, groupId, topics, canCreate, attention, people, canAppoint, onChanged }: TopicBarProps) {
  const c = copy.topics;
  // The options belong to one topic: when that one is no longer open they are gone, and never those of the next one.
  const [sheet, setSheet] = useState<"new" | { readonly optionsOf: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const shown = topics.all.filter((t) => t.status !== 3);
  const open = topics.open;
  if (topics.all.length === 0) return null;
  const moderators = open?.moderators ?? [];
  const nameOf = (account: string): string => people.find((p) => p.account === account)?.name ?? "";
  const asks = open === null ? null : attention?.get(open.id) ?? null;
  // The options are worth a button when there is something in them for this person.
  const options = open !== null && (open.canManage || attention !== undefined || canAppoint || moderators.length > 0);
  const titleOf = (t: GroupTopicView): string => (t.canManage ? c.options(t.title) : c.view(t.title));
  const appoint = async (topic: string, account: string, on: boolean): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, "group-room-setting", { conversationId: groupId, setting: { topic_moderator: { topic, account, on } } });
    setBusy(false);
    onChanged();
    if (r.ok) setAdding(false);
    else setProblem(copy.refused(r.refused));
  };
  const run = async (actionId: string, params: Readonly<Record<string, unknown>>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, actionId, params);
    setBusy(false);
    onChanged();
    if (r.ok) setSheet(null);
    else setProblem(copy.refused(r.refused));
  };
  return (
    <>
      <nav className="om-topics" aria-label={c.label}>
        <button type="button" className="om-topics__chip" aria-pressed={open === null} onClick={() => { chooseTopic(services, groupId, null); }}>{c.all}</button>
        {shown.map((t) => (
          <button key={t.id} type="button" className="om-topics__chip" aria-pressed={open?.id === t.id} onClick={() => { chooseTopic(services, groupId, t.id); }}>
            {t.status === 2 ? <><Icon name="check" size={14} /><span className="om-visually-hidden">{c.resolved}</span></> : null}
            {attention?.get(t.id) === "mute" ? <><Icon name="bellOff" size={14} /><span className="om-visually-hidden">{c.mutedMark}</span></> : null}
            <bdi>{t.title}</bdi>
          </button>
        ))}
        {open !== null && options ? <button type="button" className="om-topics__chip" aria-label={titleOf(open)} onClick={() => { setProblem(null); setAdding(false); setSheet({ optionsOf: open.id }); }}><Icon name="more" size={16} /></button> : null}
        {canCreate ? <button type="button" className="om-topics__chip" aria-label={c.create} onClick={() => { setSheet("new"); }}><Icon name="plus" size={16} /></button> : null}
      </nav>
      {sheet === "new" ? <NewTopicSheet services={services} copy={copy} groupId={groupId} onClose={() => { setSheet(null); onChanged(); }} /> : null}
      {sheet !== null && sheet !== "new" && open !== null && sheet.optionsOf === open.id ? (
        <Sheet title={titleOf(open)} closeLabel={c.close} onClose={() => { setSheet(null); }}>
          {attention === undefined ? null : <>
            <div className="om-topics__actions">
              {(["follow", "mute"] as const).map((v) => (
                <button key={v} type="button" className="om-topics__chip" aria-pressed={asks === v} onClick={() => { attention.set(open.id, asks === v ? null : v); onChanged(); }}>
                  <Icon name={v === "follow" ? "bell" : "bellOff"} size={16} />{v === "follow" ? c.follow : c.mute}
                </button>
              ))}
            </div>
            <Text as="p" size="sm" tone="secondary">{c.followNote}</Text>
          </>}
          {open.canManage ? <>
          <TitleForm key={open.id} copy={copy} initial={open.title} submit={c.rename} busy={busy} onSubmit={(title) => { void run("group-rename-topic", { conversationId: groupId, topicId: open.id, title }); }} />
          <div className="om-topics__actions">
            <Button variant="secondary" disabled={busy} onClick={() => { void run("group-set-topic-status", { conversationId: groupId, topicId: open.id, status: open.status === 2 ? 1 : 2 }); }}>{open.status === 2 ? c.reopen : c.resolve}</Button>
            <Button variant="quiet" disabled={busy} onClick={() => { void run("group-set-topic-status", { conversationId: groupId, topicId: open.id, status: 3 }); }}>{c.archive}</Button>
          </div>
          <Text as="p" size="sm" tone="secondary">{c.archiveNote}</Text>
          </> : null}
          {moderators.length === 0 && !canAppoint ? null : <section className="om-topics__moderators" aria-label={c.moderators}>
            <Text as="h3" size="sm">{c.moderators}</Text>
            <ul className="om-topics__list">
              {moderators.map((a) => (
                <li key={a} className="om-topics__moderator">
                  <bdi>{nameOf(a)}</bdi>
                  {canAppoint ? <IconButton label={c.removeModerator(nameOf(a))} icon={<Icon name="close" size={16} />} disabled={busy} onClick={() => { void appoint(open.id, a, false); }} /> : null}
                </li>
              ))}
            </ul>
            <Text as="p" size="sm" tone="secondary">{c.moderatorsNote}</Text>
            {!canAppoint ? null : adding ? (
              <div className="om-topics__list">
                {people.filter((p) => !moderators.includes(p.account)).map((p) => (
                  <Button key={p.account} variant="secondary" disabled={busy} onClick={() => { void appoint(open.id, p.account, true); }}><bdi>{p.name}</bdi></Button>
                ))}
              </div>
            ) : <Button variant="quiet" onClick={() => { setAdding(true); }}>{c.addModerator}</Button>}
          </section>}
          {problem === null ? null : <p className="om-composer__notice" role="alert">{problem}</p>}
        </Sheet>
      ) : null}
    </>
  );
}

/** Pick where a message belongs: one of the topics, or none. */
export function MoveTopicSheet({ copy, topics, current, onPick, onClose }: { readonly copy: GroupsCopy; readonly topics: Topics; readonly current: string | undefined; readonly onPick: (topicId: string | null) => void; readonly onClose: () => void }) {
  const c = copy.topics;
  return (
    <Sheet title={c.move} closeLabel={c.close} onClose={onClose}>
      <div className="om-topics__list">
        {topics.all.filter((t) => t.status !== 3 && t.id !== current).map((t) => (
          <Button key={t.id} variant="secondary" onClick={() => { onPick(t.id); }}><bdi>{t.title}</bdi></Button>
        ))}
        {current === undefined ? null : <Button variant="quiet" onClick={() => { onPick(null); }}>{c.noTopic}</Button>}
      </div>
    </Sheet>
  );
}
