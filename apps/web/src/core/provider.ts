// Provider (transport) side of the real Core wiring. A Provider is the host capability Core's network outbox runs
// against: key material, introduction service and relay mailboxes. No production provider adapter exists yet (the
// reference Home is `provider_reference` scope), so the production build runs with `null` and says so honestly:
// every call is "unavailable", which Core keeps as PendingNetwork and retries; nothing is invented or faked.
import type { CallMediaProvider } from "@om/provider-http";
import type { Provider } from "@om/core-wasm";
import type { PresenceHost } from "./presence";

/** What the app was started with. `null` means no provider is configured. */
export type ConfiguredProvider = (Provider & Partial<CallMediaProvider>) | null;

/** Used when no provider is configured: definitely-not-performed, so Core keeps everything queued. */
export const unavailableProvider: Provider = {
  perform: () => Promise.resolve({ result: "err", error: { kind: "unavailable" } }),
  poll: () => Promise.resolve([]),
};

/** What presence needs of a provider (ADR-0403); `undefined` where the provider cannot ask a Beacon. */
export function presenceHost(p: ConfiguredProvider): PresenceHost | undefined {
  const h = p as Partial<PresenceHost> | null;
  if (h === null || typeof h.setPresence !== "function" || typeof h.presence !== "function") return undefined;
  const { setPresence, presence } = h;
  return { setPresence: (m) => { setPresence.call(p, m); }, presence: (uri, cap) => presence.call(p, uri, cap) };
}

/** Stops closed-app alerts for the mailboxes of muted chats (ADR-0311), where the provider has a push client that can; `undefined` otherwise. */
export function pushQuieter(p: ConfiguredProvider): ((mailboxes: ReadonlySet<string>) => void) | undefined {
  const push = (p as { readonly push?: { readonly quiet?: unknown } } | null)?.push;
  if (push === undefined || typeof push.quiet !== "function") return undefined;
  const quiet = push.quiet as (mailboxes: ReadonlySet<string>) => Promise<void>;
  return (mailboxes) => { void quiet.call(push, mailboxes).catch(() => undefined); };
}
