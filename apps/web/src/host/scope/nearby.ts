// SPDX-License-Identifier: MPL-2.0
import { captureProfileContext, type PlatformAdapter, type ProfileExecutionContext } from "@om/platform-api";
import type { NearbyLinkService, NearbyService } from "../../../../../packages/om-ui/src/conversations/nearby";
import type { ScopeEngines } from "../../../../../packages/om-core-wasm/src/scope-engines";

export interface NearbyServiceOptions {
  readonly ctx: ProfileExecutionContext;
  readonly engines: Pick<ScopeEngines, "lanNearby">;
  /** The host binds its probe policy to this profile before supplying the platform. */
  readonly platform: Pick<PlatformAdapter, "localDelivery">;
  /** Told after the choice for a contact changed (the LAN key-fetch grants follow it, ADR-0323). */
  readonly onChange?: (conversationId: string, enabled: boolean) => void;
  /** "Connect now" by passing two codes (ADR-0325); the host supplies it only when it can carry a LAN channel. */
  readonly link?: NearbyLinkService;
}

export function createNearbyService({ ctx: inputCtx, engines, platform, onChange, link }: NearbyServiceOptions): NearbyService {
  const ctx = captureProfileContext(inputCtx.profileId, inputCtx.generation);
  let probed: "available" | "unavailable" | undefined;

  function capabilityState(): NearbyService["platform"] {
    const { state } = platform.localDelivery();
    return probed === "unavailable" ? "unavailable" : state;
  }

  return {
    ...(link === undefined ? {} : { link }),
    get platform() { return capabilityState(); },
    async state(conversationId) {
      const view = engines.lanNearby.state(ctx, conversationId);
      const capability = platform.localDelivery();
      // The contact setting is the first read. The platform owns the protection policy and probe caching.
      if (view.available && capability.state !== "unavailable") {
        try {
          probed = await capability.api.probe();
        } catch {
          probed = "unavailable";
        }
        return engines.lanNearby.state(ctx, conversationId);
      }
      return view;
    },
    set: (conversationId, on) => Promise.resolve().then(() => {
      if (on && capabilityState() === "unavailable") return engines.lanNearby.state(ctx, conversationId);
      const next = engines.lanNearby.set(ctx, conversationId, on);
      onChange?.(conversationId, next.enabled);
      return next;
    }),
  };
}
