import type { PresenceService } from "./Presence";
import type { CoreClient, MessageId, CoreIntent, ConfirmationToken, OperationId, OutcomeClass, ProfileExecutionContext } from "@om/platform-api";
import type { NearbyService } from "./nearby";
import type { TypingService } from "./typing";
import type { ActionRegistry, ActionResult } from "../actions/registry";

/** What the conversation slice needs from the host: Core, the Action Registry, and the captured profile context. */
export interface ConversationServices {
  readonly client: CoreClient;
  readonly registry: ActionRegistry;
  readonly ctx: ProfileExecutionContext;
  /**
   * True only when this host can carry a file straight to the other person's device (a channel and a driver exist).
   * Unset today: the web app has none, so the UI never offers or promises it.
   */
  readonly directChannel?: boolean;
  /** "Show photos without a tap" (ADR-0473). Off unless the person turned it on: fetching tells the sender's side that they looked. */
  readonly autoShowPhotos?: boolean;
  /**
   * Starts another send of a file whose direct offer lapsed unconfirmed (ADR-0194). Unset today: nothing in the web app can
   * pick the same file again for an old message, so the "Send again" button is shown only when a host supplies this.
   */
  /**
   * The per-contact "find each other on the same Wi-Fi" choice. The row only shows when a host supplies it behind its own flag (the
   * web app's LOCAL_DELIVERY_ON, ADR-0343), so nothing is offered that the host cannot carry; each contact is off until turned on.
   */
  readonly nearby?: NearbyService;
  /**
   * Typing hints on an already open direct channel (ADR-0288), supplied with the same-Wi-Fi host (ADR-0343). Both switches are off by
   * default, and nothing about typing shows unless a host that can carry hints supplies it behind its own flag.
   */
  readonly typing?: TypingService;
  /** Online and last seen from a contact's Beacon (ADR-0403), where the host can ask one. */
  readonly presence?: PresenceService;
  /** Where the device has a maps app, the address that hands a shared point to it (ADR-0405). Unset: no "Open in maps". */
  readonly mapHref?: (latE7: number, lonE7: number) => string | undefined;
  readonly sendAgain?: (messageId: MessageId, index: number) => void;
  /** The person's storage pool (ADR-0419): `on` when they turned it on; `keep` answers false for a file that may not be kept. */
  readonly keepFile?: { readonly on: () => boolean; readonly keep: (messageId: MessageId, count: number) => Promise<boolean> };
  /**
   * The distribution's private abuse-report form (an https address). With it, "Report" shows beside Block on a message request
   * and in a contact's details. OM fills in nothing: end-to-end encryption means the reporter chooses what to share (ADR-0017).
   */
  readonly reportForm?: string;
}

export type ResolvedIntent = { readonly status: "intent"; readonly intent: CoreIntent } | { readonly status: "blocked"; readonly result: ActionResult };

/** Every intent comes from the Action Registry (which allocates the OperationId); components never build intents. */
export function resolveIntent(s: ConversationServices, actionId: string, params: Readonly<Record<string, unknown>>, confirmation?: ConfirmationToken): ResolvedIntent {
  const result = s.registry.resolve(confirmation
    ? { actionId, params, ctx: s.ctx, origin: "direct", confirmation }
    : { actionId, params, ctx: s.ctx, origin: "direct" });
  return result.status === "intent" ? { status: "intent", intent: result.intent } : { status: "blocked", result };
}

/** How long a flow waits for the provider before it settles on an honest "still pending" state. */
export const SETTLE_TIMEOUT_MS = 15_000;

export interface SettleOptions {
  /** Wait bound; on expiry the promise resolves with the latest pending outcome (default {@link SETTLE_TIMEOUT_MS}). */
  readonly timeoutMs?: number;
  /** Ends the wait early, for example when the step that started it unmounts. */
  readonly signal?: AbortSignal;
}

/**
 * Resolves with the first outcome that is not waiting on the network (anything but PendingNetwork or
 * PendingReconciliation). For flows whose result is only usable once the provider has acted, such as publishing an
 * invite or sending a request: the real Core reports `PendingNetwork` first and settles later.
 *
 * The wait is bounded. Without a provider the operation stays pending, so on timeout or abort this resolves with the
 * latest pending outcome (`PendingNetwork` when none was seen) and stops observing: callers show "queued, will send
 * when connected" and the user can leave. It never reports success it did not observe, and a terminal outcome that
 * arrives after the wait ended is ignored (it is still durable in Core).
 */
export function settledOutcome(s: ConversationServices, operationId: OperationId, opts: SettleOptions = {}): Promise<OutcomeClass> {
  return new Promise((resolve, reject) => {
    const st: { done: boolean; last: OutcomeClass; unsub: (() => void) | null; timer: ReturnType<typeof setTimeout> | null } = {
      done: false, last: { kind: "PendingNetwork" }, unsub: null, timer: null,
    };
    const finish = (o: OutcomeClass): void => {
      if (st.done) return;
      st.done = true;
      if (st.timer !== null) clearTimeout(st.timer);
      opts.signal?.removeEventListener("abort", onAbort);
      st.unsub?.();
      resolve(o);
    };
    const onAbort = (): void => { finish(st.last); };
    try {
      st.unsub = s.client.observe(s.ctx, operationId, (o) => {
        if (st.done) return;
        if (o.kind === "PendingNetwork" || o.kind === "PendingReconciliation") { st.last = o; return; }
        finish(o);
      });
      if (st.done) st.unsub();
      else if (opts.signal?.aborted) finish(st.last);
      else {
        opts.signal?.addEventListener("abort", onAbort, { once: true });
        st.timer = setTimeout(() => { finish(st.last); }, opts.timeoutMs ?? SETTLE_TIMEOUT_MS);
      }
    } catch (e) {
      reject(e instanceof Error ? e : new Error("observe failed"));
    }
  });
}

/** Resolves with the first outcome Core reports for the operation, then stops observing. Observing never creates an operation. */
export function firstOutcome(s: ConversationServices, operationId: OperationId): Promise<OutcomeClass> {
  return new Promise((resolve, reject) => {
    const st: { done: boolean; unsub: (() => void) | null } = { done: false, unsub: null };
    try {
      st.unsub = s.client.observe(s.ctx, operationId, (o) => {
        if (st.done) return;
        st.done = true;
        resolve(o);
        st.unsub?.();
      });
      if (st.done) st.unsub();
    } catch (e) {
      reject(e instanceof Error ? e : new Error("observe failed"));
    }
  });
}
