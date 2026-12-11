// SPDX-License-Identifier: MPL-2.0
// Typing hints on an `om-lan-v1` channel that is already open for another reason (ADR-0204, ADR-0235, adopted by ADR-0288).
// Core holds both switches and every timing rule; this only carries the frame Core returns and keeps one timer so the hint
// hides on time. It never opens, wakes or retries a connection, never queues a hint for later, and never sends through a
// Home: when the channel cannot take the frame right now, the frame is dropped.
import type { ProfileExecutionContext } from "@om/platform-api";
import type { ScopeEngines, TypingOp, TypingStep } from "./scope-engines";
import { fromHex } from "./types";

/** What the controller needs of the open channel (`LanDataChannel` of `@om/web-platform/lan` fits). */
export interface TypingChannel {
  send(bytes: Uint8Array): void;
  canSend(): boolean;
}

export interface LanTypingOptions {
  readonly engines: Pick<ScopeEngines, "typing">;
  /** Captured at dispatch; the controller never reads a global active profile. */
  readonly ctx: ProfileExecutionContext;
  /** The 1:1 conversation this channel was opened for under its pair seed (never a Room, never an invite). */
  readonly conversationId: string;
  readonly channel: TypingChannel;
  /** Whether the other person's hint should show now. Called only when that changes. */
  readonly onVisible: (visible: boolean) => void;
  readonly setTimer?: (cb: () => void, ms: number) => unknown;
  readonly clearTimer?: (t: unknown) => void;
}

export interface LanTyping {
  /** The person typed in this conversation's composer. */
  input(): void;
  /** The person sent, cleared or left the text. */
  done(): void;
  /** Route a decoded typing frame here (`LanDirectChannelOptions.onTyping`). */
  received(start: boolean): void;
  /** Re-read after a switch changed. */
  refresh(): void;
  /** The channel closed: nothing is kept or sent later. */
  closed(): void;
}

export function lanTyping(o: LanTypingOptions): LanTyping {
  const setTimer = o.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = o.clearTimer ?? ((t) => { clearTimeout(t as ReturnType<typeof setTimeout>); });
  let timer: unknown;
  let shown = false;
  let open = true;

  function show(step: TypingStep): void {
    if (timer !== undefined) { clearTimer(timer); timer = undefined; }
    if (step.visible !== shown) { shown = step.visible; o.onVisible(shown); }
    if (step.visible && step.hideInMs > 0) timer = setTimer(() => { timer = undefined; run({ kind: "view" }); }, step.hideInMs);
  }

  function run(op: TypingOp): void {
    if (!open) return;
    const r = o.engines.typing.step(o.ctx, o.conversationId, op);
    if ("refused" in r) return;
    if (r.frame !== null && o.channel.canSend()) {
      try { o.channel.send(fromHex(r.frame)); } catch { /* a hint is never retried */ }
    }
    show(r);
  }

  return {
    input: () => { run({ kind: "input" }); },
    done: () => { run({ kind: "done" }); },
    received: (start) => { run({ kind: "received", start }); },
    refresh: () => { run({ kind: "view" }); },
    closed: () => {
      if (!open) return;
      open = false;
      if (timer !== undefined) clearTimer(timer);
      o.engines.typing.step(o.ctx, o.conversationId, { kind: "closed" });
      if (shown) { shown = false; o.onVisible(false); }
    },
  };
}
