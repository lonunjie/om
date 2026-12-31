import { useCallback, useId, useMemo, useState, type ReactNode } from "react";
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
 * A group's bots (ADR-0303, ADR-0448), and in engineering builds its bridges (ADR-0345). Everything is read from Core's Room state, which every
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

  const adding = admin && api.botFromLink !== undefined;
  const bridged = bridgeRows.length > 0;
  // Nothing to show and nothing to do: most people in most groups.
  if (!adding && !bridged && serviceRows.length === 0) return null;

  return (
    <section className="om-room-scope" aria-labelledby="om-room-scope-title">
      <Text as="h3" size="md" weight="bold" id="om-room-scope-title">{bridged ? c.titleWithBridges : c.title}</Text>
      {bridged ? <Text as="h4" size="md" weight="bold">{c.title}</Text> : null}
      {serviceRows.length === 0 ? <Text as="p">{c.noServices}</Text> : (
        <ul className="om-room-scope__list">
          {serviceRows.map((v) => <BotRow key={v.id} services={services} copy={copy} id={id} bot={v} gone={members.get(v.id) === 0} admin={admin} onChanged={reread} />)}
        </ul>
      )}
      {adding ? <AddBot services={services} copy={copy} api={api} id={id} onChanged={reread} /> : null}
      {bridged ? <ScopeList copy={copy} heading={c.bridges} rows={bridgeRows} count={c.mappings} /> : null}
    </section>
  );
}

interface Listed {
  readonly id: GroupId;
  readonly group: string;
  readonly bot: GroupScopeView;
  readonly gone: boolean;
  readonly admin: boolean;
  /** Who added it and when, where this device saw that happen. */
  readonly added: string | null;
}

/** Every bot in the person's groups. */
function listedBots(api: ScopeApi, services: ConversationServices, copy: GroupsCopy): readonly Listed[] {
  return api.list(services.ctx).flatMap((g) => {
    const detail = api.get(services.ctx, g.conversationId);
    const members = new Map((detail?.automated ?? []).filter((m) => m.kind === "service").map((m) => [m.id, m.endpoints]));
    if (detail === null || members.size === 0) return [];
    const notices = api.notices(services.ctx, g.conversationId);
    return api.scope(services.ctx, g.conversationId).filter((v) => v.object === "service" && members.has(v.id)).map((bot) => {
      const notice = [...notices].reverse().find((n) => n.changes.some((c) => c.field === "bot_added" && c.to === bot.id));
      const by = detail.people.find((p) => p.account === notice?.byAccount);
      const who = by?.you === true ? copy.notices.youChanged : by?.display ?? copy.notices.someone;
      return {
        id: g.conversationId, group: detail.summary.name, bot, gone: members.get(bot.id) === 0,
        admin: detail.canManageRoles ?? detail.canManageProfile === true,
        added: notice === undefined ? null : copy.scope.bot.addedBy(who, new Date(notice.atMs).toLocaleDateString()),
      };
    });
  });
}

/**
 * The bots in all of the person's groups, for Settings (ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE section 2 rule 7): where each is, who
 * added it and when, what it reads and can send, Remove for whoever manages that group and Withdraw key for whoever controls it.
 */
export function GroupBots({ services, copy }: { readonly services: ConversationServices; readonly copy: GroupsCopy }) {
  const api = roomScopeApiOf(services);
  const b = copy.scope.bot;
  const headingId = useId();
  const [tick, setTick] = useState(0);
  const reread = useCallback(() => { setTick((n) => n + 1); }, []);
  useChangeFeed(api ?? undefined, services.ctx.profileId, api !== null, reread, false);
  const rows = useMemo((): readonly Listed[] => {
    // `tick` is a re-read trigger, not an input.
    // eslint-disable-next-line @typescript-eslint/no-meaningless-void-operator
    void tick;
    if (api === null) return NONE;
    try { return listedBots(api, services, copy); } catch { return NONE; }
  }, [api, services, copy, tick]);
  if (api === null) return null;
  return (
    <section className="om-room-scope" aria-labelledby={headingId}>
      <Text as="h3" size="md" weight="bold" id={headingId}>{b.listTitle}</Text>
      {rows.length === 0 ? <Text as="p">{b.listEmpty}</Text> : (
        <ul className="om-room-scope__list">
          {rows.map((r) => (
            <BotRow key={`${r.id}-${r.bot.id}`} services={services} copy={copy} id={r.id} bot={r.bot} gone={r.gone} admin={r.admin} onChanged={reread}>
              <Text as="p" size="sm" tone="secondary"><bdi>{b.inGroup(r.group)}</bdi></Text>
              {r.added === null ? null : <Text as="p" size="sm" tone="secondary"><bdi>{r.added}</bdi></Text>}
            </BotRow>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What a bot's row can ask before doing: the action, the question, what it means, and the button that does it. */
type BotAsk = "remove" | "withdraw" | "approve";
const BOT_ACTION = { remove: "group-remove-bot", withdraw: "group-withdraw-bot-key", approve: "group-approve-bot" } as const;

function BotRow({ services, copy, id, bot, gone, admin, onChanged, children }: { readonly services: ConversationServices; readonly copy: GroupsCopy; readonly id: GroupId; readonly bot: GroupScopeView; readonly gone: boolean; readonly admin: boolean; readonly onChanged: () => void; readonly children?: ReactNode }) {
  const c = copy.scope;
  const b = c.bot;
  const [asking, setAsking] = useState<BotAsk | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = bot.name ?? b.unnamed;
  const run = async (ask: BotAsk): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, BOT_ACTION[ask], { conversationId: id, serviceId: bot.id });
    setBusy(false);
    if (r.ok) { setAsking(null); onChanged(); } else setProblem(copy.refused(r.refused));
  };
  // Whoever controls the bot may withdraw its key, admin or not; once no key is left there is nothing to withdraw.
  const withdrawable = bot.mine === true && !gone && bot.usableEndpoints > 0;
  const frozen = bot.frozen || bot.headVersion === null;
  // Everybody sees that it is paused; Core says who may approve it (ADR-0463).
  const paused = bot.paused === true && !gone;
  const approvable = paused && bot.canApprove === true && !frozen;
  const asked = {
    remove: { title: b.removeAsk(name), note: b.removeNote, yes: b.remove },
    withdraw: { title: b.withdrawAsk(name), note: b.withdrawNote, yes: b.withdraw },
    approve: { title: b.approveAsk(name), note: b.approveNote, yes: b.approve },
  };
  const ask = asking === "approve" && !approvable ? null : asking;
  return (
    <li className="om-room-scope__row">
      <Text as="p" weight="bold"><bdi>{name}</bdi></Text>
      {children}
      {frozen ? <Text as="p">{c.frozen}</Text> : null}
      <Text as="p" size="sm">{gone ? b.withdrawn : paused ? b.paused : <>{b.reads} {bot.posts === true ? b.posts : b.silent}</>}</Text>
      {ask !== null ? null : (
        <span className="om-edit__actions">
          {approvable ? <Button variant="secondary" onClick={() => { setAsking("approve"); }}>{b.approve}</Button> : null}
          {withdrawable ? <Button variant="quiet" onClick={() => { setAsking("withdraw"); }}>{b.withdraw}</Button> : null}
          {admin ? <Button variant="quiet" onClick={() => { setAsking("remove"); }}>{b.remove}</Button> : null}
        </span>
      )}
      {ask === null ? null : (
        <div role="group" aria-label={asked[ask].title}>
          <Text as="p">{asked[ask].title}</Text>
          <Text as="p" size="sm" tone="secondary">{asked[ask].note}</Text>
          <span className="om-edit__actions">
            <Button variant={ask === "approve" ? "primary" : "danger"} disabled={busy} onClick={() => { void run(ask); }}>{asked[ask].yes}</Button>
            <Button variant="quiet" onClick={() => { setAsking(null); setProblem(null); }}>{b.cancel}</Button>
          </span>
        </div>
      )}
      {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
    </li>
  );
}

/** Paste the bot's link, see whose it is and what adding it means, then say yes (ADR-0446). */
function AddBot({ services, copy, api, id, onChanged }: { readonly services: ConversationServices; readonly copy: GroupsCopy; readonly api: GroupApi; readonly id: GroupId; readonly onChanged: () => void }) {
  const b = copy.scope.bot;
  const inputId = useId();
  const hintId = useId();
  const [link, setLink] = useState("");
  const [card, setCard] = useState<{ readonly link: string; readonly name: string; readonly blob: string } | null>(null);
  const [status, setStatus] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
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
  if (!open) return <Button variant="quiet" onClick={() => { setOpen(true); }}>{b.add}</Button>;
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

function ScopeList({ copy, heading, rows, count }: { readonly copy: GroupsCopy; readonly heading: string; readonly rows: readonly GroupScopeView[]; readonly count: (n: number) => string }) {
  const c = copy.scope;
  return (
    <>
      <Text as="h4" size="md" weight="bold">{heading}</Text>
      <ul className="om-room-scope__list">
        {rows.map((v) => (
          <li key={v.id} className="om-room-scope__row">
            <Text as="p" weight="bold"><code>{v.id.slice(0, 12)}</code></Text>
            {v.frozen || v.headVersion === null ? <Text as="p">{c.frozen}</Text> : <Text as="p" size="sm">{c.version(v.headVersion)} · {c.endpoints(v.usableEndpoints)}</Text>}
            <Text as="p" size="sm" tone="secondary">{count(v.records.length)}</Text>
          </li>
        ))}
      </ul>
    </>
  );
}
