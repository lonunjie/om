import { useCallback, useMemo, useState } from "react";
import type { GroupApi, GroupDetailView, GroupScopeView, GroupTopicStatus, GroupTopicView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import { MAX_TOPIC_TITLE_BYTES } from "../actions/registry";
import type { GroupsCopy } from "./copy";
import { useChangeFeed } from "./hooks";
import { groupApiOf, runGroupAction } from "./services";
import "./groups.css";

export interface RoomScopeProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly detail: GroupDetailView;
}

type ScopeApi = GroupApi & Required<Pick<GroupApi, "topics" | "scope">>;

/** The groups path with the Room's topics and scope views, or null: a release client has neither, and then nothing is shown. */
export function roomScopeApiOf(s: ConversationServices): ScopeApi | null {
  const api = groupApiOf(s);
  return api?.topics !== undefined && api.scope !== undefined ? (api as ScopeApi) : null;
}

const NONE: readonly never[] = [];

/**
 * A Room's topics, services and bridges (ADR-0303 slice 4), engineering build only. Everything is read from Core's Room state, which every
 * member's device builds from the same messages, so a change another member makes shows here once it arrives (the change feed re-reads).
 * Core checks each step exactly as every member will (`room.create_topic`, `room.manage_topics`) and the screen says its refusal in words.
 */
export function RoomScope({ services, copy, detail }: RoomScopeProps) {
  const api = roomScopeApiOf(services);
  const c = copy.scope;
  const id = detail.summary.conversationId;
  const [tick, setTick] = useState(0);
  const reread = useCallback(() => { setTick((n) => n + 1); }, []);
  useChangeFeed(api ?? undefined, services.ctx.profileId, api !== null, reread, false);
  const { topics, scope } = useMemo(() => {
    // `tick` is a re-read trigger, not an input.
    // eslint-disable-next-line @typescript-eslint/no-meaningless-void-operator
    void tick;
    if (api === null) return { topics: NONE, scope: NONE };
    try { return { topics: api.topics(services.ctx, id), scope: api.scope(services.ctx, id) }; } catch { return { topics: NONE, scope: NONE }; }
  }, [api, services.ctx, id, tick]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  if (api === null) return null;

  const run = async (actionId: string, params: Readonly<Record<string, unknown>>, after?: () => void): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid("");
    const r = await runGroupAction(services, actionId, params);
    setBusy(false);
    reread();
    if (r.ok) { after?.(); setSaid(c.changed); return; }
    setProblem(copy.refused(r.refused));
  };
  const tooLong = new TextEncoder().encode(title).length > MAX_TOPIC_TITLE_BYTES;
  const serviceRows = scope.filter((v) => v.object === "service");
  const bridgeRows = scope.filter((v) => v.object === "bridge");

  return (
    <section className="om-room-scope" aria-labelledby="om-room-scope-title">
      <Text as="h3" size="md" weight="bold" id="om-room-scope-title">{c.title}</Text>
      <Text as="p" size="sm" tone="secondary">{c.note}</Text>

      <Text as="h4" size="md" weight="bold">{c.topics}</Text>
      {topics.length === 0 ? <Text as="p">{c.noTopics}</Text> : (
        <ul className="om-room-scope__list">
          {topics.map((t) => <TopicRow key={t.id} copy={copy} topic={t} busy={busy} onStatus={(status) => { void run("group-set-topic-status", { conversationId: id, topicId: t.id, status }); }} />)}
        </ul>
      )}
      <form className="om-room-scope__new" onSubmit={(e) => { e.preventDefault(); if (title.trim() !== "" && !tooLong) void run("group-create-topic", { conversationId: id, title }, () => { setTitle(""); }); }}>
        <label className="om-room-scope__label">
          <Text as="span">{c.newTopic}</Text>
          <input className="om-group-form__input" autoComplete="off" value={title} onChange={(e) => { setTitle(e.target.value); }} aria-invalid={tooLong ? "true" : undefined} aria-describedby={tooLong ? "om-room-scope-too-long" : undefined} />
        </label>
        {tooLong ? <Text as="p" size="sm" id="om-room-scope-too-long">{c.titleTooLong}</Text> : null}
        <Button type="submit" variant="secondary" disabled={busy || title.trim() === "" || tooLong}>{c.create}</Button>
      </form>
      {problem === null ? null : <p className="om-room-scope__problem" role="alert">{problem}</p>}
      <p className="om-visually-hidden" role="status">{said}</p>

      <ScopeList copy={copy} heading={c.services} empty={c.noServices} rows={serviceRows} count={c.installs} />
      <ScopeList copy={copy} heading={c.bridges} empty={c.noBridges} rows={bridgeRows} count={c.mappings} />
    </section>
  );
}

function TopicRow({ copy, topic, busy, onStatus }: { readonly copy: GroupsCopy; readonly topic: GroupTopicView; readonly busy: boolean; readonly onStatus: (s: GroupTopicStatus) => void }) {
  const c = copy.scope;
  return (
    <li className="om-room-scope__row">
      <Text as="p" weight="bold"><bdi>{topic.title}</bdi></Text>
      <Text as="p" size="sm" tone="secondary">{c.status(topic.status)}</Text>
      {topic.canManage ? (
        <div className="om-room-scope__actions">
          {topic.status === 1 ? <Button variant="quiet" disabled={busy} onClick={() => { onStatus(2); }}>{c.resolve}</Button> : <Button variant="quiet" disabled={busy} onClick={() => { onStatus(1); }}>{c.reopen}</Button>}
          {topic.status === 3 ? null : <Button variant="quiet" disabled={busy} onClick={() => { onStatus(3); }}>{c.archive}</Button>}
        </div>
      ) : null}
    </li>
  );
}

function ScopeList({ copy, heading, empty, rows, count }: { readonly copy: GroupsCopy; readonly heading: string; readonly empty: string; readonly rows: readonly GroupScopeView[]; readonly count: (n: number) => string }) {
  const c = copy.scope;
  return (
    <>
      <Text as="h4" size="md" weight="bold">{heading}</Text>
      {rows.length === 0 ? <Text as="p">{empty}</Text> : (
        <ul className="om-room-scope__list">
          {rows.map((v) => (
            <li key={v.id} className="om-room-scope__row">
              <Text as="p" weight="bold"><code>{v.id.slice(0, 12)}</code></Text>
              {v.frozen || v.headVersion === null ? <Text as="p">{c.frozen}</Text> : <Text as="p" size="sm">{c.version(v.headVersion)} · {c.endpoints(v.usableEndpoints)}</Text>}
              <Text as="p" size="sm" tone="secondary">{count(v.records.length)}</Text>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
