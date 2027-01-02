// Settings > Devices > Agent access (ADR-0421): connect the person's own agent, choose what it gets chat by chat, see
// what it did, and take it away. Core decides everything; this screen only asks.
import { useId, useState } from "react";
import type { AgentAccess, ConversationId, ConversationSummary } from "@om/platform-api";
import { Button, Icon, Sheet, Text, useGroups, useLiveQuery, useOperation, type ConversationServices } from "@om/ui";
import { agentCopy as t } from "../../copy/en";
import { isConnectCode } from "./link";
import type { AgentHost, PendingSend } from "./useAgentHost";
import "./agent.css";

const DAY = 86_400_000;
const DURATIONS = [1, 7, 30, 90, 180, 365] as const;
/** The choice with no end, and the end Core takes for it (`AGENT_NO_END_MS`, ADR-0471). */
const FOREVER = 0;
const NO_END_MS = 253_402_214_400_000;
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" });
const nameOf = (c: ConversationSummary): string => c.nickname ?? c.displayName;

export function AgentSettings({ services, host }: { readonly services: ConversationServices; readonly host: AgentHost }) {
  const chats = useLiveQuery(services, { kind: "GetConversationList", ctx: services.ctx }, "agent-chats");
  const groups = useGroups(services).groups;
  const op = useOperation(services);
  const [name, setName] = useState<string>(t.defaultName);
  const [days, setDays] = useState<number>(30);
  const [code, setCode] = useState("");
  const [asking, setAsking] = useState(false);
  const [warning, setWarning] = useState(false);
  const nameId = useId();
  const daysId = useId();
  const markId = useId();
  const view = host.view;
  if (view === null || chats.status !== "ready") return <Text>{t.loading}</Text>;
  const list = chats.value.value;
  // One-to-one chats the person can write in, then their groups.
  const choosable = [
    ...list.filter((c) => c.relationship === "active" && c.blocked !== true && c.closed !== true).map((c) => ({ id: c.id, name: nameOf(c) })),
    ...groups.map((g) => ({ id: g.conversationId as string as ConversationId, name: g.name })),
  ];
  const called = (id: string | undefined): string => choosable.find((c) => c.id === id)?.name ?? t.aChat;
  const mine = view.mine;
  const rejected = op.state.phase === "observing" && op.state.outcome?.kind === "Rejected" ? op.state.outcome.reason : null;
  const failed = op.state.phase === "failed" || rejected !== null;
  const needsCode = host.record.code === null || host.link === "wrong_code";

  const connect = async (): Promise<void> => {
    const entered = code.trim();
    if (entered !== "" && !isConnectCode(entered)) return;
    const done = await op.run("connect-agent", { name, expiresAt: days === FOREVER ? NO_END_MS : Date.now() + days * DAY });
    if (done !== null && entered !== "") { host.setCode(entered); setCode(""); }
  };
  const disconnect = async (): Promise<void> => {
    if ((await op.run("remove-agent", {})) !== null) host.setCode(null);
  };

  const codeField = (
    <label className="om-agent__field">
      <Text as="span" weight="bold">{t.code}</Text>
      <input type="password" autoComplete="off" spellCheck={false} value={code} aria-invalid={code.trim() !== "" && !isConnectCode(code)} onChange={(e) => { setCode(e.target.value); }} />
      <Text as="span" size="sm" tone="secondary">{t.codeHint}</Text>
    </label>
  );

  return (
    <section className="om-agent" aria-label={t.title}>
      <Text as="h2" size="md" weight="bold">{t.title}</Text>
      <Text as="p">{t.intro}</Text>
      <Text as="p" size="sm" tone="secondary">{t.disclosure}</Text>

      {mine !== undefined ? null : !view.canConnect ? <Text as="p">{t.mainDeviceOnly}</Text> : (
        <form className="om-agent__form" onSubmit={(e) => { e.preventDefault(); if (days === FOREVER) setWarning(true); else void connect(); }}>
          {codeField}
          <label className="om-agent__field" htmlFor={nameId}>
            <Text as="span" weight="bold">{t.name}</Text>
            <input id={nameId} type="text" maxLength={64} value={name} onChange={(e) => { setName(e.target.value); }} />
          </label>
          <label className="om-agent__field" htmlFor={daysId}>
            <Text as="span" weight="bold">{t.duration}</Text>
            <select id={daysId} value={days} onChange={(e) => { setDays(Number(e.target.value)); }}>
              {DURATIONS.map((d) => <option key={d} value={d}>{t.days(d)}</option>)}
              <option value={FOREVER}>{t.noEnd.option}</option>
            </select>
          </label>
          {days !== FOREVER ? null : <DangerNote lines={[t.noEnd.short]} />}
          <div><Button type="submit" variant="primary" disabled={op.locked || name.trim() === "" || !isConnectCode(code)}>{t.connect}</Button></div>
        </form>
      )}

      {!warning ? null : (
        <Sheet title={t.noEnd.title} closeLabel={t.noEnd.no} onClose={() => { setWarning(false); }}>
          <div className="om-agent">
            <DangerNote lines={t.noEnd.warning} />
            <div className="om-agent__actions">
              <Button variant="danger" disabled={op.locked} onClick={() => { setWarning(false); void connect(); }}>{t.noEnd.yes}</Button>
              <Button onClick={() => { setWarning(false); }}>{t.noEnd.no}</Button>
            </div>
          </div>
        </Sheet>
      )}

      {mine === undefined ? null : (
        <>
          <Text as="p" weight="bold">{mine.expiresAt >= NO_END_MS ? t.connectedNoEnd(mine.name) : t.connected(mine.name, day.format(mine.expiresAt))}</Text>
          {mine.expiresAt >= NO_END_MS ? <DangerNote lines={[t.noEnd.short]} /> : null}
          <Text as="p" size="sm" role="status" data-agent-link={host.link ?? "none"}>{needsCode ? (host.link === "wrong_code" ? t.link.wrong_code : t.link.none) : t.link[host.link ?? "connecting"]}</Text>
          {!needsCode ? null : (
            <form className="om-agent__form" onSubmit={(e) => { e.preventDefault(); if (isConnectCode(code)) { host.setCode(code.trim()); setCode(""); } }}>
              {codeField}
              <div><Button type="submit" disabled={!isConnectCode(code)}>{t.useCode}</Button></div>
            </form>
          )}
          <Text as="h3" size="md" weight="bold">{t.chats}</Text>
          {mine.all ? (
            <div>
              <Text as="p" role="status">{t.every.on}</Text>
              <div><Button disabled={op.locked} onClick={() => { void op.run("set-agent-all", { on: false }); }}>{t.every.off}</Button></div>
            </div>
          ) : choosable.length === 0 ? <Text as="p" size="sm" tone="secondary">{t.noChats}</Text> : (
            <ul className="om-agent__list">
              {choosable.map((c) => (
                <li key={c.id} className="om-agent__row">
                  <span><bdi>{c.name}</bdi></span>
                  <select aria-label={t.accessFor(c.name)} disabled={op.locked} value={mine.chats.find((x) => x.conversationId === c.id)?.access ?? ""}
                    onChange={(e) => { const access = e.target.value as AgentAccess | ""; void op.run("set-agent-chat", { conversationId: c.id, ...(access === "" ? {} : { access }) }); }}>
                    <option value="">{t.access.none}</option>
                    <option value="read">{t.access.read}</option>
                    <option value="draft">{t.access.draft}</option>
                    <option value="ask">{t.access.ask}</option>
                    <option value="send">{t.access.send}</option>
                  </select>
                </li>
              ))}
            </ul>
          )}
          {mine.all ? null : <div><Button variant="quiet" disabled={op.locked} onClick={() => { setAsking(true); }}>{t.every.open}</Button></div>}
          {!asking ? null : (
            <Sheet title={t.every.title} closeLabel={t.every.no} onClose={() => { setAsking(false); }}>
              <div className="om-agent">
                {t.every.warning.map((w) => <Text key={w} as="p">{w}</Text>)}
                <div className="om-agent__actions">
                  <Button variant="danger" disabled={op.locked} onClick={() => { setAsking(false); void op.run("set-agent-all", { on: true }); }}>{t.every.yes}</Button>
                  <Button onClick={() => { setAsking(false); }}>{t.every.no}</Button>
                </div>
              </div>
            </Sheet>
          )}
          {!mine.all && !mine.chats.some((c) => c.access === "send") ? null : (
            <div>
              <Text as="p" size="sm">{t.sendHint}</Text>
              <label className="om-contact__calls">
                <input type="checkbox" role="switch" checked={mine.marked} disabled={op.locked} aria-describedby={markId}
                  onChange={(e) => { void op.run("set-agent-mark", { on: e.target.checked }); }} />
                {" "}<Text as="span" weight="bold">{t.mark}</Text>
              </label>
              <Text as="p" size="sm" tone="secondary" id={markId}>{t.markHint}</Text>
            </div>
          )}
          <div><Button variant="danger" disabled={op.locked} onClick={() => { void disconnect(); }}>{t.disconnect}</Button></div>
          <Text as="h3" size="md" weight="bold">{t.activity}</Text>
          {host.record.log.length === 0 ? <Text as="p" size="sm" tone="secondary">{t.noActivity}</Text> : (
            <ul className="om-agent__list" data-agent-log="true">
              {host.record.log.slice(-20).reverse().map((e, i) => (
                <li key={`${String(e.at)}-${String(i)}`} className="om-agent__row">
                  <span>{t.did[e.kind](called(e.conversationId))}</span>
                  <Text as="span" size="sm" tone="secondary">{moment.format(e.at)}</Text>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {view.others.length === 0 ? null : (
        <>
          <Text as="h3" size="md" weight="bold">{t.elsewhere}</Text>
          <ul className="om-agent__list">
            {view.others.map((o) => (
              <li key={o.deviceId} className="om-agent__row">
                <span>
                  <bdi>{o.expiresAt >= NO_END_MS ? t.otherNoEnd(o.name, o.deviceLabel, day.format(o.connectedAt)) : t.other(o.name, o.deviceLabel, day.format(o.connectedAt), day.format(o.expiresAt))}</bdi>
                  {o.all ? <Text as="span" size="sm" tone="secondary" className="om-agent__chat">{t.every.on}</Text> : o.chats.map((c) => <Text key={c.conversationId} as="span" size="sm" tone="secondary" className="om-agent__chat"><bdi>{called(c.conversationId)}</bdi>: {t.access[c.access]}</Text>)}
                </span>
                {o.removing ? <Text as="span" size="sm" role="status">{t.removing}</Text>
                  : <Button disabled={op.locked} onClick={() => { void op.run("remove-agent", { deviceId: o.deviceId }); }}>{t.remove}</Button>}
              </li>
            ))}
          </ul>
        </>
      )}
      {failed ? <p className="om-settings__status" role="alert">{rejected === "unauthorized" ? t.mainDeviceOnly : t.failed}</p> : null}
    </section>
  );
}

/** What is dangerous, in the danger colours with a warning sign. */
function DangerNote({ lines }: { readonly lines: readonly string[] }) {
  return (
    <div className="om-agent__danger">
      <Icon name="warning" />
      <div>{lines.map((l) => <Text key={l} as="p">{l}</Text>)}</div>
    </div>
  );
}

/** The agent asks to send: the person sees the exact words and says yes or no. Closing it is no. */
export function AgentSendApproval({ pending }: { readonly pending: PendingSend }) {
  return (
    <Sheet title={t.approve.title(pending.name)} closeLabel={t.approve.no} onClose={() => { pending.decide(false); }}>
      <div className="om-agent">
        <blockquote className="om-agent__text" dir="auto">{pending.text}</blockquote>
        <div className="om-agent__actions">
          <Button variant="primary" onClick={() => { pending.decide(true); }}>{t.approve.yes}</Button>
          <Button onClick={() => { pending.decide(false); }}>{t.approve.no}</Button>
        </div>
      </div>
    </Sheet>
  );
}
