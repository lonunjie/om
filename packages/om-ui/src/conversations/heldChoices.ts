// A choice on a message request, held for a moment so it can be undone (ADR-0360, ADR-0361). Accept sends a reply that cannot be called
// back and blocking a request cannot be lifted, so the only honest undo is to send nothing yet. Held outside the card: moving around OM
// keeps the choice and its clock. Leaving OM ends the wait and sends at once, and a choice that still could not be sent is kept in the
// host's store and finished at the next open, so it is never silently lost.
import type { IntroductionRequest, OutcomeClass } from "@om/platform-api";
import { confirmWithCore } from "../actions/confirm";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";

export type Choice = "accept" | "block" | "report";
export type Settled = { readonly kind: "outcome"; readonly outcome: OutcomeClass } | { readonly kind: "failed" };

/** Where the host keeps choices not yet sent, per profile. Only request ids, the choice and when it is due. */
export interface HoldStore { readonly read: () => string | null; readonly write: (value: string) => void }

export interface Held {
  readonly choice: Choice;
  /** The whole wait and when it ends, for showing how much of it is left. */
  readonly ms: number;
  readonly dueAt: number;
  /** False while it can still be undone. */
  readonly sent: () => boolean;
  readonly started: Promise<void>;
  /** Never resolves for a choice that was undone. */
  readonly settled: Promise<Settled>;
  /** Takes the choice back. False when it has already been sent. */
  readonly undo: () => boolean;
}

interface Saved { readonly id: string; readonly choice: Choice; readonly dueAt: number }

const all = new WeakMap<object, Map<string, Held>>();
/** The choices still waiting, so that leaving OM can send them all. */
const waiting = new Set<() => void>();
let listening = false;

const saved = (store: HoldStore | undefined): Saved[] => {
  try {
    const v: unknown = JSON.parse(store?.read() ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is Saved => typeof x === "object" && x !== null && typeof (x as Saved).id === "string" && ["accept", "block", "report"].includes((x as Saved).choice) && typeof (x as Saved).dueAt === "number") : [];
  } catch { return []; }
};
const forget = (store: HoldStore | undefined, id: string): void => { store?.write(JSON.stringify(saved(store).filter((s) => s.id !== id))); };

export const flushHeld = (): void => { for (const go of [...waiting]) go(); };

function listen(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushHeld(); });
  window.addEventListener("pagehide", flushHeld);
}

/** Sends the choice to Core. The block confirmation is issued here, at the moment it is sent, not when the button was pressed. */
async function send(services: ConversationServices, request: IntroductionRequest, choice: Choice): Promise<Settled> {
  let r;
  if (choice === "accept") {
    r = resolveIntent(services, "accept-introduction", { requestId: request.id });
  } else {
    const params = { personId: request.from, scope: "local" } as const;
    const issued = await confirmWithCore(services, "block-person", params);
    if (issued.status !== "issued") return { kind: "failed" };
    r = resolveIntent(services, "block-person", params, issued.token);
  }
  if (r.status !== "intent") return { kind: "failed" };
  const handle = await services.client.dispatch(r.intent);
  return { kind: "outcome", outcome: await firstOutcome(services, handle.operationId) };
}

export const heldFor = (client: object, requestId: string): Held | undefined => all.get(client)?.get(requestId);

export function hold(services: ConversationServices, request: IntroductionRequest, choice: Choice, ms: number, store?: HoldStore, dueAt = Date.now() + ms): Held {
  const mine = all.get(services.client) ?? new Map<string, Held>();
  all.set(services.client, mine);
  const earlier = mine.get(request.id);
  if (earlier !== undefined) return earlier;
  let sent = false;
  let started!: () => void;
  let settle!: (s: Settled) => void;
  const startedP = new Promise<void>((r) => { started = r; });
  const settled = new Promise<Settled>((r) => { settle = r; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const go = (): void => {
    if (sent) return;
    sent = true;
    clearTimeout(timer);
    waiting.delete(go);
    started();
    void send(services, request, choice).then((s) => { forget(store, request.id); return s; }, (): Settled => ({ kind: "failed" }))
      .then((s) => { mine.delete(request.id); settle(s); });
  };
  const held: Held = {
    choice, ms, dueAt, sent: () => sent, started: startedP, settled,
    undo: () => {
      if (sent) return false;
      clearTimeout(timer);
      waiting.delete(go);
      forget(store, request.id);
      mine.delete(request.id);
      return true;
    },
  };
  mine.set(request.id, held);
  const left = dueAt - Date.now();
  if (left > 0) {
    listen();
    waiting.add(go);
    store?.write(JSON.stringify([...saved(store).filter((s) => s.id !== request.id), { id: request.id, choice, dueAt } satisfies Saved]));
    timer = setTimeout(go, left);
  } else go();
  return held;
}

/** At the next open: what was chosen and not sent is taken up again, with whatever is left of its wait. */
export function resumeHeld(services: ConversationServices, requests: readonly IntroductionRequest[], ms: number, store: HoldStore): void {
  for (const s of saved(store)) {
    const request = requests.find((r) => r.id === s.id);
    if (request !== undefined && heldFor(services.client, s.id) === undefined) hold(services, request, s.choice, ms, store, s.dueAt);
  }
}
