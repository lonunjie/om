import { useCallback, useId, useMemo, useState } from "react";
import type { GroupApi, GroupDetailView, GroupId, GroupScopeView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { useChangeFeed } from "./hooks";
import { groupApiOf, runGroupAction } from "./services";
import "./groups.css";

export interface RoomScopeProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly detail: GroupDetailView;
}

type ScopeApi = GroupApi & Required<Pick<GroupApi, "scope">>;

/** The groups path with the Room's scope view, or null: a release client has none, and then nothing is shown. */
export function roomScopeApiOf(s: ConversationServices): ScopeApi | null {
  const api = groupApiOf(s);
  return api?.scope !== undefined ? (api as ScopeApi) : null;
}

const NONE: readonly never[] = [];

/**
 * A Room's services and bridges (ADR-0303 slice 4), engineering build only. Everything is read from Core's Room state, which every
 * member's device builds from the same messages, so a change another member makes shows here once it arrives (the change feed re-reads).
 */
export function RoomScope({ services, copy, detail }: RoomScopeProps) {
  const api = roomScopeApiOf(services);
  const c = copy.scope;
  const id = detail.summary.conversationId;
  const [tick, setTick] = useState(0);
  const reread = useCallback(() => { setTick((n) => n + 1); }, []);
  useChangeFeed(api ?? undefined, services.ctx.profileId, api !== null, reread, false);
  const scope = useMemo(() => {
    // `tick` is a re-read trigger, not an input.
    // eslint-disable-next-line @typescript-eslint/no-meaningless-void-operator
    void tick;
    if (api === null) return NONE;
    try { return api.scope(services.ctx, id); } catch { return NONE; }
  }, [api, services.ctx, id, tick]);
  if (api === null) return null;
  // A removed bot's head stays in the group's record; only one that is still a member is listed (ADR-0309 rule 10).
  const members = new Map((detail.automated ?? []).filter((m) => m.kind === "service").map((m) => [m.id, m.endpoints]));
  const serviceRows = scope.filter((v) => v.object === "service" && members.has(v.id));
  const bridgeRows = scope.filter((v) => v.object === "bridge");
  const admin = detail.canManageRoles ?? detail.canManageProfile === true;

  return (
    <section className="om-room-scope" aria-labelledby="om-room-scope-title">
      <Text as="h3" size="md" weight="bold" id="om-room-scope-title">{c.title}</Text>
      <Text as="p" size="sm" tone="secondary">{c.note}</Text>
      <Text as="h4" size="md" weight="bold">{c.services}</Text>
      {serviceRows.length === 0 ? <Text as="p">{c.noServices}</Text> : (
        <ul className="om-room-scope__list">
          {serviceRows.map((v) => <BotRow key={v.id} services={services} copy={copy} id={id} bot={v} gone={members.get(v.id) === 0} admin={admin} onChanged={reread} />)}
        </ul>
      )}
      {admin && api.botFromLink !== undefined ? <AddBot services={services} copy={copy} api={api} id={id} onChanged={reread} /> : null}
      <ScopeList copy={copy} heading={c.bridges} empty={c.noBridges} rows={bridgeRows} count={c.mappings} />
    </section>
  );
}

function BotRow({ services, copy, id, bot, gone, admin, onChanged }: { readonly services: ConversationServices; readonly copy: GroupsCopy; readonly id: GroupId; readonly bot: GroupScopeView; readonly gone: boolean; readonly admin: boolean; readonly onChanged: () => void }) {
  const c = copy.scope;
  const b = c.bot;
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = bot.name ?? b.unnamed;
  const remove = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, "group-remove-bot", { conversationId: id, serviceId: bot.id });
    setBusy(false);
    if (r.ok) { setAsking(false); onChanged(); } else setProblem(copy.refused(r.refused));
  };
  return (
    <li className="om-room-scope__row">
      <Text as="p" weight="bold"><bdi>{name}</bdi></Text>
      {bot.frozen || bot.headVersion === null ? <Text as="p">{c.frozen}</Text> : null}
      <Text as="p" size="sm">{gone ? b.withdrawn : <>{b.reads} {bot.posts === true ? b.posts : b.silent}</>}</Text>
      {!admin ? null : !asking ? <Button variant="quiet" onClick={() => { setAsking(true); }}>{b.remove}</Button> : (
        <div role="group" aria-label={b.removeAsk(name)}>
          <Text as="p">{b.removeAsk(name)}</Text>
          <Text as="p" size="sm" tone="secondary">{b.removeNote}</Text>
          <span className="om-edit__actions">
            <Button variant="danger" disabled={busy} onClick={() => { void remove(); }}>{b.remove}</Button>
            <Button variant="quiet" onClick={() => { setAsking(false); setProblem(null); }}>{b.cancel}</Button>
          </span>
        </div>
      )}
      {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
    </li>
  );
}

/** Paste the bot's link, see whose it is and what adding it means, then say yes (ADR-0443). */
function AddBot({ services, copy, api, id, onChanged }: { readonly services: ConversationServices; readonly copy: GroupsCopy; readonly api: GroupApi; readonly id: GroupId; readonly onChanged: () => void }) {
  const b = copy.scope.bot;
  const inputId = useId();
  const hintId = useId();
  const [link, setLink] = useState("");
  const [card, setCard] = useState<{ readonly link: string; readonly name: string; readonly blob: string } | null>(null);
  const [status, setStatus] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const check = async (e: { preventDefault: () => void }): Promise<void> => {
    e.preventDefault();
    const text = link.trim();
    if (busy || text === "" || api.botFromLink === undefined) return;
    setBusy(true);
    setStatus(null);
    const r = await api.botFromLink(services.ctx, text);
    setBusy(false);
    if (r.ok) setCard({ link: text, name: r.name, blob: r.blob }); else setStatus({ ok: false, text: copy.refused(r.refused) });
  };
  const add = async (): Promise<void> => {
    if (busy || card === null) return;
    setBusy(true);
    setStatus(null);
    const r = await runGroupAction(services, "group-add-bot", { conversationId: id, link: card.link, blob: card.blob });
    setBusy(false);
    if (r.ok) { setCard(null); setLink(""); setStatus({ ok: true, text: b.added }); onChanged(); } else setStatus({ ok: false, text: copy.refused(r.refused) });
  };
  return (
    <>
      {card === null ? (
        <form className="om-group-form" aria-label={b.add} onSubmit={(e) => { void check(e); }}>
          <label className="om-group-form__field" htmlFor={inputId}>
            <span>{b.link}</span>
            <input id={inputId} type="text" className="om-group-form__input" value={link} maxLength={4096} autoComplete="off" spellCheck={false} aria-describedby={hintId} onChange={(e) => { setLink(e.target.value); setStatus(null); }} />
          </label>
          <Text as="p" size="sm" tone="secondary" id={hintId}>{b.linkHint}</Text>
          <Button type="submit" variant="secondary" disabled={busy || link.trim() === ""}>{b.check}</Button>
        </form>
      ) : (
        <div className="om-group-form" role="group" aria-label={b.confirm(card.name)}>
          <Text as="p" weight="bold"><bdi>{b.confirm(card.name)}</bdi></Text>
          <Text as="p" size="sm">{b.warning}</Text>
          <span className="om-edit__actions">
            <Button variant="primary" disabled={busy} onClick={() => { void add(); }}>{b.yes}</Button>
            <Button variant="quiet" onClick={() => { setCard(null); setStatus(null); }}>{b.cancel}</Button>
          </span>
        </div>
      )}
      {status === null ? null : <p role={status.ok ? "status" : "alert"} className={status.ok ? "om-group-form__done" : "om-group-form__problem"}>{status.text}</p>}
    </>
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
