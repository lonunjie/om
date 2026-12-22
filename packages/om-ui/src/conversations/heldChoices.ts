// A choice on a message request, held for a moment so it can be undone (ADR-0360). Accept sends a reply that cannot be called back and
// blocking a request cannot be lifted, so the only honest undo is to send nothing yet. Held outside the card: moving around OM keeps
// the choice and its clock. Closing OM inside the wait sends nothing, and the request is still there next time.
import type { OutcomeClass } from "@om/platform-api";

export type Choice = "accept" | "block" | "report";
export type Settled = { readonly kind: "outcome"; readonly outcome: OutcomeClass } | { readonly kind: "failed" };

export interface Held {
  readonly choice: Choice;
  /** False while it can still be undone. */
  readonly sent: () => boolean;
  readonly started: Promise<void>;
  /** Never resolves for a choice that was undone. */
  readonly settled: Promise<Settled>;
  /** Takes the choice back. False when it has already been sent. */
  readonly undo: () => boolean;
}

const all = new WeakMap<object, Map<string, Held>>();

export const heldFor = (client: object, requestId: string): Held | undefined => all.get(client)?.get(requestId);

export function hold(client: object, requestId: string, choice: Choice, ms: number, send: () => Promise<Settled>): Held {
  const mine = all.get(client) ?? new Map<string, Held>();
  all.set(client, mine);
  const earlier = mine.get(requestId);
  if (earlier !== undefined) return earlier;
  let sent = false;
  let started!: () => void;
  let settle!: (s: Settled) => void;
  const startedP = new Promise<void>((r) => { started = r; });
  const settled = new Promise<Settled>((r) => { settle = r; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const go = (): void => {
    sent = true;
    started();
    void send().catch((): Settled => ({ kind: "failed" })).then((s) => { mine.delete(requestId); settle(s); });
  };
  const held: Held = {
    choice, sent: () => sent, started: startedP, settled,
    undo: () => {
      if (sent) return false;
      clearTimeout(timer);
      mine.delete(requestId);
      return true;
    },
  };
  mine.set(requestId, held);
  if (ms > 0) timer = setTimeout(go, ms);
  else go();
  return held;
}
