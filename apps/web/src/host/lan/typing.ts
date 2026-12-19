// SPDX-License-Identifier: MPL-2.0
// Typing hints for the same-Wi-Fi host (ADR-0288, ADR-0343). Core holds the switches and the timing; this binds them to the conversations
// whose direct channel is already open. A conversation with no attached channel gets nothing: typing never opens, wakes or
// retries a connection, and never goes through a Home.
import { captureProfileContext, type ProfileExecutionContext } from "@om/platform-api";
import { lanTyping, type LanTyping, type TypingChannel } from "../../../../../packages/om-core-wasm/src/lan-typing";
import type { ScopeEngines } from "../../../../../packages/om-core-wasm/src/scope-engines";
import type { Commit } from "../../../../../packages/om-core-wasm/src/types";
import type { TypingService } from "../../../../../packages/om-ui/src/conversations/typing";

/** What `bindLanTyping` needs of the open same-Wi-Fi channel (`LocalLink.rest` fits). */
export interface LanTypingBytes extends TypingChannel {
  onClose(cb: () => void): void;
}

/** Typing hints on an open same-Wi-Fi channel (ADR-0339 amendment). Hints go out on the channel's other frames and come back
 *  through the handler returned here, which the channel's decoder calls for each typing frame. Both directions read the
 *  contact's same-Wi-Fi choice afresh: while it is off nothing is sent and nothing received is shown, even on a channel that
 *  is still open. Core still holds both typing switches and every timing rule; the channel closing ends the controller. */
export function bindLanTyping(typing: Pick<HostTypingService, "attach">, conversationId: string, rest: LanTypingBytes, enabled: () => boolean): (start: boolean) => void {
  const on = (): boolean => { try { return enabled(); } catch { return false; } };
  const side = typing.attach(conversationId, { canSend: () => on() && rest.canSend(), send: (b) => { rest.send(b); } });
  rest.onClose(() => { side.closed(); });
  return (start) => { if (on()) side.received(start); };
}

export interface TypingServiceOptions {
  readonly ctx: ProfileExecutionContext;
  readonly engines: Pick<ScopeEngines, "typing">;
  /** Makes a Core commit durable and lets Core release it (the runtime's commit path). Rejects if it was not kept. */
  readonly persist: (commit: Commit) => Promise<void>;
}

export interface HostTypingService extends TypingService {
  /** A direct channel for this 1:1 conversation is open (opened for another reason). Route its typing frames to `received`. */
  attach(conversationId: string, channel: TypingChannel): { received(start: boolean): void; closed(): void };
}

export function createTypingService({ ctx: inputCtx, engines, persist }: TypingServiceOptions): HostTypingService {
  const ctx = captureProfileContext(inputCtx.profileId, inputCtx.generation);
  const open = new Map<string, LanTyping>();
  const watchers = new Map<string, Set<(v: boolean) => void>>();
  const shown = new Map<string, boolean>();
  const tell = (id: string, v: boolean): void => {
    shown.set(id, v);
    for (const w of [...(watchers.get(id) ?? [])]) w(v);
  };
  const refreshAll = (): void => { for (const t of open.values()) t.refresh(); };

  return {
    prefs: () => Promise.resolve().then(() => engines.typing.prefs(ctx)),
    async set(prefs, ticket) {
      const r = engines.typing.setPrefs(ctx, prefs, ticket);
      if ("refused" in r) {
        if (r.refused === "acknowledgement_needed" && typeof r.ticket === "number") return { acknowledgementNeeded: true, ticket: r.ticket };
        throw new Error(`typing switches refused: ${r.refused}`);
      }
      if (r.commit !== null) await persist(r.commit);
      refreshAll();
      return { prefs: r.prefs };
    },
    input: (id) => { open.get(id)?.input(); },
    done: (id) => { open.get(id)?.done(); },
    watch(id, cb) {
      let set = watchers.get(id);
      if (set === undefined) { set = new Set(); watchers.set(id, set); }
      set.add(cb);
      cb(shown.get(id) === true);
      return () => { set.delete(cb); };
    },
    attach(id, channel) {
      open.get(id)?.closed();
      const t = lanTyping({ engines, ctx, conversationId: id, channel, onVisible: (v) => { tell(id, v); } });
      open.set(id, t);
      return {
        received: (start) => { t.received(start); },
        closed: () => { t.closed(); if (open.get(id) === t) open.delete(id); },
      };
    },
  };
}
