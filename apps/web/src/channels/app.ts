// SPDX-License-Identifier: MPL-2.0
// The channel store over the real app: the open identity's Core, its sealed store and the person's Beacons.
import { createPublicationClient } from "@om/provider-http";
import { hostBridge } from "@om/web-platform";
import type { EncryptedKv, ProfileExecutionContext } from "@om/platform-api";
import type { WasmCoreClient } from "@om/core-wasm";
import { readAdmissionFor, resolveProviderConfig, type ProviderEnv } from "../core/providerConfig";
import { readGuest } from "../join/guest";
import { createChannelStore } from "./host";
import { publicName } from "./link";
import { channelPrefs } from "./prefs";
import type { ChannelStore } from "./types";
import type { AlertsServices } from "@om/ui";

export function createAppChannelStore(init: { readonly rt: WasmCoreClient; readonly ctx: ProfileExecutionContext; readonly kv: EncryptedKv; readonly env: ProviderEnv; readonly origin: string; /** The name the person chose for themselves. */ readonly myName?: () => string | undefined; /** Alerts of this device, read when needed: they are set up after this store. */ readonly alerts?: () => AlertsServices | undefined }): ChannelStore {
  const { rt, ctx, env } = init;
  return createChannelStore({
    core: (op) => rt.channels.do(ctx, op),
    kv: init.kv,
    beacon: async (baseUrl) => {
      const config = { baseUrl };
      const admission = await readAdmissionFor(env, config);
      return createPublicationClient({ config, ...(env.fetch === undefined ? {} : { fetch: env.fetch }), ...(admission === undefined ? {} : { admission }) });
    },
    ownBeacon: async () => (await resolveProviderConfig(env))?.baseUrl,
    origin: init.origin,
    prefs: channelPrefs.get,
    myName: () => publicName((init.myName?.() ?? "").trim()),
    watch: {
      // A browser guest has no closed-app alerts (ADR-0354 decision 5); the Android app looks for channel posts itself.
      state: async () => (hostBridge() === undefined && readGuest() !== null ? "unfinished" : (await init.alerts?.()?.channels?.state()) ?? "none"),
      set: async (watches) => (await init.alerts?.()?.channels?.set(watches)) ?? false,
    },
    ...(env.allowLoopbackHttp === true ? { allowLoopbackHttp: true } : {}),
  });
}
