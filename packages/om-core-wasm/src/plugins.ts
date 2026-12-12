// SPDX-License-Identifier: MPL-2.0
// Typed commands for the engineering-only scope-engines module. The trusted host supplies verified facts and keeps
// one host and grant table per installation. The control inputs are canonical CBOR bodies, in hex.
import { captureProfileContext, type ProfileExecutionContext } from "@om/platform-api";
import type { Done } from "./scope-engines";
import type { WasmCore } from "./wasm";

export type PluginErrorCodes = Readonly<Partial<Record<string, number>>>;
export interface PluginRefusal {
  readonly refused: string;
  readonly code: number;
  /** Core's control or grant refusal variant, when applicable. */
  readonly reason?: string;
}
export interface PluginRegistry {
  readonly errorCodes: PluginErrorCodes;
  readonly capabilities: readonly { readonly id: number; readonly name: string }[];
}
export type PluginCapability = number | string;
export type PluginUint = number | bigint;

export interface PluginHostConfig {
  readonly siteIsolation: boolean;
  readonly budgets: {
    readonly maxMemoryBytes: PluginUint;
    readonly maxFuel: PluginUint;
  };
}

/** Facts checked by the trusted host for this exact outbound action. */
export interface PluginEgressFacts {
  readonly policyAllows: boolean;
  readonly oneToOne: boolean;
  readonly bothConsented: boolean;
  readonly oneShotConfirmed: boolean;
  readonly continuous: boolean;
  readonly exportAuthorized: boolean;
}

export interface PluginUiNode {
  readonly id: string;
  readonly kind: number;
  readonly parent?: string;
  readonly text?: string;
  readonly action?: string;
}

/**
 * One exact account-authored action (`conversation.send_message` or `conversation.set_reaction`) as the trusted host
 * validated it from the plugin's call. Byte fields are hex; `arguments` are the call's canonical argument bytes.
 */
export interface PluginAccountAction {
  readonly capability: PluginCapability;
  readonly pluginId: string;
  readonly installationId: string;
  readonly invocationId: string;
  readonly conversation: string;
  readonly arguments: string;
  readonly destination: string;
}

type Answer<T = Done> = T | PluginRefusal;

/** Display facts of one release in a control state. Capabilities are registry ids; `seq` is a decimal string. */
export interface PluginReleaseFacts {
  readonly seq: string;
  readonly id: string;
  readonly label: string;
  readonly requested: readonly number[];
  readonly ceiling: readonly number[];
  readonly revoked: boolean;
}

/** A decoded control state. From `describe` it is not yet verified; from `chain.view` it is the accepted head. */
export interface PluginControlFacts {
  readonly pluginId: string;
  readonly version: string;
  readonly hash: string;
  readonly releases: readonly PluginReleaseFacts[];
}
/** One `local_component` (a plugin acting as its own labelled service), as stored account state. Bytes are hex;
 * `createdAt` is a decimal string in answers. */
export interface PluginComponentRecord {
  readonly pluginId: string;
  readonly installationId: string;
  readonly serviceId: string;
  readonly endpoint: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly revoked: boolean;
}
export type PluginComponentInput = Omit<PluginComponentRecord, "createdAt" | "revoked"> & {
  readonly createdAt: PluginUint | string;
  readonly revoked?: boolean;
};
/** What the host verified about the device that signed the account-state change. */
export type PluginSignerRole = "control_device" | "messaging_device" | "other";
/** Every other device of the account shows this; `suppressible` is always false. */
export interface PluginComponentNotice {
  readonly kind: "created" | "revoked";
  readonly pluginId: string;
  readonly serviceId: string;
  readonly device: string;
  readonly at: string;
  readonly suppressible: false;
}
type Closed = { readonly done: boolean };
type Approval = { readonly outcome: "accepted" | "duplicate" | "forked" };

export interface PluginEngines {
  registry(): PluginRegistry;
  /** Decodes a control-state body for the host's install review. Nothing is verified or accepted. */
  describe(body: string): Answer<PluginControlFacts>;
  readonly host: {
    open(handle: string, config: PluginHostConfig): Answer;
    close(handle: string): Answer<Closed>;
    instantiate(handle: string, imports: readonly string[], grants: readonly PluginCapability[]): Answer;
    beginInvocation(handle: string): Answer;
    readContent(handle: string, cap: PluginCapability): Answer;
    writePrivate(handle: string): Answer;
    egress(handle: string, cap: PluginCapability, facts: PluginEgressFacts): Answer;
    /**
     * The host's own prompt, outside the plugin frame, showed exactly `shownDestination` and the content whose bytes are
     * `shownContentHex`, and the user confirmed this one action. Anything else records nothing.
     */
    confirm(handle: string, action: PluginAccountAction, shownDestination: string, shownContentHex: string): Answer;
    /** Performs a confirmed account action once. The answer carries the confirmation binding. */
    perform(handle: string, action: PluginAccountAction): Answer<{ readonly done: true; readonly binding: string }>;
    update(handle: string, surface: string, nodes: readonly PluginUiNode[]): Answer;
    updateCapability(handle: string, cap: PluginCapability, freshReleaseGrant: boolean): Answer;
    account(handle: string, memoryBytes: PluginUint, fuel: PluginUint): Answer;
    reachHostState(handle: string): Answer;
    /** The booleans are the trusted host's checks against the bound origin and channel. */
    miniAppMessage(handle: string, originMatches: boolean, channelMatches: boolean, imitatesHostPrompt: boolean): Answer;
    terminate(handle: string): Answer;
    isTainted(handle: string): Answer<{ readonly tainted: boolean }>;
    isTerminated(handle: string): Answer<{ readonly terminated: boolean }>;
  };
  readonly chain: {
    genesis(handle: string, pluginId: string, anchor: string, body: string, approvers: readonly string[]): Answer<Approval>;
    resume(handle: string, anchor: string, verifiedHead: string): Answer;
    approve(handle: string, body: string, approvers: readonly string[]): Answer<Approval>;
    updateDecision(handle: string, seq: PluginUint, acceptedSeq: PluginUint, pinned?: PluginUint): Answer<{
      readonly ceiling: readonly number[];
      readonly disabledUntilGranted: readonly number[];
    }>;
    matchesRelease(handle: string, body: string): Answer;
    releaseRevoked(handle: string, seq: PluginUint): Answer<{ readonly revoked: boolean }>;
    view(handle: string): Answer<{
      readonly frozen: boolean;
      readonly head: Omit<PluginControlFacts, "pluginId"> | null;
    }>;
    close(handle: string): Answer<Closed>;
  };
  readonly grants: {
    open(handle: string): Answer;
    /** Hydrate a fresh table from host-verified persisted incarnation heads. */
    resume(handle: string, verifiedHeads: readonly string[]): Answer;
    grant(handle: string, body: string, issuerAuthorized: boolean): Answer;
    live(handle: string, incarnation: string, now: PluginUint): Answer<{ readonly live: boolean }>;
    capabilityEnabled(handle: string, chain: string, seq: PluginUint, cap: PluginCapability,
      scope: readonly [kind: PluginUint, id: string], now: PluginUint): Answer<{ readonly enabled: boolean }>;
    close(handle: string): Answer<Closed>;
  };
  readonly components: {
    open(handle: string): Answer;
    /** Rebuild from stored account state, revoked tombstones included. */
    restore(handle: string, stored: readonly PluginComponentInput[]): Answer;
    create(handle: string, component: PluginComponentInput, signer: PluginSignerRole): Answer<{ readonly notice: PluginComponentNotice }>;
    revoke(handle: string, installationId: string, device: string, signer: PluginSignerRole, at: PluginUint):
      Answer<{ readonly notice: PluginComponentNotice }>;
    view(handle: string): Answer<{ readonly components: readonly PluginComponentRecord[] }>;
    close(handle: string): Answer<Closed>;
  };
}

/** JSON decimal strings preserve the full u64 range. An unsafe JS number cannot be carried without rounding. */
function uint(n: PluginUint): number | string {
  if (typeof n === "bigint") return n.toString();
  return Number.isSafeInteger(n) ? n : "";
}

export function createPluginEngines(core: Pick<WasmCore, "call">, inputCtx?: ProfileExecutionContext): PluginEngines {
  const ctx = inputCtx && captureProfileContext(inputCtx.profileId, inputCtx.generation);
  // Core answers are typed by the engine interface each call fills.
  const q = (request: Record<string, unknown>): never => core.call({ cmd: "plugins_do", request, ctx }) as never;
  const host = (handle: string, op: Record<string, unknown>) => q({ engine: "host", handle, op });
  const chain = (handle: string, op: Record<string, unknown>) => q({ engine: "chain", handle, op });
  const grants = (handle: string, op: Record<string, unknown>) => q({ engine: "grants", handle, op });
  const components = (handle: string, op: Record<string, unknown>) => q({ engine: "components", handle, op });
  const component = (c: PluginComponentInput) => ({
    ...c, createdAt: typeof c.createdAt === "string" ? c.createdAt : uint(c.createdAt), revoked: c.revoked ?? false,
  });
  return {
    registry: () => q({ engine: "registry" }),
    describe: (body) => q({ engine: "describe", body }),
    host: {
      open: (h, { siteIsolation, budgets }) => host(h, { kind: "open", siteIsolation, budgets: {
        maxMemoryBytes: uint(budgets.maxMemoryBytes), maxFuel: uint(budgets.maxFuel),
      } }),
      close: (h) => host(h, { kind: "close" }),
      instantiate: (h, imports, grants) => host(h, { kind: "instantiate", imports, grants }),
      beginInvocation: (h) => host(h, { kind: "begin_invocation" }),
      readContent: (h, cap) => host(h, { kind: "read_content", cap }),
      writePrivate: (h) => host(h, { kind: "write_private" }),
      egress: (h, cap, facts) => host(h, { kind: "egress", cap, facts }),
      confirm: (h, action, shownDestination, shownContent) => host(h, { kind: "confirm", action, shownDestination, shownContent }),
      perform: (h, action) => host(h, { kind: "perform", action }),
      update: (h, surface, nodes) => host(h, { kind: "update", surface, nodes }),
      updateCapability: (h, cap, freshReleaseGrant) => host(h, { kind: "update_capability", cap, freshReleaseGrant }),
      account: (h, memoryBytes, fuel) => host(h, { kind: "account", memoryBytes: uint(memoryBytes), fuel: uint(fuel) }),
      reachHostState: (h) => host(h, { kind: "reach_host_state" }),
      miniAppMessage: (h, originMatches, channelMatches, imitatesHostPrompt) => host(h, {
        kind: "mini_app_message", originMatches, channelMatches, imitatesHostPrompt,
      }),
      terminate: (h) => host(h, { kind: "terminate" }),
      isTainted: (h) => host(h, { kind: "is_tainted" }),
      isTerminated: (h) => host(h, { kind: "is_terminated" }),
    },
    chain: {
      genesis: (h, pluginId, anchor, body, approvers) => chain(h, { kind: "genesis", pluginId, anchor, body, approvers }),
      resume: (h, anchor, verifiedHead) => chain(h, { kind: "resume", anchor, verifiedHead }),
      approve: (h, body, approvers) => chain(h, { kind: "approve", body, approvers }),
      updateDecision: (h, seq, acceptedSeq, pinned) => chain(h, {
        kind: "update_decision", seq: uint(seq), acceptedSeq: uint(acceptedSeq), pinned: pinned === undefined ? null : uint(pinned),
      }),
      matchesRelease: (h, body) => chain(h, { kind: "matches_release", body }),
      releaseRevoked: (h, seq) => chain(h, { kind: "release_revoked", seq: uint(seq) }),
      view: (h) => chain(h, { kind: "view" }),
      close: (h) => chain(h, { kind: "close" }),
    },
    grants: {
      open: (h) => grants(h, { kind: "open" }),
      resume: (h, verifiedHeads) => grants(h, { kind: "resume", verifiedHeads }),
      grant: (h, body, issuerAuthorized) => grants(h, { kind: "grant", body, issuerAuthorized }),
      live: (h, incarnation, now) => grants(h, { kind: "live", incarnation, now: uint(now) }),
      capabilityEnabled: (h, chain, seq, cap, [kind, id], now) => grants(h, {
        kind: "capability_enabled", chain, seq: uint(seq), cap, scope: [uint(kind), id], now: uint(now),
      }),
      close: (h) => grants(h, { kind: "close" }),
    },
    components: {
      open: (h) => components(h, { kind: "open" }),
      restore: (h, stored) => components(h, { kind: "restore", stored: stored.map(component) }),
      create: (h, c, signer) => components(h, { kind: "create", component: component(c), signer }),
      revoke: (h, installationId, device, signer, at) => components(h, { kind: "revoke", installationId, device, signer, at: uint(at) }),
      view: (h) => components(h, { kind: "view" }),
      close: (h) => components(h, { kind: "close" }),
    },
  };
}
