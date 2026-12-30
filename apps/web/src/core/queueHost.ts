// SPDX-License-Identifier: MPL-2.0
// What the group driver needs to use a group's queue (ADR-0332, ADR-0420): the queue client and socket for the Beacon a group names,
// and this person's own Beacon, the only one where this device can make a queue.
import { createRoomClient, openRoomSocket, parseProviderUrl, type ProviderConfig } from "@om/provider-http";
import type { QueueHost } from "@om/core-wasm";
import { readAdmissionFor, resolveProviderConfig, type ProviderEnv } from "./providerConfig";

/** How long "Send anyway" lasts: long enough for the next look at the queue, short enough that the next message asks again. */
export const SEND_ANYWAY_MS = 60_000;
let anywayUntil = 0;
/** The person's tap (ADR-0332 rule 5): what waits for Wi-Fi may go to each device over this connection. */
export const sendAnyway = (): void => { anywayUntil = Date.now() + SEND_ANYWAY_MS; };

export function createQueueHost(env: ProviderEnv): QueueHost {
  const configFor = (url: string): ProviderConfig => {
    const config = parseProviderUrl(url, { allowLoopbackHttp: env.allowLoopbackHttp === true });
    if (config === undefined) throw new Error("not a Beacon address");
    return config;
  };
  return {
    async ownBeacon() {
      const config = await resolveProviderConfig(env);
      return config === null || (await readAdmissionFor(env, config)) === undefined ? null : config.baseUrl;
    },
    async client(url) {
      const config = configFor(url);
      const admission = await readAdmissionFor(env, config);
      return createRoomClient({ config, ...(env.fetch === undefined ? {} : { fetch: env.fetch }), ...(admission === undefined ? {} : { admission }) });
    },
    socket: (url, queue, read, on) => openRoomSocket({ base: configFor(url).baseUrl, webSocket: (u, protocols) => new WebSocket(u, protocols), room: queue, read, on }),
    active: () => typeof document === "undefined" || document.visibilityState === "visible",
    // Only some browsers say what kind of connection this is; one that does not counts as not paid by the byte.
    metered: () => {
      if (Date.now() < anywayUntil) return false;
      const c = (globalThis.navigator as { connection?: { type?: string; saveData?: boolean } } | undefined)?.connection;
      return c?.type === "cellular" || c?.saveData === true;
    },
  };
}
