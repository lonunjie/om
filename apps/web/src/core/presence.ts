import type { CoreClient, PresenceView, ProfileExecutionContext } from "@om/platform-api";
import type { PresenceLine, PresenceService } from "@om/ui";

/** The provider side of presence (ADR-0403): what this device shares, and asking a contact's Beacon. */
export interface PresenceHost {
  setPresence(mailboxes: readonly string[]): void;
  presence(relayUri: string, capability: string): Promise<{ readonly state: "online" } | { readonly state: "seen"; readonly at: number } | undefined>;
}

/** How often an open chat is asked again. */
export const PRESENCE_ASK_MS = 60_000;

export interface PresenceFeed extends PresenceService {
  /** Starts following Core's switch and routes. Returns how to stop. */
  start(): () => void;
}

/**
 * Follows Core's answer (who may ask us, whom we may ask) and asks a contact's Beacon only while their chat is open, the page is
 * on screen and the switch is on. Nothing is kept: a line lives only as long as the chat is shown.
 */
export function createPresenceFeed(client: CoreClient, ctx: ProfileExecutionContext, host: PresenceHost, doc: Document = document): PresenceFeed {
  const query = { kind: "GetPresence", ctx } as const;
  let view: PresenceView | undefined;
  const watching = new Set<() => void>();
  const refresh = (): void => {
    client.query(query).then((v) => {
      const changed = JSON.stringify(v) !== JSON.stringify(view);
      view = v;
      if (!changed) return;
      host.setPresence(v.on ? v.mailboxes : []);
      for (const ask of [...watching]) ask();
    }, () => undefined);
  };
  return {
    start() {
      refresh();
      let off: (() => void) | undefined;
      try { off = client.subscribe(query, refresh); } catch { /* it stays as it was last read */ }
      return () => { off?.(); };
    },
    watch(conversationId, listener) {
      let live = true;
      let round = 0;
      const ask = (): void => {
        const mine = ++round;
        const routes = view?.on === true ? view.contacts[conversationId] : undefined;
        if (routes === undefined) { listener(null); return; }
        if (doc.visibilityState === "hidden") return;
        void Promise.all(routes.map((r) => host.presence(r.relay_uri, r.capability).catch(() => undefined))).then((answers) => {
          if (!live || mine !== round) return;
          // Any device online counts; otherwise the latest time one of them was.
          let line: Extract<PresenceLine, { state: "seen" }> | null = null;
          let online = false;
          for (const a of answers) {
            if (a?.state === "online") online = true;
            if (a?.state === "seen" && (line === null || line.at < a.at * 1000)) line = { state: "seen", at: a.at * 1000 };
          }
          listener(online ? { state: "online" } : line);
        });
      };
      watching.add(ask);
      ask();
      const timer = setInterval(ask, PRESENCE_ASK_MS);
      doc.addEventListener("visibilitychange", ask);
      return () => {
        live = false;
        watching.delete(ask);
        clearInterval(timer);
        doc.removeEventListener("visibilitychange", ask);
      };
    },
  };
}
