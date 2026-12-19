// SPDX-License-Identifier: MPL-2.0
// Same-Wi-Fi delivery for one identity (ADR-0323, ADR-0325, ADR-0336, ADR-0339, ADR-0343): the per-contact choice and "Connect now",
// the LAN key-fetch grants, and on an open channel the 1:1 message envelopes, files offered straight from a device and typing hints.
// The release entry composes it over a release Core module (both carry the commands, ADR-0343) and the engineering entry over the
// scope module. Every decision is Core's: the choice is off for every contact until the person turns it on, unavailable under Hardened
// and Maximum, and read afresh for every grant, envelope, file frame and typing hint.
import { asConversationId, type CoreClient, type PlatformAdapter, type ProfileExecutionContext } from "@om/platform-api";
import { createScopeEngines } from "../../../../../packages/om-core-wasm/src/scope-engines";
import type { SessionPeer } from "../../../../../packages/om-core-wasm/src/lan-session";
import type { WasmCore } from "../../../../../packages/om-core-wasm/src/wasm";
import type { NearbyLinkService, NearbyService } from "../../../../../packages/om-ui/src/conversations/nearby";
import { createNearbyService } from "./nearby";
import { createNearbyLinkService } from "./nearby-link";
import { createLocalLinkService, needsSession, type LocalLinkBytes, type LocalLinkService } from "./local-link";
import { bindLanTyping, createTypingService, type HostTypingService } from "./typing";
import type { LanDirectTransport } from "./lan-direct";

export { createIndexedDbCiphertextCache, createLanDirectTransport, type LanDirectTransport } from "./lan-direct";

/** What the services read of the running client: public queries and their change signal, and the durable step for engine calls. */
export type SameWifiClient = Pick<CoreClient, "query" | "subscribe"> & {
  runEngineStep<T>(ctx: ProfileExecutionContext, call: () => T): Promise<T>;
};

export interface SameWifiOptions {
  readonly core: Pick<WasmCore, "call">;
  readonly ctx: ProfileExecutionContext;
  readonly client: SameWifiClient;
  /** The page's one direct-transfer transport; each open channel is attached to it for files offered straight from a device. */
  readonly direct: LanDirectTransport;
  /** The local-delivery capability row; its probe runs only after Core says the choice is available for that contact. */
  readonly platform: Pick<PlatformAdapter, "localDelivery">;
  /** A fresh `om-lan-v1` peer for each "Connect now" attempt (`createLanPeer(browserLanEnvironment())`). */
  readonly newPeer: () => SessionPeer<LocalLinkBytes>;
  /** Lowercase hex SHA-256, synchronous (`sha256Hex` of `@om/web-platform/lan`). */
  readonly sha256: (bytes: Uint8Array) => string;
  readonly renderQr?: NearbyLinkService["renderQr"];
}

export interface SameWifiServices {
  readonly nearby: NearbyService;
  readonly typing: HostTypingService;
  readonly localLink: LocalLinkService;
}

/** True when the module answers the same-Wi-Fi commands (both release modules since ADR-0343, and the scope module). */
export function carriesSameWifi(core: Pick<WasmCore, "call">): boolean {
  try {
    const r = core.call({ cmd: "lan_frame_decode", bytes: "" }) as { refused?: unknown } | null;
    return r !== null && typeof r === "object" && "refused" in r;
  } catch {
    return false;
  }
}

/** Identities (by context) whose grants were already refreshed on this page. */
const refreshed = new Set<string>();

export function createSameWifiServices(o: SameWifiOptions): SameWifiServices {
  const { core, ctx, client } = o;
  const engines = createScopeEngines(core, ctx);
  // LAN key-fetch grants go out through the runtime's durable step; waiting messages are offered on open channels after each change.
  const localLink = createLocalLinkService({
    ctx, engines, core, sha256: o.sha256,
    runStep: (call) => client.runEngineStep(ctx, call),
    onCoreChange: (listener) => client.subscribe({ kind: "GetConversationList", ctx }, () => { listener(); }),
  });
  // A typing switch change is made durable through the runtime's commit path, like every other engine step.
  const typing = createTypingService({ ctx, engines, persist: (commit) => client.runEngineStep(ctx, () => ({ step: { commit } })).then(() => undefined) });
  const link = createNearbyLinkService({
    localLink, newPeer: o.newPeer, needSession: (id) => needsSession(engines, ctx, id),
    ...(o.renderQr === undefined ? {} : { renderQr: o.renderQr }),
    // The open channel's other frames carry files offered straight from either device (ADR-0339) and typing hints.
    onLink: (id, open) => {
      const enabled = (): boolean => sameWifiOn(core, ctx, id);
      const onTyping = bindLanTyping(typing, id, open.rest, enabled);
      o.direct.attach(ctx, id, open.rest, { core, enabled, holds: (messageId) => holds(client, ctx, id, messageId), onTyping });
    },
  });
  const nearby = createNearbyService({
    ctx, engines, platform: o.platform, link,
    onChange: (id, on) => { if (on) void localLink.offerGrant(id); else localLink.forget(id); },
  });
  // Once per identity on this page the contacts with the choice on are offered a fresh grant (ADR-0323 rule 2); Core sends none while
  // an unused one from the last day is still out (ADR-0334 rule 3).
  const key = `${ctx.profileId}:${String(ctx.generation)}`;
  if (!refreshed.has(key)) {
    refreshed.add(key);
    void refreshGrants(client, ctx, localLink);
  }
  return { nearby, typing, localLink };
}

/** The contact's same-Wi-Fi choice, read from Core each time; false when Core refuses or cannot answer. */
function sameWifiOn(core: Pick<WasmCore, "call">, ctx: ProfileExecutionContext, conversationId: string): boolean {
  try {
    const r = core.call({ cmd: "lan_nearby_state", ctx, conversationId }) as { enabled?: boolean };
    return r.enabled === true;
  } catch {
    return false;
  }
}

/** Whether this conversation's timeline holds the message whose file is being fetched. */
async function holds(client: SameWifiClient, ctx: ProfileExecutionContext, conversationId: string, messageId: string): Promise<boolean> {
  const v = await client.query({ kind: "GetConversationView", ctx, conversationId: asConversationId(conversationId) });
  return v.timeline.some((t) => t.messageId === messageId);
}

async function refreshGrants(client: SameWifiClient, ctx: ProfileExecutionContext, localLink: LocalLinkService): Promise<void> {
  try {
    const list = await client.query({ kind: "GetConversationList", ctx });
    if ("refused" in list) return;
    await localLink.refresh(list.map(({ id }) => id));
  } catch {
    // No list, no grants: the next channel or the next start tries again.
  }
}
