// Runs the connection to the person's agent program while OM is open (ADR-0421, ADR-0427): the link, the requests it
// answers, the sends waiting for a yes, and the activity log. Nothing runs without a connect code and a connection
// Core still holds.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentsView, ConversationId, GroupId, OutcomeClass } from "@om/platform-api";
import { groupApiOf, useLiveQuery, type ConversationServices } from "@om/ui";
import { startAgentLink, type LinkState } from "./link";
import { EMPTY_AGENT_RECORD, MAX_AGENT_LOG, type AgentRecord } from "./record";
import { answerAgent, type AgentPorts } from "./tools";

export interface AgentStore {
  readonly load: () => Promise<AgentRecord>;
  readonly save: (record: AgentRecord) => void;
}
export interface AgentDrafts {
  readonly of: (id: ConversationId) => string;
  readonly set: (id: ConversationId, text: string) => void;
}
export interface PendingSend { readonly id: number; readonly name: string; readonly text: string; readonly decide: (yes: boolean) => void }

export interface AgentHost {
  /** Null until Core has answered. */
  readonly view: AgentsView | null;
  readonly record: AgentRecord;
  /** Null when no link is wanted: no code, or nothing connected. */
  readonly link: LinkState | null;
  readonly setCode: (code: string | null) => void;
  /** The oldest send waiting for the person, if any. */
  readonly pending: PendingSend | null;
}

export function useAgentHost(services: ConversationServices, store: AgentStore | undefined, drafts: AgentDrafts): AgentHost {
  const live = useLiveQuery(services, { kind: "GetAgents", ctx: services.ctx }, "agents");
  const view = live.status === "ready" ? live.value.value : null;
  const [record, setRecord] = useState<AgentRecord>(EMPTY_AGENT_RECORD);
  const recordNow = useRef(record);
  const storeNow = useRef(store);
  storeNow.current = store;
  const keep = useCallback((next: AgentRecord): void => {
    recordNow.current = next;
    setRecord(next);
    storeNow.current?.save(next);
  }, []);
  const hasStore = store !== undefined;
  useEffect(() => {
    let on = true;
    void storeNow.current?.load().then((saved) => { if (on) { recordNow.current = saved; setRecord(saved); } }, () => undefined);
    return () => { on = false; };
  }, [hasStore, services.ctx]);

  const [queue, setQueue] = useState<readonly PendingSend[]>([]);
  const [link, setLink] = useState<LinkState | null>(null);
  const latest = useRef({ services, drafts });
  latest.current = { services, drafts };
  const code = record.code;
  const wanted = code !== null && view?.mine !== undefined;

  useEffect(() => {
    if (!wanted) { setLink(null); return undefined; }
    let next = 0;
    const waiting = new Set<(yes: boolean) => void>();
    let stopped = false;
    const ports: AgentPorts = {
      agents: () => latest.current.services.client.query({ kind: "GetAgents", ctx: latest.current.services.ctx }),
      conversations: () => latest.current.services.client.query({ kind: "GetConversationList", ctx: latest.current.services.ctx }),
      conversation: (conversationId) => latest.current.services.client.query({ kind: "GetConversationView", ctx: latest.current.services.ctx, conversationId }),
      rooms: () => Promise.resolve((groupApiOf(latest.current.services)?.list(latest.current.services.ctx) ?? []).map((g) => ({ id: g.conversationId as string as ConversationId, name: g.name }))),
      roomTimeline: (id) => {
        const { services: now } = latest.current;
        const api = groupApiOf(now);
        const room = id as string as GroupId;
        const detail = api?.get(now.ctx, room);
        const names = new Map([...(detail?.former ?? []), ...(detail?.people ?? [])].map((p) => [p.account, p.you ? "you" : (p.display ?? "someone")]));
        return Promise.resolve({ messages: api?.messages(now.ctx, room) ?? [], nameOf: (account) => names.get(account) ?? "someone" });
      },
      draftOf: (id) => latest.current.drafts.of(id),
      setDraft: (id, text) => { latest.current.drafts.set(id, text); },
      approve: (_id, name, text) => new Promise<boolean>((resolve) => {
        if (stopped) { resolve(false); return; }
        const id = ++next;
        const decide = (yes: boolean): void => {
          if (!waiting.delete(decide)) return; // already answered
          setQueue((q) => q.filter((p) => p.id !== id));
          resolve(yes);
        };
        waiting.add(decide);
        setQueue((q) => [...q, { id, name, text, decide }]);
      }),
      send: async (conversationId, text) => (await dispatchSend(latest.current.services, "send-message", conversationId, text)).kind !== "Rejected",
      sendAlone: async (conversationId, text) => {
        const outcome = await dispatchSend(latest.current.services, "send-agent-message", conversationId, text);
        return outcome.kind !== "Rejected" ? "sent" : outcome.reason === "rate_limited" ? "too_many" : "refused";
      },
      log: (entry) => { keep({ ...recordNow.current, log: [...recordNow.current.log, entry].slice(-MAX_AGENT_LOG) }); },
      now: () => Date.now(),
    };
    const stop = startAgentLink({ code, handle: (request) => answerAgent(ports, request), onState: setLink });
    return () => {
      stopped = true;
      stop();
      for (const decide of [...waiting]) decide(false);
    };
  }, [wanted, code, keep]);

  const setCode = useCallback((next: string | null): void => { keep({ ...recordNow.current, code: next }); }, [keep]);
  return { view, record, link, setCode, pending: queue[0] ?? null };
}

/** Sends the text, as the person the way the message box would or as the agent, and waits for what Core says. */
async function dispatchSend(services: ConversationServices, actionId: "send-message" | "send-agent-message", conversationId: ConversationId, text: string): Promise<OutcomeClass> {
  const built = services.registry.resolve({ actionId, params: { conversationId, text }, ctx: services.ctx, origin: "direct" });
  if (built.status !== "intent") return { kind: "Rejected", reason: "invalid" };
  const handle = await services.client.dispatch(built.intent);
  let unsubscribe: (() => void) | undefined;
  const outcome = await new Promise<OutcomeClass>((resolve) => {
    unsubscribe = services.client.observe(services.ctx, handle.operationId, resolve);
  });
  unsubscribe?.();
  return outcome;
}
