// SPDX-License-Identifier: MPL-2.0
// The storage pool over the real app: the open identity's Core, its sealed store and the person's Beacon.
import { createBeaconPoolStore, createDrivePoolStore, createS3PoolStore, driveAccount } from "@om/provider-http";
import type { EncryptedKv, MessageId, ProfileExecutionContext } from "@om/platform-api";
import type { WasmCoreClient } from "@om/core-wasm";
import type { PoolDirect } from "./direct";
import { hostBridge } from "@om/web-platform";
import { readAdmissionFor, resolveProviderConfig, type ProviderEnv } from "../core/providerConfig";
import { browserDevicePort } from "./device";
import { appSignInPorts, driveProfile, revokeDrive, signInDrive } from "./google";
import { createPoolService, type PoolService } from "./service";

export function createAppPoolService(init: { readonly rt: WasmCoreClient; readonly ctx: ProfileExecutionContext; readonly kv: EncryptedKv; readonly env: ProviderEnv; readonly direct?: PoolDirect | undefined }): PoolService {
  const { rt, ctx, env } = init;
  const fetch = env.fetch === undefined ? {} : { fetch: env.fetch };
  const google = driveProfile(import.meta.env, globalThis.location.origin);
  const host = hostBridge();
  return createPoolService({
    core: (op) => rt.pool.do(ctx, op),
    open: async (messageId, index) => {
      const r = await rt.attachments.open(ctx, messageId as MessageId, index);
      return r.ok ? r.bytes : null;
    },
    kv: init.kv,
    device: browserDevicePort(host !== undefined),
    ...(init.direct === undefined ? {} : { direct: init.direct }),
    ownBeacon: async () => (await resolveProviderConfig(env))?.baseUrl,
    beaconStore: async (baseUrl) => {
      const admission = await readAdmissionFor(env, { baseUrl });
      return admission === undefined ? null : createBeaconPoolStore({ baseUrl, admission, ...fetch });
    },
    s3Store: (location, credentials) => createS3PoolStore({ location, credentials, ...fetch }),
    ...(google === undefined ? {} : {
      drive: {
        signIn: () => signInDrive(google, host === undefined ? undefined : appSignInPorts(host)),
        account: (token) => driveAccount({ token, api: google.apiUrl, ...fetch }),
        store: (token) => createDrivePoolStore({ token, api: google.apiUrl, ...fetch }),
        revoke: (token) => revokeDrive(google, token, env.fetch),
      },
    }),
  });
}
