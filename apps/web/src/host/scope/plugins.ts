// SPDX-License-Identifier: MPL-2.0
// Engineering-only host for one plugin's settings screen (ADR-0268). Core verifies the publisher's control chain and
// decides every update; this host only keeps the user's choices and turns Core's answers into the screen's view.
// The plugin frame runtime is not built yet, so nothing here runs plugin code, renders a plugin tree or sends for it.
import { captureProfileContext, type ProfileExecutionContext, type ProfileId } from "@om/platform-api";
import type { PluginControlFacts, PluginEngines, PluginRefusal, PluginReleaseFacts } from "../../../../../packages/om-core-wasm/src/plugins";
import {
  pluginErrorCode, type PluginAction, type PluginActionKind, type PluginCapability, type PluginErrorCode, type PluginIntent,
  type PluginOutcome, type PluginPermissionView, type PluginReleaseReview, type PluginReleaseView, type PluginSettingsView,
  type PluginsService,
} from "../../../../../packages/om-ui/src/plugins/plugins";

/** What the host verified about one plugin it offers: where it came from, and the publisher signatures it checked. */
export interface PluginOffer {
  /** Hex, 32 bytes. */
  readonly pluginId: string;
  readonly name: string;
  readonly publisher: string;
  /** Hex, 32 bytes: the control hash of the genesis state this host trusts for the plugin. */
  readonly anchor: string;
  /** Hex: the newest PluginControlState body the host has. */
  readonly control: string;
  /** Hex publisher-key signer ids whose signatures over `control` the host verified. */
  readonly approvers: readonly string[];
  /** Origins the release's manifest asks to reach, as the host decoded them. */
  readonly origins: readonly string[];
}

export type PluginSource = (ctx: ProfileExecutionContext) => PluginOffer | null;

/** The user's installation of one plugin, kept by the host in profile-private storage. */
export interface PluginRecord {
  readonly pluginId: string;
  /** The release sequence the user installed or last updated to, as a decimal string. */
  readonly acceptedSeq: string;
  /** Hex: the newest control state Core accepted for this plugin. Reopened with `chain.resume` after a restart. */
  readonly control: string;
  /** Capabilities the user approved and that are still within the installed release's ceiling. */
  readonly granted: readonly PluginCapability[];
}

export interface PluginStore {
  load(profileId: ProfileId, pluginId: string): Promise<PluginRecord | null>;
  save(profileId: ProfileId, record: PluginRecord): Promise<void>;
  remove(profileId: ProfileId, pluginId: string): Promise<void>;
}

export interface PluginsServiceOptions {
  readonly ctx: ProfileExecutionContext;
  readonly engines: Pick<PluginEngines, "registry" | "describe" | "chain">;
  readonly source: PluginSource;
  readonly store: PluginStore;
  /** Whether this runtime can give a plugin frame its own process. Without it, content capabilities stay off. */
  readonly siteIsolation: boolean;
}

/** Capabilities that read conversation content. ADR-0266 refuses them without site isolation. */
const contentCapabilities: ReadonlySet<PluginCapability> = new Set([
  "content.read_selected", "content.read_current_conversation", "content.search_local_scope", "content.read_attachment_selected",
]);
const knownCodes: ReadonlySet<number> = new Set(Object.values(pluginErrorCode));
const committed = { kind: "Committed" } as const;
const rejected = (code: PluginErrorCode): PluginOutcome => ({ kind: "Rejected", code });
const approvalRequired: PluginPermissionView = { kind: "disabled", reason: "approval_required" };
const granted: PluginPermissionView = { kind: "granted" };

function refused(answer: object): answer is PluginRefusal {
  return "refused" in answer;
}

function codeOf(refusal: PluginRefusal): PluginErrorCode {
  return knownCodes.has(refusal.code) ? refusal.code as PluginErrorCode : pluginErrorCode.hostPolicyDenied;
}

const ready = <Kind extends PluginActionKind>(kind: Kind, target: string): PluginAction<Kind> => ({
  availability: "ready", intent: { kind, target },
});

/** The newest release the publisher has not revoked. */
function newest(facts: Pick<PluginControlFacts, "releases">): PluginReleaseFacts | undefined {
  return facts.releases.filter((r) => !r.revoked).reduce<PluginReleaseFacts | undefined>(
    (best, r) => best === undefined || BigInt(r.seq) > BigInt(best.seq) ? r : best, undefined);
}

export function pluginHandle(profileId: ProfileId, pluginId: string): string {
  return JSON.stringify([profileId, pluginId]);
}

export function createPluginsService({ ctx: inputCtx, engines, source, store, siteIsolation }: PluginsServiceOptions): PluginsService {
  const ctx = captureProfileContext(inputCtx.profileId, inputCtx.generation);
  let outcome: PluginOutcome | null = null;
  const open = new Set<string>();
  let names: ReadonlyMap<number, PluginCapability> | undefined;

  function capabilityNames(ids: readonly number[]): PluginCapability[] {
    names ??= new Map(engines.registry().capabilities.map(({ id, name }) => [id, name as PluginCapability]));
    return ids.flatMap((id) => {
      const name = names?.get(id);
      return name === undefined ? [] : [name];
    });
  }

  function releaseView(r: PluginReleaseFacts): PluginReleaseView {
    return { id: r.id, seq: Number(r.seq), label: r.label, requested: capabilityNames(r.requested) };
  }

  /** Reopens the accepted chain after a restart. Core still checks the head against the trusted anchor. */
  function resume(offer: PluginOffer, record: PluginRecord): PluginRefusal | null {
    const handle = pluginHandle(ctx.profileId, offer.pluginId);
    if (open.has(handle)) return null;
    const answer = engines.chain.resume(handle, offer.anchor, record.control);
    if (refused(answer) && answer.refused !== "host_policy_denied") return answer;
    open.add(handle);
    return null;
  }

  /** Offers the publisher's newer control state to Core. Accepting it records the publisher's releases and
   * revocations; it does not move the user to a new release. */
  async function follow(offer: PluginOffer, record: PluginRecord): Promise<PluginRecord> {
    if (offer.control === record.control) return record;
    const answer = engines.chain.approve(pluginHandle(ctx.profileId, offer.pluginId), offer.control, offer.approvers);
    if (refused(answer) || answer.outcome !== "accepted") return record;
    const next = { ...record, control: offer.control };
    await store.save(ctx.profileId, next);
    return next;
  }

  async function read(): Promise<{
    readonly view: PluginSettingsView;
    readonly offer: PluginOffer | null;
    readonly record: PluginRecord | null;
    readonly installTarget: string | null;
    readonly updateTarget: string | null;
  }> {
    const offer = source(ctx);
    if (offer === null) throw new Error("no plugin offered");
    const base = { name: offer.name, publisher: offer.publisher, send: null, outcome };
    let record = await store.load(ctx.profileId, offer.pluginId);
    if (record === null) {
      const facts = engines.describe(offer.control);
      const release = refused(facts) || facts.pluginId !== offer.pluginId ? undefined : newest(facts);
      if (release === undefined || refused(facts)) {
        return { view: { ...base, installation: null, releaseReview: null }, offer, record, installTarget: null, updateTarget: null };
      }
      const view = releaseView(release);
      const installTarget = `${facts.hash}:${release.seq}`;
      const releaseReview: PluginReleaseReview = {
        kind: "install", release: view, requestedOrigins: offer.origins,
        permissions: Object.fromEntries(view.requested.map((cap) => [cap, approvalRequired])),
        action: ready("install", installTarget),
      };
      return { view: { ...base, installation: null, releaseReview }, offer, record, installTarget, updateTarget: null };
    }
    const problem = resume(offer, record);
    if (problem !== null) throw new Error(`plugin chain refused: ${problem.refused}`);
    record = await follow(offer, record);
    const head = engines.chain.view(pluginHandle(ctx.profileId, offer.pluginId));
    if (refused(head) || head.head === null) throw new Error("plugin chain unavailable");
    const installed = head.head.releases.find((r) => r.seq === record.acceptedSeq);
    if (installed === undefined) throw new Error("installed release missing from the accepted chain");
    const release = releaseView(installed);
    const permissionOf = (cap: PluginCapability): PluginPermissionView =>
      !siteIsolation && contentCapabilities.has(cap) ? { kind: "disabled", reason: pluginErrorCode.hostPolicyDenied }
        : record.granted.includes(cap) ? granted : approvalRequired;
    const needsIsolation = release.requested.some((cap) => contentCapabilities.has(cap));
    const runtime = installed.revoked ? { kind: "revoked" } as const
      : needsIsolation && !siteIsolation ? { kind: "isolation_unavailable" } as const
      : { kind: "active", taint: null, settings: null } as const;
    const installation = {
      release, runtime, requestedOrigins: offer.origins, grantReviews: [],
      permissions: Object.fromEntries(release.requested.map((cap) => [cap, permissionOf(cap)])),
      actions: [
        ...(record.granted.length > 0 ? [ready("revoke", `${offer.pluginId}:grants`)] : []),
        ready("remove", `${offer.pluginId}:installation`),
      ],
    };
    let releaseReview: PluginReleaseReview | null = null;
    let updateTarget: string | null = null;
    const candidate = newest(head.head);
    if (candidate !== undefined && BigInt(candidate.seq) > BigInt(record.acceptedSeq)) {
      const carry = engines.chain.updateDecision(
        pluginHandle(ctx.profileId, offer.pluginId), BigInt(candidate.seq), BigInt(record.acceptedSeq));
      if (!refused(carry)) {
        const view = releaseView(candidate);
        const ceiling = capabilityNames(carry.ceiling);
        const disabled = capabilityNames(carry.disabledUntilGranted);
        updateTarget = `${head.head.hash}:${candidate.seq}`;
        releaseReview = {
          kind: "update", release: view, requestedOrigins: offer.origins,
          carry: { ceiling, disabledUntilGranted: disabled },
          permissions: Object.fromEntries(view.requested.map((cap) => [cap,
            disabled.includes(cap) || !record.granted.includes(cap) ? approvalRequired : permissionOf(cap)])),
          action: ready("update", updateTarget),
        };
      }
    }
    return { view: { ...base, installation, releaseReview }, offer, record, installTarget: null, updateTarget };
  }

  async function install(offer: PluginOffer, target: string): Promise<PluginOutcome> {
    const seq = target.slice(target.indexOf(":") + 1);
    const handle = pluginHandle(ctx.profileId, offer.pluginId);
    const answer = engines.chain.genesis(handle, offer.pluginId, offer.anchor, offer.control, offer.approvers);
    if (refused(answer)) return rejected(codeOf(answer));
    open.add(handle);
    const head = engines.chain.view(handle);
    const release = refused(head) ? undefined : head.head?.releases.find((r) => r.seq === seq && !r.revoked);
    if (release === undefined) {
      engines.chain.close(handle);
      open.delete(handle);
      return rejected(pluginErrorCode.releaseNotAuthorized);
    }
    // The user approved the install review, which listed exactly these capabilities.
    await store.save(ctx.profileId, {
      pluginId: offer.pluginId, acceptedSeq: seq, control: offer.control, granted: capabilityNames(release.requested),
    });
    return committed;
  }

  async function update(offer: PluginOffer, record: PluginRecord, target: string): Promise<PluginOutcome> {
    const seq = target.slice(target.indexOf(":") + 1);
    const carry = engines.chain.updateDecision(
      pluginHandle(ctx.profileId, offer.pluginId), BigInt(seq), BigInt(record.acceptedSeq));
    if (refused(carry)) return rejected(codeOf(carry));
    // Carried grants stay only within the old release's ceiling; anything new waits for its own grant.
    const ceiling = capabilityNames(carry.ceiling);
    const disabled = capabilityNames(carry.disabledUntilGranted);
    await store.save(ctx.profileId, {
      ...record, acceptedSeq: seq, granted: record.granted.filter((cap) => ceiling.includes(cap) && !disabled.includes(cap)),
    });
    return committed;
  }

  async function change(intent: PluginIntent): Promise<PluginSettingsView> {
    const { offer, record, installTarget, updateTarget } = await read();
    if (offer === null) throw new Error("no plugin offered");
    if (intent.kind === "install") {
      outcome = record === null && intent.target === installTarget ? await install(offer, intent.target)
        : rejected(pluginErrorCode.releaseNotAuthorized);
    } else if (intent.kind === "update") {
      outcome = record !== null && intent.target === updateTarget ? await update(offer, record, intent.target)
        : rejected(pluginErrorCode.releaseNotAuthorized);
    } else if (intent.kind === "revoke" && record !== null && intent.target === `${offer.pluginId}:grants`) {
      await store.save(ctx.profileId, { ...record, granted: [] });
      outcome = committed;
    } else if (intent.kind === "remove" && record !== null && intent.target === `${offer.pluginId}:installation`) {
      const handle = pluginHandle(ctx.profileId, offer.pluginId);
      engines.chain.close(handle);
      open.delete(handle);
      await store.remove(ctx.profileId, offer.pluginId);
      outcome = committed;
    } else {
      // Grant reviews, sends and plugin UI need the frame runtime, which this host does not have yet.
      outcome = rejected(pluginErrorCode.hostPolicyDenied);
    }
    return (await read()).view;
  }

  return {
    state: async () => (await read()).view,
    change,
  };
}
