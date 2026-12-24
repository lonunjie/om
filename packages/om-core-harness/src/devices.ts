// DEV/TEST ONLY device, device-link and recovery simulation for the harness. It imitates Core outcomes so the UI can be
// tested; it is not an AccountControlState implementation and enforces none of its cryptography.
// Device linking follows deviation D24 (docs/reports/2026-10-28-relay-status.md): the EXISTING control device offers
// (`OfferDeviceLink`) and later approves; the NEW device asks (`RequestDeviceLink`) and only waits.
import { asDeviceId, parseDeviceLink } from "@om/platform-api";
import type {
  AccountControlStateCode, CoreIntent, DeviceActionCode, DeviceCautionCode, DeviceId, DeviceNoticeView, DeviceRole, DeviceStateCode,
  DeviceNoticeState, DeviceSummary, DevicesView, LastSeenClass, LinkOfferState, LinkOfferView, LinkRequestView, OperationId, OutcomeClass, ProfileId,
  RecoveryCustodianCode, RecoveryPolicyState, RecoveryRequestView, RecoveryScope, RecoveryStatusView, RejectReason, TerminalOutcome,
} from "@om/platform-api";

export interface SeedDevice {
  readonly id: string;
  readonly label: string;
  readonly role: DeviceRole;
  readonly state?: DeviceStateCode;
  readonly current?: boolean;
  readonly enrolledAt?: number;
  readonly lastSeen?: LastSeenClass;
  /** `false` marks a device that cannot share device history (another implementation). Default true. */
  readonly historySync?: boolean;
  /** A notice about a newly linked device is owed to it and not yet acknowledged (ADR-0193): `owed`, `held` or `not_set_up`. Default told. */
  readonly notice?: "owed" | "held" | "not_set_up";
  readonly lastAttemptAt?: number;
}
export interface SeedIncomingRecovery {
  readonly requestId: string;
  readonly scope: RecoveryScope;
  readonly custodian: RecoveryCustodianCode;
  readonly startedAt?: number;
  readonly activatesAt?: number | null;
}
export interface SeedRecovery {
  readonly policy?: RecoveryPolicyState;
  readonly custodians?: readonly RecoveryCustodianCode[];
  readonly scopes?: readonly RecoveryScope[];
  readonly activationDelayMs?: number;
  readonly recoveryKeySaved?: boolean;
  /** How far the saved record is (default: ready). */
  readonly record?: NonNullable<RecoveryStatusView["record"]>;
  readonly reconnectionLimited?: boolean;
  readonly incoming?: readonly SeedIncomingRecovery[];
}
export interface SeedDevices {
  /** Default: one current control device. */
  readonly devices?: readonly SeedDevice[];
  readonly controlState?: AccountControlStateCode;
  /** Simulates a Hardened profile: approving a link needs a second device (PendingAuthorization). */
  readonly linkNeedsAuthorization?: boolean;
  readonly recovery?: SeedRecovery;
}

/** What one intent would do. The harness decides when (and whether) `commit` runs: faults can defer or replace it. */
export type Staged =
  | { readonly kind: "rejected"; readonly reason: RejectReason }
  | {
    readonly kind: "effect";
    readonly outcome: OutcomeClass;
    readonly commit: () => void;
    /** Present when `outcome` is PendingAuthorization: finalizes or rolls back once authorization resolves. */
    readonly onAuthorize?: (o: TerminalOutcome) => void;
  };

interface DeviceRec { id: DeviceId; label: string; role: DeviceRole; state: DeviceStateCode; current: boolean; enrolledAt: number; lastSeen: LastSeenClass; historySync: boolean; notice: DeviceNoticeState; lastAttemptAt: number | undefined }
interface RequestRec { view: LinkRequestView; token: string }
/** `owner` is the offering (existing) device's profile, or `null` for an offer made by a device outside every seeded profile. */
interface OfferRec { owner: ProfileId | null; operationId: OperationId | null; link: string; code: string; expiresAt: number; state: LinkOfferState; request: RequestRec | null; joiner: ProfileId | null }
type RecoveryRec = { -readonly [K in keyof RecoveryRequestView]: RecoveryRequestView[K] };
interface AccountSim {
  devices: Map<DeviceId, DeviceRec>;
  controlState: AccountControlStateCode;
  linkNeedsAuthorization: boolean;
  strict: boolean;
  requests: Map<string, RequestRec>;
  notices: DeviceNoticeView[];
  policy: RecoveryPolicyState;
  custodians: readonly RecoveryCustodianCode[];
  scopes: readonly RecoveryScope[];
  delayMs: number;
  keySaved: boolean;
  /** Absent, as in Core, where the account was given no recovery setup of its own. */
  record: RecoveryStatusView["record"];
  reconnectionLimited: boolean;
  recoveries: Map<string, RecoveryRec>;
}

const LINK_TTL_MS = 10 * 60 * 1000;
const DEFAULT_DELAY_MS = 72 * 60 * 60 * 1000;
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
const random = (alphabet: string, n: number): string =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(n)), (b) => alphabet.charAt(b % alphabet.length)).join("");
const fakeCode = (): string => { const d = random("0123456789", 6); return `${d.slice(0, 3)} ${d.slice(3)}`; };

export function createDeviceSim(clock: () => number) {
  const accounts = new Map<ProfileId, AccountSim>();
  const offers = new Map<string, OfferRec>(); // by token; offers travel between accounts out of band (QR/link)
  let seq = 0;
  /** The asking (new) device's own view of its request, by profile; an outside new device has none. */
  const joins = new Map<ProfileId, { token: string; view: LinkRequestView }>();
  /** Profiles whose views changed during the last staged commit (besides the dispatching one). */
  const touched = new Set<ProfileId>();

  function account(profileId: ProfileId): AccountSim {
    const a = accounts.get(profileId);
    if (!a) throw new Error("device sim: unknown profile");
    return a;
  }

  function seed(profileId: ProfileId, s: SeedDevices = {}): void {
    const now = clock();
    const devices = new Map<DeviceId, DeviceRec>();
    for (const d of s.devices ?? [{ id: `${profileId}-this`, label: "This browser", role: "control" as const, current: true }]) {
      const id = asDeviceId(d.id);
      devices.set(id, {
        id, label: d.label, role: d.role, state: d.state ?? "active", current: d.current ?? false, enrolledAt: d.enrolledAt ?? now,
        lastSeen: d.lastSeen ?? (d.current ? "now" : "recent"), historySync: d.historySync ?? true,
        notice: d.notice ?? "told", lastAttemptAt: d.lastAttemptAt,
      });
    }
    const r = s.recovery ?? {};
    const delayMs = r.activationDelayMs ?? DEFAULT_DELAY_MS;
    const recoveries = new Map<string, RecoveryRec>();
    for (const i of r.incoming ?? []) {
      const startedAt = i.startedAt ?? now;
      recoveries.set(i.requestId, {
        requestId: i.requestId, operationId: null, direction: "incoming", scope: i.scope, custodian: i.custodian, startedAt,
        activatesAt: i.activatesAt === undefined ? startedAt + delayMs : i.activatesAt, state: "waiting", canStop: true,
      });
    }
    accounts.set(profileId, {
      devices, controlState: s.controlState ?? "normal", linkNeedsAuthorization: s.linkNeedsAuthorization ?? false, strict: false, requests: new Map(), notices: [],
      policy: r.policy ?? "on", custodians: r.custodians ?? ["recovery_key"], scopes: r.scopes ?? ["identity", "history", "provider"], delayMs,
      keySaved: r.recoveryKeySaved ?? true, record: r.record ?? (s.recovery === undefined ? undefined : "ready"), reconnectionLimited: r.reconnectionLimited ?? false, recoveries,
    });
  }

  const current = (a: AccountSim): DeviceRec | undefined => [...a.devices.values()].find((d) => d.current);
  const currentIsActiveController = (a: AccountSim): boolean => { const c = current(a); return c?.role === "control" && c.state === "active"; };

  /** Imitates Core's allowed-action rules (ACCOUNT_CONTINUITY_AND_CONTROL.md §4.1, §9, §13) for display. */
  function actionsFor(a: AccountSim, d: DeviceRec): { actions: DeviceActionCode[]; cautions: DeviceCautionCode[] } {
    const cautions: DeviceCautionCode[] = [];
    if (d.lastSeen === "long_ago") cautions.push("long_idle");
    if (!d.historySync) cautions.push("history_sync_unavailable");
    if (a.controlState !== "normal" || d.current || !currentIsActiveController(a) || d.state === "revoked" || d.state === "revocation_pending") return { actions: [], cautions };
    if (d.role === "messaging") return { actions: d.state === "active" ? ["revoke"] : [], cautions };
    const controllers = [...a.devices.values()].filter((x) => x.role === "control" && x.state !== "revoked");
    const voting = controllers.filter((x) => x.state === "active").length;
    const majority = Math.floor(controllers.length / 2) + 1;
    if (d.state === "quarantined") return { actions: ["revoke"], cautions };
    const actions: DeviceActionCode[] = [];
    if (voting - 1 <= 0) cautions.push("last_voting_controller");
    else if (voting - 1 < majority) cautions.push("suspend_would_freeze");
    else actions.push("suspend");
    if (voting - 1 > 0) actions.push("revoke");
    return { actions, cautions };
  }

  function summary(a: AccountSim, d: DeviceRec): DeviceSummary {
    const { actions, cautions } = actionsFor(a, d);
    if (d.notice === "owed" && currentIsActiveController(a) && !d.current && d.state !== "revoked") actions.push("retry_notice");
    return {
      id: d.id, label: d.label, role: d.role, state: d.state, isCurrent: d.current, enrolledAt: d.enrolledAt, lastSeen: d.lastSeen, actions, cautions,
      noticeState: d.state === "revoked" ? "told" : d.notice, ...(d.lastAttemptAt === undefined ? {} : { lastAttemptAt: d.lastAttemptAt }),
    };
  }

  function expireIfDue(r: RequestRec): void {
    if (r.view.state === "awaiting_approval" && clock() > r.view.expiresAt) r.view = { ...r.view, state: "expired" };
  }

  const queries = {
    devices(profileId: ProfileId): DevicesView {
      const a = account(profileId);
      for (const r of a.requests.values()) expireIfDue(r);
      const controllers = [...a.devices.values()].filter((x) => x.role === "control" && x.state !== "revoked");
      return {
        // A stand-in account id (Core's is the hash of the genesis state); this device may close alone when it is the only controller (ADR-0294).
        accountId: Array.from(profileId, (ch) => ch.charCodeAt(0).toString(16).padStart(2, "0")).join("").padEnd(64, "0").slice(0, 64),
        canCloseIdentity: a.controlState === "normal" && currentIsActiveController(a) && controllers.length === 1,
        controlState: a.controlState,
        devices: [...a.devices.values()].map((d) => summary(a, d)),
        linkRequests: [...a.requests.values()].map((r) => r.view),
        notices: [...a.notices],
        strictNotice: a.strict,
      };
    },
    /** The existing device's request (its operation id is the OFFER's, as in Core) or the new device's own. */
    linkRequest(profileId: ProfileId, operationId: OperationId): LinkRequestView | null {
      const j = joins.get(profileId);
      if (j?.view.operationId === operationId) {
        if (j.view.state === "awaiting_approval" && clock() > j.view.expiresAt) j.view = { ...j.view, state: "expired" };
        return j.view;
      }
      const a = accounts.get(profileId);
      const r = a === undefined ? undefined : [...a.requests.values()].find((x) => x.view.operationId === operationId);
      if (!r) return null;
      expireIfDue(r);
      return r.view;
    },
    linkOffer(profileId: ProfileId, operationId: OperationId): LinkOfferView | null {
      const o = [...offers.values()].find((x) => x.owner === profileId && x.operationId === operationId);
      if (!o) return null;
      const state = (o.state === "waiting_for_scan" || o.state === "awaiting_approval") && clock() > o.expiresAt ? "expired" : o.state;
      return { operationId, link: o.link, expiresAt: o.expiresAt, verificationCode: state === "waiting_for_scan" ? null : o.code, state };
    },
    recovery(profileId: ProfileId): RecoveryStatusView {
      const a = account(profileId);
      const canVeto = currentIsActiveController(a);
      return {
        policy: a.policy,
        custodians: a.custodians.map((code) => ({ code, distributionBound: code === "synced_passkey" })),
        scopes: a.scopes,
        activationDelayMs: a.delayMs,
        recoveryKeySaved: a.keySaved,
        ...(a.record === undefined ? {} : { record: a.record }),
        ...(a.reconnectionLimited ? { reconnectionLimited: true } : {}),
        requests: [...a.recoveries.values()].map((r) => ({ ...r, canStop: r.state === "waiting" && (r.direction === "outgoing" || canVeto) })),
      };
    },
  };

  function newOffer(owner: ProfileId | null, operationId: OperationId | null): OfferRec {
    const token = random(B64URL, 22);
    const o: OfferRec = { owner, operationId, link: `om:link/${token}`, code: fakeCode(), expiresAt: clock() + LINK_TTL_MS, state: "waiting_for_scan", request: null, joiner: null };
    offers.set(token, o);
    return o;
  }
  const touch = (o: OfferRec): void => { if (o.owner !== null) touched.add(o.owner); if (o.joiner !== null) touched.add(o.joiner); };
  const offerOf = (r: RequestRec): OfferRec | undefined => offers.get(r.token);
  /** The new device's own view follows the offer's state. */
  function syncJoin(o: OfferRec): void {
    const j = o.joiner === null ? undefined : joins.get(o.joiner);
    if (!j) return;
    const state: LinkRequestView["state"] = o.state === "linked" ? "approved" : o.state === "rejected" ? "rejected" : o.state === "expired" ? "expired" : "awaiting_approval";
    j.view = { ...j.view, state };
    touch(o);
  }

  function link(a: AccountSim, r: RequestRec): void {
    const id = asDeviceId(`dev-${String(++seq)}`);
    const at = clock();
    a.devices.set(id, { id, label: r.view.deviceLabel, role: "messaging", state: "active", current: false, enrolledAt: at, lastSeen: "now", historySync: true, notice: "told", lastAttemptAt: undefined });
    // R-166: every enrollment is announced on the account's devices; there is no path that skips this notice.
    a.notices.push({ code: "device_linked", deviceId: id, label: r.view.deviceLabel, at });
    r.view = { ...r.view, state: "approved" };
    const o = offerOf(r);
    if (o) { o.state = "linked"; syncJoin(o); touch(o); }
  }

  const rejected = (reason: RejectReason): Staged => ({ kind: "rejected", reason });
  const effect = (outcome: OutcomeClass, commit: () => void, onAuthorize?: (o: TerminalOutcome) => void): Staged =>
    onAuthorize ? { kind: "effect", outcome, commit, onAuthorize } : { kind: "effect", outcome, commit };

  /** Returns `null` for intents this module does not own. */
  function stage(profileId: ProfileId, intent: CoreIntent): Staged | null {
    const a = accounts.get(profileId);
    if (!a) return null;
    switch (intent.kind) {
      case "OfferDeviceLink":
        // Only an active control device of the account offers; anything else would end at a screen that cannot finish.
        if (!currentIsActiveController(a)) return rejected("unauthorized");
        if (a.controlState !== "normal") return rejected("policy_denied");
        return effect({ kind: "Committed" }, () => { newOffer(profileId, intent.operationId); });
      case "RequestDeviceLink": {
        const parsed = parseDeviceLink(intent.link);
        if (!parsed.ok) return rejected("invalid");
        const o = offers.get(parsed.token);
        if (!o) return rejected("not_found");
        if (o.owner === profileId) return rejected("invalid"); // a device cannot link itself
        if (joins.has(profileId)) return rejected("conflict"); // one request per empty profile
        if (clock() > o.expiresAt) return rejected("expired");
        if (o.state !== "waiting_for_scan") return rejected("conflict"); // one offer, one device
        return effect({ kind: "Committed" }, () => {
          const requestId = `lr-${String(++seq)}`;
          const view: LinkRequestView = { requestId, operationId: intent.operationId, deviceLabel: "New device", verificationCode: o.code, expiresAt: o.expiresAt, state: "awaiting_approval", sharesBeacon: intent.admissionHash !== undefined };
          joins.set(profileId, { token: parsed.token, view });
          o.joiner = profileId;
          o.state = "awaiting_approval";
          const owner = o.owner === null ? undefined : accounts.get(o.owner);
          if (owner && o.operationId !== null) {
            // As in Core, the existing device's request carries the OFFER's operation id.
            const rec: RequestRec = { token: parsed.token, view: { ...view, operationId: o.operationId } };
            owner.requests.set(requestId, rec);
            o.request = rec;
          }
          touch(o);
        });
      }
      case "ApproveDeviceLink": {
        const r = a.requests.get(intent.requestId);
        if (!r) return rejected("not_found");
        expireIfDue(r);
        if (r.view.state === "expired") return rejected("expired");
        if (r.view.state !== "awaiting_approval") return rejected("conflict");
        if (!currentIsActiveController(a)) return rejected("unauthorized");
        if (a.linkNeedsAuthorization) {
          return effect({ kind: "PendingAuthorization" }, () => { r.view = { ...r.view, state: "pending_authorization" }; }, (o) => {
            if (o.kind === "Committed") link(a, r);
            else { r.view = { ...r.view, state: "rejected" }; const off = offerOf(r); if (off) { off.state = "rejected"; syncJoin(off); touch(off); } }
          });
        }
        return effect({ kind: "Committed" }, () => { link(a, r); });
      }
      case "RetryDeviceNotice": {
        const d = a.devices.get(intent.deviceId);
        if (!d || d.notice === "told") return rejected("not_found");
        return effect({ kind: "Committed" }, () => { d.lastAttemptAt = clock(); });
      }
      case "RetryRecoveryRecord": return effect({ kind: "Committed" }, () => { a.record = "ready"; });
      case "SetStrictDeviceNotice": return effect({ kind: "Committed" }, () => { a.strict = intent.enabled; });
      case "RejectDeviceLink": {
        const r = a.requests.get(intent.requestId);
        if (!r) return rejected("not_found");
        if (r.view.state !== "awaiting_approval") return rejected("conflict");
        return effect({ kind: "Committed" }, () => {
          r.view = { ...r.view, state: "rejected" };
          const o = offerOf(r);
          if (o) { o.state = "rejected"; syncJoin(o); touch(o); }
        });
      }
      case "SuspendDevice": {
        const d = a.devices.get(intent.deviceId);
        if (!d) return rejected("not_found");
        if (!actionsFor(a, d).actions.includes("suspend")) return rejected("policy_denied");
        return effect({ kind: "Committed" }, () => { d.state = "quarantined"; });
      }
      case "RevokeDevice": {
        const d = a.devices.get(intent.deviceId);
        if (!d) return rejected("not_found");
        if (!actionsFor(a, d).actions.includes("revoke")) return rejected("policy_denied");
        if (d.role === "messaging") return effect({ kind: "Committed" }, () => { d.state = "revoked"; });
        const before = d.state;
        // Revoking a controller needs the parent-state majority: one device alone leaves it pending.
        return effect({ kind: "PendingAuthorization" }, () => { d.state = "revocation_pending"; }, (o) => { d.state = o.kind === "Committed" ? "revoked" : before; });
      }
      case "StartRecovery": {
        if (a.policy === "off_explicit") return rejected("unsupported");
        if (!a.scopes.includes(intent.scope)) return rejected("unsupported");
        if (!a.custodians.includes(intent.custodian)) return rejected("not_found");
        if ([...a.recoveries.values()].some((r) => r.direction === "outgoing" && r.scope === intent.scope && r.state === "waiting")) return rejected("conflict");
        const requestId = `rr-${String(++seq)}`;
        const now = clock();
        const rec: RecoveryRec = {
          requestId, operationId: intent.operationId, direction: "outgoing", scope: intent.scope, custodian: intent.custodian, startedAt: now,
          activatesAt: intent.scope === "identity" ? now + a.delayMs : null, state: intent.scope === "identity" ? "waiting" : "completed", canStop: false,
        };
        const commit = (): void => { a.recoveries.set(requestId, rec); };
        // Identity recovery waits out the activation delay (or a controller co-signature); the others confer no authority.
        if (intent.scope !== "identity") return effect({ kind: "Committed" }, commit);
        return effect({ kind: "PendingAuthorization" }, commit, (o) => { if (rec.state === "waiting") rec.state = o.kind === "Committed" ? "completed" : "cancelled"; });
      }
      case "VetoRecovery": {
        const r = a.recoveries.get(intent.requestId);
        if (!r) return rejected("not_found");
        if (r.state !== "waiting") return rejected("conflict");
        if (r.direction === "incoming" && !currentIsActiveController(a)) return rejected("unauthorized");
        return effect({ kind: "Committed" }, () => { r.state = r.direction === "incoming" ? "vetoed" : "cancelled"; });
      }
      case "ConfirmRecovery": {
        // "That was me": a live controller co-signs, which completes an incoming recovery at once.
        const r = a.recoveries.get(intent.requestId);
        if (!r || r.direction !== "incoming") return rejected("not_found");
        if (r.state !== "waiting") return rejected("conflict");
        if (!currentIsActiveController(a)) return rejected("unauthorized");
        return effect({ kind: "Committed" }, () => { r.state = "completed"; });
      }
      default:
        return null;
    }
  }

  return {
    seed,
    queries,
    stage,
    touched,
    /** An existing device outside every seeded profile offers a link (for tests of the NEW device's screens). */
    simulateExistingDeviceOffer(): { readonly link: string; readonly verificationCode: string } {
      const o = newOffer(null, null);
      return { link: o.link, verificationCode: o.code };
    },
    /** That outside existing device decides about the request a seeded new device made. Returns false when there is none. */
    simulateExistingDeviceDecision(link: string, decision: "approve" | "reject"): boolean {
      const parsed = parseDeviceLink(link);
      const o = parsed.ok ? offers.get(parsed.token) : undefined;
      if (!o || o.joiner === null || o.state !== "awaiting_approval") return false;
      o.state = decision === "approve" ? "linked" : "rejected";
      syncJoin(o);
      return true;
    },
    /** A brand-new device outside every seeded profile opens an offer a seeded existing device made (for tests of the EXISTING device's screens). */
    simulateNewDeviceRequest(link: string, label: string, sharesBeacon = false): boolean {
      const parsed = parseDeviceLink(link);
      const o = parsed.ok ? offers.get(parsed.token) : undefined;
      const owner = o?.owner == null ? undefined : accounts.get(o.owner);
      if (!o || !owner || o.state !== "waiting_for_scan" || o.operationId === null) return false;
      const requestId = `lr-${String(++seq)}`;
      const rec: RequestRec = { token: parsed.ok ? parsed.token : "", view: { requestId, operationId: o.operationId, deviceLabel: label, verificationCode: o.code, expiresAt: o.expiresAt, state: "awaiting_approval", sharesBeacon } };
      owner.requests.set(requestId, rec);
      o.request = rec;
      o.state = "awaiting_approval";
      touch(o);
      return true;
    },
    /** The StartRecovery operation behind an outgoing request (for resolving its authorization in tests). */
    recoveryOperation(profileId: ProfileId, requestId: string): OperationId | null {
      return account(profileId).recoveries.get(requestId)?.operationId ?? null;
    },
  };
}

export type DeviceSim = ReturnType<typeof createDeviceSim>;
