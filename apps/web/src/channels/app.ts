// SPDX-License-Identifier: MPL-2.0
// The channel store over the real app: the open identity's Core, its sealed store and the person's Beacons.
import { createPublicationClient } from "@om/provider-http";
import type { EncryptedKv, ProfileExecutionContext } from "@om/platform-api";
import type { WasmCoreClient } from "@om/core-wasm";
import { readAdmissionFor, resolveProviderConfig, type ProviderEnv } from "../core/providerConfig";
import { createChannelStore } from "./host";
import type { ChannelStore } from "./types";

export function createAppChannelStore(init: { readonly rt: WasmCoreClient; readonly ctx: ProfileExecutionContext; readonly kv: EncryptedKv; readonly env: ProviderEnv; readonly origin: string }): ChannelStore {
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
    ...(env.allowLoopbackHttp === true ? { allowLoopbackHttp: true } : {}),
  });
}
