// SPDX-License-Identifier: MPL-2.0
// Typed client for the engineering-only `scope-engines` module (om_wasm_scope.wasm, never bundled; the flag is off in every
// release). Stateful commands run under a captured profile context. Core checks Room control observations.
// This file adds no behaviour: it names the commands and their answers.
import { captureProfileContext, type ProfileExecutionContext } from "@om/platform-api";
import type { WasmCore } from "./wasm";
import { toHex, type Commit } from "./types";
import { createCommunitiesEngines, type CommunitiesEngines } from "./communities";

export type Refusal = { readonly refused: string };
export type Done = { readonly done: true };
export type LanAsyncKeyBundle = {
  readonly kind: "bundle";
  readonly requestId: string;
  readonly sealedBundle: string;
};
export type LanAsyncKeyReply =
  | LanAsyncKeyBundle
  | { readonly kind: "error"; readonly frame: string }
  | { readonly kind: "ignored" }
  | Refusal;
export type RoomMutationResult = Done | { readonly removedEndpoints: number } | Refusal;
export interface RoomOperation {
  readonly operationId: string;
  readonly mutation: "admit_offer" | "install_offer" | "remove_member" | "remove";
  readonly principal: string;
  readonly target?: string;
}
export type RoomOperationView = { readonly result: RoomMutationResult | null } | Refusal;
export type RoomSnapshotKind = "bridge" | "service";
export interface BridgeMember {
  readonly installed: boolean;
  readonly canReadAllContent?: boolean;
  readonly endpoints?: readonly string[];
  readonly filterClasses?: readonly number[] | null;
  readonly admittedVersion?: number;
  readonly heldVersion?: number | null;
  readonly mapping: { readonly namespace: string; readonly foreignScope: string; readonly direction: number; readonly allowedClasses: readonly number[]; readonly active: boolean } | null;
}
export interface BridgeListing extends Omit<BridgeMember, "mapping"> {
  readonly bridge: string;
  readonly membership: "proposed" | "member" | "removed";
  /** Opaque review target for the current offer or member; null when none. */
  readonly target: string | null;
  readonly mapping?: BridgeMember["mapping"];
  readonly name?: string;
  readonly externalClaim?: string | null;
  readonly approversReportedAtProposal?: number;
  readonly headFresh?: boolean;
}
export interface ServiceListing extends Roster {
  readonly service: string;
  readonly membership: "proposed" | "installed" | "removed";
  readonly target: string | null;
  readonly name: string | null;
  /** Requested capabilities on proposals. Installed action grants are not supplied by this engine. */
  readonly capabilities: readonly string[] | null;
  readonly admissionBasis?: HeadFacts;
  readonly approversReportedAtProposal: number | null;
}
export interface ServiceOfferInput {
  readonly head: HeadFacts;
  readonly incarnation: string;
  readonly capabilities: readonly string[];
  readonly filterClasses: readonly number[] | null;
  readonly approvers: readonly Approver[];
  readonly name: string;
}
export interface RoomControlEntry {
  readonly kind: "service" | "bridge";
  readonly id: string;
  readonly headVersion: number | null;
  readonly headHash?: string | null;
  readonly frozen: boolean;
  readonly endpoints: readonly { readonly id: string; readonly state: number; readonly usable: boolean }[];
  /** From the scoped instance’s monotonic clock. */
  readonly observedAgeMs: number;
  /** A governance fact the host reported at install, never a verified quorum. */
  readonly reportedApprovers: readonly Approver[];
}
export interface NearbyState { readonly enabled: boolean; readonly available: boolean }
/** The two typing-hint switches of one identity profile (ADR-0288). Both off until the person turns one on. */
export interface TypingPrefs { readonly send: boolean; readonly show: boolean }
/** One typing step: `frame` is the hex to put on the already open channel, or null; `hideInMs` says when to look again. */
export interface TypingStep { readonly frame: string | null; readonly visible: boolean; readonly hideInMs: number }
export type TypingOp =
  | { readonly kind: "input" }
  | { readonly kind: "done" }
  | { readonly kind: "received"; readonly start: boolean }
  | { readonly kind: "view" }
  | { readonly kind: "closed" };

export interface HeadFacts {
  readonly serviceId: string;
  readonly version: number;
  readonly hash: string;
  readonly endpoints: readonly { readonly id: string; readonly state: number }[];
}
export interface Approver { readonly kind: number; readonly id: string }
export interface Roster {
  readonly installed: boolean;
  readonly canReadAllContent?: true;
  readonly endpoints?: readonly string[];
  readonly filterClasses?: readonly number[] | null;
  readonly admittedVersion?: number;
  readonly heldVersion?: number | null;
}
export interface BridgeMapping {
  readonly incarnation: string;
  readonly namespace: string;
  readonly foreignScope: string;
  readonly direction: 1 | 2 | 3;
  readonly allowedClasses: readonly number[];
}
export interface LinkState { readonly official: boolean; readonly spaceSide: boolean; readonly childSide: boolean; readonly bound: boolean }

export interface ScopeEngines extends CommunitiesEngines {
  /** Room-member service path (one Room per handle). */
  readonly roomServices: {
    operation(room: string, operation: RoomOperation, ctx?: ProfileExecutionContext): RoomOperationView;
    open(room: string, opts: { quorum: number | null; sequencingTimeout: number }): Done | Refusal;
    close(room: string): { readonly done: boolean };
    install(room: string, caps: readonly string[], a: { head: HeadFacts; incarnation: string; filterClasses: readonly number[] | null; approvers: readonly Approver[] }): Done | Refusal;
    observeHead(room: string, head: HeadFacts, now: number): Done | Refusal;
    mustStopSending(room: string, service: string, endpoint: string): boolean;
    mayCommitRemoval(room: string, a: { service: string; endpoint: string; isCoordinator: boolean; now: number }): Done | Refusal;
    removalCommitted(room: string, service: string, endpoint: string): boolean;
    remove(room: string, caps: readonly string[], service: string, operationId?: string): { readonly removedEndpoints: number } | Refusal;
    view(room: string, service: string): Roster | Refusal;
    list(room: string, ctx?: ProfileExecutionContext): { readonly services: readonly ServiceListing[] } | Refusal;
    /** Places an offer. An initialized Core verifies the head under the supplied profile context. */
    propose(room: string, offer: ServiceOfferInput, ctx?: ProfileExecutionContext): { readonly target: string } | Refusal;
    withdrawOffer(room: string, service: string): { readonly done: boolean } | Refusal;
    installOffer(room: string, caps: readonly string[], a: { service: string; target: string; operationId?: string }, ctx?: ProfileExecutionContext): Done | Refusal;
    removeMember(room: string, caps: readonly string[], a: { service: string; target: string; operationId?: string }, ctx?: ProfileExecutionContext): { readonly removedEndpoints: number } | Refusal;
  };
  readonly bridgeRoom: {
    operation(room: string, operation: RoomOperation, ctx?: ProfileExecutionContext): RoomOperationView;
    open(room: string, opts: { quorum: number | null; sequencingTimeout: number; freshnessBound: number }): Done | Refusal;
    admit(room: string, caps: readonly string[], a: { head: HeadFacts; mapping: BridgeMapping; approvers: readonly Approver[]; now: number }): Done | Refusal;
    observeHead(room: string, head: HeadFacts, now: number): Done | Refusal;
    remove(room: string, caps: readonly string[], bridge: string, operationId?: string): { readonly removedEndpoints: number } | Refusal;
    revokeMapping(room: string, caps: readonly string[], bridge: string): Done | Refusal;
    mayExport(room: string, a: { bridge: string; endpoint: string; class: number }): { readonly allowed: boolean; readonly blocked?: string } | Refusal;
    importAuthorOk(room: string, authorKind: number): boolean;
    /** One bridge as the Room holds it: roster entry plus its recorded mapping. */
    view(room: string, bridge: string): BridgeMember | Refusal;
    /** Every bridge the Room can show, in id order, with membership and review target (ADR-0270). */
    list(room: string, ctx?: ProfileExecutionContext): { readonly bridges: readonly BridgeListing[] } | Refusal;
    /** Places a proposed bridge. Grants nothing; returns the review target for this exact offer. */
    propose(room: string, a: { head: HeadFacts; mapping: BridgeMapping; approvers: readonly Approver[]; name: string; externalClaim: string | null }, ctx?: ProfileExecutionContext): { readonly target: string } | Refusal;
    withdrawOffer(room: string, bridge: string): { readonly done: boolean } | Refusal;
    /** Admits the offer the reviewer saw; refuses `stale_target` when the offer changed. */
    admitOffer(room: string, caps: readonly string[], a: { bridge: string; target: string; operationId?: string }, ctx?: ProfileExecutionContext): Done | Refusal;
    removeMember(room: string, caps: readonly string[], a: { bridge: string; target: string; operationId?: string }, ctx?: ProfileExecutionContext): { readonly removedEndpoints: number } | Refusal;
  };
  readonly lanTransfer: {
    openSender(handle: string, a: { blobId: string; digest: string; total: number }): Done | Refusal;
    openReceiver(handle: string, total: number, restoredOffset?: number): Done | Refusal;
    nextChunk(handle: string): { readonly chunk: { readonly offset: number; readonly len: number } | null; readonly paused: boolean } | Refusal;
    accept(handle: string, offset: number, len: number): { readonly acknowledged: number; readonly complete: boolean } | Refusal;
    resumeSender(handle: string, receiverOffset: number): Done | Refusal;
    senderView(handle: string): { readonly confirmed: boolean } | Refusal;
    receiverView(handle: string): { readonly complete: boolean } | Refusal;
    transportAck(handle: string, upTo: number): Done | Refusal;
    /** Only an authenticated receipt confirms delivery. */
    receipt(handle: string, a: { authenticated: boolean; blobId: string; digest: string; length: number }): Done | Refusal;
  };
  /** Sealed WebRTC signalling for an accepted relationship. The pair seed stays inside Core: the host names the
   * conversation, never a key. */
  readonly lanSignal: {
    seal(ctx: ProfileExecutionContext, conversationId: string, a: { kind: "offer" | "answer"; sessionId: string; sdp: string }): { readonly envelope: string } | Refusal;
    open(ctx: ProfileExecutionContext, conversationId: string, envelope: string): { readonly kind: "offer" | "answer"; readonly sessionId: string; readonly sdp: string } | Refusal;
  };
  /** 1:1 message envelopes over an open same-Wi-Fi channel (ADR-0336). The host names the channel's conversation; Core decides
   * what may go and opens what arrives on the ordinary receive path. */
  readonly lanDelivery: {
    /** The sealed envelopes waiting for the contact's current device, oldest first; empty when the choice is off. Reads only. */
    outbound(ctx: ProfileExecutionContext, conversationId: string): { readonly envelopes: readonly { readonly id: number; readonly bytes: string }[] } | Refusal;
    /** One envelope that arrived on the channel. `taken` is false for a wrapper not addressed to this device. */
    inbound(ctx: ProfileExecutionContext, conversationId: string, bytes: Uint8Array): { readonly taken: boolean; readonly step: unknown } | Refusal;
  };
  /** The channel's conversation is supplied by the host. Relationship state and sealing authority stay in Core. */
  readonly lanAsyncKey: {
    /** Issues a fresh capability with an expiry in local POSIX seconds. */
    issue(ctx: ProfileExecutionContext, conversationId: string, expiresAt: number): { readonly capability: string } | Refusal;
    handleFrame(ctx: ProfileExecutionContext, conversationId: string, bytes: Uint8Array): LanAsyncKeyReply;
    retire(ctx: ProfileExecutionContext, conversationId: string): Done;
    /** The requester's side (ADR-0312): a fetch frame for a capability the peer issued. One reply to it is accepted. */
    request(ctx: ProfileExecutionContext, conversationId: string, capability: string):
      { readonly requestId: string; readonly frame: string } | Refusal;
    /** Opens the sealed reply; the bundle comes back only after it verifies against the relationship's pinned state. */
    open(ctx: ProfileExecutionContext, conversationId: string, requestId: string, sealedBundle: string):
      { readonly bundle: string } | Refusal;
    /** Issues a capability and sends it to the contact inside the relationship as in-session kind 21 (ADR-0321 rules 1
     * and 2). `sent` is false when it could not be encrypted to the peer device; the issued entry then just expires. */
    grant(ctx: ProfileExecutionContext, conversationId: string, expiresAt: number):
      { readonly sent: boolean; readonly step: unknown } | Refusal;
    /** A fetch frame for a grant the contact sent (ADR-0321 rule 4). Core picks the earliest-expiring held grant and
     * uses it up; the host never sees the capability. */
    requestHeld(ctx: ProfileExecutionContext, conversationId: string):
      { readonly requestId: string; readonly frame: string } | Refusal;
    /** Opens and verifies the reply, then starts the 1:1 session from it when this device has none (ADR-0321 rule 5).
     * `started` is false when a session already existed: a later bundle never replaces it. */
    openSession(ctx: ProfileExecutionContext, conversationId: string, requestId: string, sealedBundle: string):
      { readonly started: boolean; readonly step: unknown } | Refusal;
    /** Whether this device has no 1:1 session with the contact, so a held grant is worth spending (ADR-0323 rule 3). False
     * for an unknown, inactive, blocked or multi-device relationship. Reads only. */
    needsSession(ctx: ProfileExecutionContext, conversationId: string): { readonly needsSession: boolean } | Refusal;
  };
  /** The per-contact "find each other on the same Wi-Fi" choice and the rendezvous tags. Core holds the choice and the seeds. */
  readonly lanNearby: {
    set(ctx: ProfileExecutionContext, conversationId: string, on: boolean): NearbyState;
    state(ctx: ProfileExecutionContext, conversationId: string): NearbyState;
    advertise(ctx: ProfileExecutionContext): { readonly tags: readonly string[] };
    observe(ctx: ProfileExecutionContext, tag: string): { readonly conversationId: string | null } | Refusal;
  };
  /** Typing hints on a channel that is already open (ADR-0288). Core holds the switches and every timing rule. */
  readonly typing: {
    prefs(ctx: ProfileExecutionContext): TypingPrefs;
    /** Under Maximum Privacy, turning a direction on is first refused `acknowledgement_needed` with a Core-minted single-use
     * `ticket`; the confirm surface sends the same change again with it. The host makes `commit` durable like any other. */
    setPrefs(ctx: ProfileExecutionContext, prefs: TypingPrefs, ticket?: number):
      | { readonly prefs: TypingPrefs; readonly commit: Commit | null }
      | (Refusal & { readonly ticket?: number; readonly commit: null });
    step(ctx: ProfileExecutionContext, conversationId: string, op: TypingOp): TypingStep | Refusal;
  };
  readonly roomSnapshot: {
    export(room: string, kind: RoomSnapshotKind, ctx: ProfileExecutionContext): { readonly snapshot: string } | Refusal;
    import(room: string, kind: RoomSnapshotKind, snapshot: string, ctx: ProfileExecutionContext): Done | Refusal;
  };
  /** What a Room has observed of its services and bridges (ADR-0269). Core verifies every signature; the host only supplies bytes. */
  readonly roomControl: {
    observe(ctx: ProfileExecutionContext, room: string, kind: "service" | "bridge", signedHex: string, reportedApprovers?: readonly Approver[]): { readonly outcome: "accepted" | "duplicate" | "forked" } | Refusal;
    view(ctx: ProfileExecutionContext, room: string): { readonly entries: readonly RoomControlEntry[] };
  };
  readonly spaceBinding: {
    propose(handle: string): Done | Refusal;
    childAccepts(handle: string): LinkState | Refusal;
    unlink(handle: string): LinkState | Refusal;
    createBinding(handle: string, a: { spaceId: string; governance: readonly Approver[]; capabilities: readonly string[]; freshnessBound: number; acceptsSubdelegation: boolean }): Done | Refusal;
    view(handle: string, ctx?: ProfileExecutionContext): LinkState | Refusal;
  };
}

export function createScopeEngines(core: Pick<WasmCore, "call">, inputCtx?: ProfileExecutionContext): ScopeEngines {
  const profile = inputCtx && captureProfileContext(inputCtx.profileId, inputCtx.generation);
  // Core answers are typed by the engine interface each call fills.
  const q = (cmd: Record<string, unknown>): never => core.call(cmd) as never;
  const rs = (room: string, caps: readonly string[], op: Record<string, unknown>, ctx?: ProfileExecutionContext) =>
    q({ cmd: "room_services_do", room, caps, op, ctx: ctx ?? profile });
  const br = (room: string, caps: readonly string[], op: Record<string, unknown>, ctx = profile) => q({ cmd: "bridge_room_do", room, caps, op, ctx });
  const lt = (side: "sender" | "receiver", handle: string, op: Record<string, unknown>) => q({ cmd: "lan_transfer_do", side, handle, op, ctx: profile });
  const sb = (handle: string, op: Record<string, unknown>, ctx = profile) => q({ cmd: "space_binding_do", handle, op, ctx });
  return {
    ...createCommunitiesEngines(core),
    roomServices: {
      operation: (room, operation, ctx) => rs(room, [], { kind: "operation", ...operation }, ctx),
      open: (room, o) => rs(room, [], { kind: "open", ...o }),
      close: (room) => rs(room, [], { kind: "close" }),
      install: (room, caps, a) => rs(room, caps, { kind: "install", ...a }),
      observeHead: (room, head, now) => rs(room, [], { kind: "observe_head", head, now }),
      mustStopSending: (room, service, endpoint) => (rs(room, [], { kind: "must_stop", service, endpoint }) as { mustStopSending: boolean }).mustStopSending,
      mayCommitRemoval: (room, a) => rs(room, [], { kind: "may_commit_removal", ...a }),
      removalCommitted: (room, service, endpoint) => (rs(room, [], { kind: "removal_committed", service, endpoint }) as { applied: boolean }).applied,
      remove: (room, caps, service, operationId) => rs(room, caps, { kind: "remove", service, operationId }),
      view: (room, service) => rs(room, [], { kind: "view", service }),
      list: (room, ctx) => rs(room, [], { kind: "list" }, ctx),
      propose: (room, offer, ctx) => rs(room, [], { kind: "propose", ...offer }, ctx),
      withdrawOffer: (room, service) => rs(room, [], { kind: "withdraw_offer", service }),
      installOffer: (room, caps, a, ctx) => rs(room, caps, { kind: "install_offer", ...a }, ctx),
      removeMember: (room, caps, a, ctx) => rs(room, caps, { kind: "remove_member", ...a }, ctx),
    },
    bridgeRoom: {
      operation: (room, operation, ctx) => br(room, [], { kind: "operation", ...operation }, ctx),
      remove: (room, caps, bridge, operationId) => br(room, caps, { kind: "remove", bridge, operationId }),
      open: (room, o) => br(room, [], { kind: "open", ...o }),
      admit: (room, caps, a) => br(room, caps, { kind: "admit", ...a }),
      observeHead: (room, head, now) => br(room, [], { kind: "observe_head", head, now }),
      revokeMapping: (room, caps, bridge) => br(room, caps, { kind: "revoke_mapping", bridge }),
      mayExport: (room, a) => br(room, [], { kind: "may_export", ...a }),
      view: (room, bridge) => br(room, [], { kind: "view", bridge }),
      list: (room, ctx) => br(room, [], { kind: "list" }, ctx),
      propose: (room, a, ctx) => br(room, [], { kind: "propose", ...a }, ctx),
      withdrawOffer: (room, bridge) => br(room, [], { kind: "withdraw_offer", bridge }),
      admitOffer: (room, caps, a, ctx) => br(room, caps, { kind: "admit_offer", ...a }, ctx),
      removeMember: (room, caps, a, ctx) => br(room, caps, { kind: "remove_member", ...a }, ctx),
      importAuthorOk: (room, authorKind) => (br(room, [], { kind: "import_author_ok", authorKind }) as { allowed: boolean }).allowed,
    },
    typing: {
      prefs: (ctx) => q({ cmd: "typing_prefs", ctx }),
      setPrefs: (ctx, p, ticket) => q({ cmd: "typing_prefs_set", ctx, send: p.send, show: p.show, ...(ticket === undefined ? {} : { ticket }) }),
      step: (ctx, conversationId, op) => q({ cmd: "typing_do", ctx, conversationId, op }),
    },
    roomSnapshot: {
      export: (room, kind, ctx) => q({ cmd: "room_snapshot", room, kind, ctx }),
      import: (room, kind, snapshot, ctx) => q({ cmd: "room_snapshot", room, kind, ctx, snapshot }),
    },
    lanTransfer: {
      openSender: (h, a) => lt("sender", h, { kind: "sender_open", ...a }),
      openReceiver: (h, total, restoredOffset) => lt("receiver", h, { kind: "receiver_open", total, restoredOffset: restoredOffset ?? null }),
      nextChunk: (h) => lt("sender", h, { kind: "next_chunk" }),
      accept: (h, offset, len) => lt("receiver", h, { kind: "accept", offset, len }),
      resumeSender: (h, receiverOffset) => lt("sender", h, { kind: "resume_from", receiverOffset }),
      senderView: (h) => lt("sender", h, { kind: "view" }),
      receiverView: (h) => lt("receiver", h, { kind: "view" }),
      transportAck: (h, upTo) => lt("sender", h, { kind: "transport_ack", upTo }),
      receipt: (h, a) => lt("sender", h, { kind: "receipt", ...a }),
    },
    lanSignal: {
      seal: (ctx, conversationId, a) => q({ cmd: "lan_signal_seal", ctx, conversationId, kind: a.kind, sessionId: a.sessionId, sdp: a.sdp }),
      open: (ctx, conversationId, envelope) => q({ cmd: "lan_signal_open", ctx, conversationId, bytes: envelope }),
    },
    lanDelivery: {
      outbound: (ctx, conversationId) => q({ cmd: "lan_delivery", ctx, conversationId, op: { kind: "outbound" } }),
      inbound: (ctx, conversationId, bytes) => q({ cmd: "lan_delivery", ctx, conversationId, op: { kind: "inbound", bytes: toHex(bytes) } }),
    },
    lanAsyncKey: {
      issue: (ctx, conversationId, expiresAt) => q({ cmd: "lan_async_key", ctx, conversationId, op: { kind: "issue", expiresAt } }),
      handleFrame: (ctx, conversationId, bytes) => q({ cmd: "lan_async_key", ctx, conversationId, op: { kind: "handle", bytes: toHex(bytes) } }),
      retire: (ctx, conversationId) => q({ cmd: "lan_async_key", ctx, conversationId, op: { kind: "retire" } }),
      request: (ctx, conversationId, capability) =>
        q({ cmd: "lan_async_key", ctx, conversationId, op: { kind: "request", capability } }),
      open: (ctx, conversationId, requestId, sealedBundle) =>
        q({ cmd: "lan_async_key", ctx, conversationId, op: { kind: "open", requestId, sealedBundle } }),
      grant: (ctx, conversationId, expiresAt) =>
        q({ cmd: "lan_async_key", ctx, conversationId, op: { kind: "grant", expiresAt } }),
      requestHeld: (ctx, conversationId) =>
        q({ cmd: "lan_async_key", ctx, conversationId, op: { kind: "request_held" } }),
      openSession: (ctx, conversationId, requestId, sealedBundle) =>
        q({ cmd: "lan_async_key", ctx, conversationId, op: { kind: "open_session", requestId, sealedBundle } }),
      needsSession: (ctx, conversationId) => q({ cmd: "lan_async_key", ctx, conversationId, op: { kind: "needs_session" } }),
    },
    lanNearby: {
      set: (ctx, conversationId, on) => q({ cmd: "lan_nearby_set", ctx, conversationId, on }),
      state: (ctx, conversationId) => q({ cmd: "lan_nearby_state", ctx, conversationId }),
      advertise: (ctx) => q({ cmd: "lan_advertise", ctx }),
      observe: (ctx, tag) => q({ cmd: "lan_observe", ctx, tag }),
    },
    roomControl: {
      observe: (ctx, room, kind, signedHex, reportedApprovers) => q({ cmd: "room_control_observe", ctx, room, kind, signed: signedHex, approvers: reportedApprovers ?? [] }),
      view: (ctx, room) => q({ cmd: "room_control_view", ctx, room }),
    },
    spaceBinding: {
      propose: (h) => sb(h, { kind: "propose" }),
      childAccepts: (h) => sb(h, { kind: "child_accepts" }),
      unlink: (h) => sb(h, { kind: "unlink" }),
      createBinding: (h, a) => sb(h, { kind: "create_binding", ...a }),
      view: (h, ctx) => sb(h, { kind: "view" }, ctx),
    },
  };
}

export { createPluginEngines } from "./plugins";
export type {
  PluginAccountAction, PluginCapability, PluginEgressFacts, PluginEngines, PluginErrorCodes, PluginHostConfig, PluginRefusal, PluginRegistry,
  PluginUiNode, PluginUint, PluginComponentInput, PluginComponentNotice, PluginComponentRecord, PluginSignerRole,
} from "./plugins";

export { createPortabilityEngine } from "./portability";
export type {
  PortabilityRefusalClass, PortabilityErrorCodes, PortabilityRefusal, PortabilityAnswer, PortabilityUint,
  PortabilityInspection, PortabilityControlVersion, PortabilityVerdict, PortabilityObjectStatus,
  PortabilityProvenance, PortabilityImportView, PortabilityItem, PortabilityCandidate,
  PortabilitySelection, PortabilityManifestMeta, PortabilityExportInput, PortabilityExclusion,
  PortabilityReport, PortabilityExportPlan, PortabilityExport, PortabilityReadableConversation,
  PortabilityReadableExport, PortabilityRehydrateItem, PortabilityRehydrateContext,
  PortabilityRehydratePlan, PortabilityEngine, PortabilityKdf, PortabilityProtection, PortabilityKey,
  PortabilityProtectPlan, PortabilityProtect,
} from "./portability";

export { createCommunitiesEngines } from "./communities";
export type {
  AdmissionPlace, AdmissionTerms, AdmissionUses, CommunitiesEngines, DirectoryEntry, DirectoryKind,
  PublicationHead, PublicationView, ScopedControlHead, ScopedPublicationPost, SpaceHead, SpaceView,
} from "./communities";
