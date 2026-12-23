// Message requests, by how the person reached you (ADR-0360). Someone who used an invite link you made is expected, so their request
// sits at the top of the chat list. Anyone can use a public address, so those wait together behind one row and open their own page.
// The page also keeps what was ignored, so a wrong tap can be taken back.
import { useEffect, useMemo, useRef, useState } from "react";
import type { IntroductionLoad, IntroductionRequest } from "@om/platform-api";
import { Button, Icon, IconButton, MessageRequest, QuietUndo, StrangerPressure, Text, introductionCollisions, resolveIntent, resumeHeld, focusLost, type ConversationServices, type HoldStore } from "@om/ui";
import { conversationCopy, groupsCopy, requestsCopy as c } from "../copy/en";

/** How long Accept can be undone before anything is sent (ADR-0360). Block acts at once and can be undone later (ADR-0362). */
export const REQUEST_HOLD_MS = 10_000;

const KEY = "om.requests-ignored-v1.";
const KEEP = 200;
const readIgnored = (profile: string): ReadonlySet<string> => {
  try {
    const v: unknown = JSON.parse(globalThis.localStorage.getItem(KEY + profile) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch { return new Set(); }
};

const HELD_KEY = "om.requests-held-v1.";
/** Accept chosen and not yet sent, so that closing OM does not lose it. */
const holdStore = (profile: string): HoldStore => ({
  read: () => { try { return globalThis.localStorage.getItem(HELD_KEY + profile); } catch { return null; } },
  write: (value) => { try { globalThis.localStorage.setItem(HELD_KEY + profile, value); } catch { /* it still sends while OM is open */ } },
});

export interface Requests {
  readonly holds: HoldStore;
  /** Waiting and not ignored: from an invite link, then from the public address. */
  readonly invited: readonly IntroductionRequest[];
  readonly others: readonly IntroductionRequest[];
  readonly ignored: readonly IntroductionRequest[];
  /** Requests from strangers are being dropped (ADR-0181 section 5). */
  readonly throttled: boolean;
  readonly ignore: (id: string) => void;
  readonly restore: (id: string) => void;
  readonly blocked: readonly IntroductionRequest[];
  /** Blocked since OM was opened: shown where the card was, with Undo, and the report link if it was a report. */
  readonly justBlocked: ReadonlyMap<string, boolean>;
  readonly noteBlock: (id: string, reported: boolean) => void;
  readonly unblock: (request: IntroductionRequest) => void;
}

export function useRequests(services: ConversationServices): Requests {
  const profile = services.ctx.profileId;
  const [items, setItems] = useState<readonly IntroductionRequest[]>([]);
  const [load, setLoad] = useState<IntroductionLoad | null>(null);
  const [marks, setMarks] = useState<{ readonly profile: string; readonly ids: ReadonlySet<string> }>(() => ({ profile, ids: readIgnored(profile) }));
  const ids = marks.profile === profile ? marks.ids : readIgnored(profile);
  useEffect(() => {
    let live = true;
    // Live: a request can arrive while this is on screen (the host polls the provider in the background).
    const off: (() => void)[] = [];
    try {
      off.push(services.client.subscribe({ kind: "GetIntroductions", ctx: services.ctx }, (r) => { if (live) setItems(r); }));
      off.push(services.client.subscribe({ kind: "GetIntroductionLoad", ctx: services.ctx }, (r) => { if (live) setLoad(r); }));
    } catch { /* stale context */ }
    services.client.query({ kind: "GetIntroductions", ctx: services.ctx }).then((r) => { if (live) setItems(r); }, () => { if (live) setItems([]); });
    services.client.query({ kind: "GetIntroductionLoad", ctx: services.ctx }).then((r) => { if (live) setLoad(r); }, () => undefined);
    return () => { live = false; for (const stop of off) stop(); };
  }, [services.client, services.ctx]);
  const set = (next: ReadonlySet<string>): void => {
    setMarks({ profile, ids: next });
    try { globalThis.localStorage.setItem(KEY + profile, JSON.stringify([...next].slice(-KEEP))); } catch { /* ignored until OM closes, at least */ }
  };
  const holds = useMemo(() => holdStore(profile), [profile]);
  const [justBlocked, setJustBlocked] = useState<ReadonlyMap<string, boolean>>(new Map());
  // What was chosen before OM closed goes out now, wherever the person happens to be.
  useEffect(() => { resumeHeld(services, items.filter((r) => r.blocked !== true), REQUEST_HOLD_MS, holds); }, [services, items, holds]);
  const shown = items.filter((r) => r.blocked !== true && !ids.has(r.id));
  const unblock = (request: IntroductionRequest): void => {
    const r = resolveIntent(services, "unblock-person", { personId: request.from });
    if (r.status === "intent") void services.client.dispatch(r.intent);
  };
  return {
    holds,
    invited: shown.filter((r) => r.viaAddress !== true),
    others: shown.filter((r) => r.viaAddress === true),
    ignored: items.filter((r) => r.blocked !== true && ids.has(r.id)),
    blocked: items.filter((r) => r.blocked === true),
    justBlocked,
    noteBlock: (id, reported) => { setJustBlocked((m) => new Map(m).set(id, reported)); },
    unblock,
    throttled: load?.throttled === true,
    ignore: (id) => { set(new Set(ids).add(id)); },
    restore: (id) => { const next = new Set(ids); next.delete(id); set(next); },
  };
}

interface Named { readonly id: string; readonly name: string }

/** Ignore removes the card that had focus: land on where it went (the row that opens it, or the list of ignored ones). */
function useLandAfterIgnore(count: number, selector: string): void {
  const seen = useRef(count);
  useEffect(() => {
    if (count > seen.current && focusLost()) document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    seen.current = count;
  }, [count, selector]);
}

/** Where a card was blocked a moment ago: what happened, and the way back. */
function BlockedRows({ services, state, list }: { readonly services: ConversationServices; readonly state: Requests; readonly list: readonly IntroductionRequest[] }) {
  const report = services.reportForm;
  const copy = conversationCopy.request;
  const rows = list.filter((r) => state.justBlocked.has(r.id));
  // The card with Block is gone: land on the way back.
  const newest = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = document.activeElement;
    if (at === null || at === document.body) newest.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [rows.length]);
  return rows.map((r, i) => (
    <div key={r.id} ref={i === rows.length - 1 ? newest : undefined} className="om-card om-request__held">
      <div>
        <p className="om-request__holding" role="status">{c.blockedName(r.displayName)}</p>
        {/* A plain link the person opens: no chat content, no prefilled fields (ADR-0017). */}
        {state.justBlocked.get(r.id) === true && report !== undefined ? <a href={report} target="_blank" rel="noopener noreferrer">{copy.reportLink}</a> : null}
      </div>
      <QuietUndo label={copy.undo} onUndo={() => { state.unblock(r); }} />
    </div>
  ));
}

function Cards({ services, requests, among, contacts, ignore, holds, onBlocking }: {
  readonly onBlocking: (id: string, reported: boolean) => void;
  readonly holds: HoldStore;
  readonly services: ConversationServices;
  readonly requests: readonly IntroductionRequest[];
  /** Every waiting request, so two with one name are told apart wherever each is shown. */
  readonly among: readonly IntroductionRequest[];
  readonly contacts: readonly Named[];
  readonly ignore: (id: string) => void;
}) {
  const collisionOf = introductionCollisions(contacts, among);
  return requests.map((r) => (
    <div key={r.id} className="om-card">
      <MessageRequest services={services} request={r} copy={conversationCopy} sameName={collisionOf(r.id)} sameNameCopy={groupsCopy.sameName} onIgnore={ignore} onBlocking={onBlocking} holdMs={REQUEST_HOLD_MS} holdStore={holds} />
    </div>
  ));
}

/** At the top of the chat list: requests from your invite links, and the row that opens the rest. */
export function RequestsOnTop({ services, requests, contacts, heading, onOpen }: {
  readonly services: ConversationServices; readonly requests: Requests; readonly contacts: readonly Named[]; readonly heading: string; readonly onOpen: () => void;
}) {
  const { invited, others, ignored, blocked, throttled, ignore } = requests;
  const undoable = blocked.filter((r) => r.viaAddress !== true);
  const row = others.length > 0 || ignored.length > 0 || blocked.length > 0 || throttled;
  useLandAfterIgnore(ignored.length, ".om-requests-row");
  if (invited.length === 0 && !row) return null;
  return (
    <section className="om-page om-stack" aria-label={heading}>
      <Cards services={services} requests={invited} among={[...invited, ...others]} contacts={contacts} ignore={ignore} holds={requests.holds} onBlocking={requests.noteBlock} />
      <BlockedRows services={services} state={requests} list={undoable} />
      {row ? (
        <button type="button" className="om-requests-row" onClick={onOpen}>
          <span className="om-requests-row__text">
            <span className="om-requests-row__title">{c.row(others.length)}</span>
            {throttled ? <span className="om-requests-row__hint">{c.dropping}</span> : null}
          </span>
          <Icon name="chevron" size={20} />
        </button>
      ) : null}
    </section>
  );
}

export function RequestsPage({ services, requests, contacts, backLabel, onBack }: {
  readonly services: ConversationServices; readonly requests: Requests; readonly contacts: readonly Named[]; readonly backLabel: string; readonly onBack: () => void;
}) {
  const { invited, others, ignored, blocked, ignore, restore, unblock } = requests;
  useLandAfterIgnore(ignored.length, ".om-requests-ignored > summary");
  return (
    <>
      <header className="om-page-head om-requests-head">
        <IconButton label={backLabel} icon={<Icon name="back" />} onClick={onBack} />
        <Text as="h1" size="xl" weight="bold">{c.title}</Text>
      </header>
      <div className="om-page om-stack">
        <StrangerPressure services={services} copy={conversationCopy.pressure} />
        <Cards services={services} requests={others} among={[...invited, ...others]} contacts={contacts} ignore={ignore} holds={requests.holds} onBlocking={requests.noteBlock} />
        <BlockedRows services={services} state={requests} list={blocked.filter((r) => r.viaAddress === true)} />
        {others.length === 0 ? <Text as="p" tone="secondary">{c.none}</Text> : null}
        {ignored.length === 0 ? null : (
          <details className="om-requests-ignored">
            <summary>{c.ignored(ignored.length)}</summary>
            <ul>
              {ignored.map((r) => (
                <li key={r.id}>
                  <span><bdi>{r.displayName}</bdi></span>
                  <Button variant="quiet" onClick={() => { restore(r.id); }}>{c.showAgain}</Button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {blocked.length === 0 ? null : (
          <details className="om-requests-ignored">
            <summary>{c.blocked(blocked.length)}</summary>
            <ul>
              {blocked.map((r) => (
                <li key={r.id}>
                  <span><bdi>{r.displayName}</bdi></span>
                  <Button variant="quiet" onClick={() => { unblock(r); }}>{c.unblock}</Button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </>
  );
}
