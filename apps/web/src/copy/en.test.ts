import type { AccountControlStateCode, DeviceCautionCode, DeviceRole, DeviceStateCode, LastSeenClass, LinkOfferState, LinkRequestState, RecoveryCustodianCode, RecoveryPolicyState, RecoveryRequestState, RecoveryScope } from "@om/platform-api";
import type { ClientOriginChoiceCode, HomeObserverCode, LimitCode, RejectReason, SecurityNoticeCode, UserActionCode, VaultErrorReason, VaultStage, WrappingMethod, WrappingReason } from "@om/platform-api";
import { describe, expect, it } from "vitest";
import { appStrings, channelsCopy, loadingLines, mixLines, shuffled, ownershipLines, backupCopy, conversationCopy, deviceScannerCopy, expressiveCopy, groupsCopy, landingCopy, devicesCopy, homeCopy, joinCopy, beaconExplainerCopy, onboardingCopy, protectionCopy, recoveryCopy, scannerCopy, shellLabels, switcherLabels, unlockCopy } from "./en";

/** Every leaf must be a non-empty string; functions are called with sample arguments. */
function leaves(v: unknown, path: string, out: [string, string][]): void {
  if (typeof v === "string") out.push([path, v]);
  else if (typeof v === "function") out.push([path, String((v as (...a: number[]) => unknown)(2, 5))]);
  else if (typeof v === "object" && v !== null) for (const [k, x] of Object.entries(v)) leaves(x, `${path}.${k}`, out);
  else out.push([path, ""]);
}
const all = (name: string, v: unknown): [string, string][] => { const o: [string, string][] = []; leaves(v, name, o); return o; };

// Exhaustive by type: adding a code upstream breaks compilation here until the copy and this list are updated.
const keys = <K extends string>(r: Record<K, true>): readonly K[] => Object.keys(r) as K[];
const REASONS = keys<RejectReason>({ invalid: true, unsupported: true, unauthorized: true, revoked: true, expired: true, stale_state: true, conflict: true, policy_denied: true, quota: true, rate_limited: true, integrity_failure: true, unavailable: true, not_found: true, too_large: true, peer_recovering: true, beacon_too_old: true, not_beacon_owner: true });
const NOTICES = keys<SecurityNoticeCode>({ safety_number_changed: true, device_added: true, unverified_contact: true, session_reset: true, integrity_failure: true, message_not_recovered: true });
const ACTIONS = keys<UserActionCode>({ authorize_with_device: true, confirm_security_change: true, reauthenticate: true, update_client: true });
const VAULT = keys<VaultErrorReason>({
  invalid_profile_id: true, invalid_purpose: true, invalid_key: true, not_found: true, corrupt: true, locked: true, already_exists: true, conflict: true, needs_user_gesture: true,
  ceremony_failed: true, prf_unavailable: true, unwrap_failed: true, unsupported_factor: true, passphrase_required: true, wrong_passphrase: true, unsupported_platform: true, malformed: true, unsupported_version: true,
  wrong_purpose: true, integrity_failure: true, crypto_failed: true, storage_failed: true, delete_unverified: true,
});
const WRAP = keys<WrappingReason>({ prf_verified: true, device_key_requested: true, webauthn_absent: true, prf_not_enabled: true, prf_no_output: true, webauthn_create_failed: true, webauthn_get_failed: true });
const METHODS = keys<WrappingMethod>({ "webauthn-prf": true, "device-key": true });
const STAGES = keys<VaultStage>({ enroll_create: true, enroll_verify: true, unlock: true, rotate_unwrap: true });
const LIMITS = keys<LimitCode>({
  secure_surface_unavailable: true, backup_exclusion_unavailable: true, clipboard_sensitive_unsupported: true, clipboard_unavailable: true, notification_removal_unavailable: true,
  notification_removal_partial: true, input_privacy_partial: true, input_privacy_unavailable: true, background_push_none: true, local_discovery_not_automatic: true,
  local_discovery_unavailable: true, call_system_integration_unavailable: true,
});
const OBSERVERS = keys<HomeObserverCode>({ sponsor_sees_metadata: true, host_sees_metadata: true, host_sees_ciphertext: true, no_third_party: true });
const ORIGINS = keys<ClientOriginChoiceCode>({ default_origin: true, independent_origin_available: true, independent_origin_active: true });
const FROZEN = keys<Exclude<AccountControlStateCode, "normal">>({ control_conflict: true, safety_freeze: true, fork_detected: true });
const ROLES = keys<DeviceRole>({ control: true, messaging: true });
const DEVICE_STATES = keys<DeviceStateCode>({ active: true, quarantined: true, revocation_pending: true, revoked: true });
const LAST_SEEN = keys<LastSeenClass>({ now: true, recent: true, this_week: true, this_month: true, long_ago: true, never: true });
const CAUTIONS = keys<DeviceCautionCode>({ suspend_would_freeze: true, last_voting_controller: true, history_sync_unavailable: true, long_idle: true });
const LINK_STATES = keys<LinkRequestState>({ awaiting_approval: true, pending_authorization: true, approved: true, rejected: true, expired: true });
const OFFER_STATES = keys<LinkOfferState>({ waiting_for_scan: true, awaiting_approval: true, linked: true, rejected: true, expired: true });
const POLICIES = keys<RecoveryPolicyState>({ on: true, pending: true, off_explicit: true });
const CUSTODIANS = keys<RecoveryCustodianCode>({ synced_passkey: true, recovery_key: true, trusted_contacts: true, spare_device: true });
const RECOVERY_STATES = keys<RecoveryRequestState>({ waiting: true, completed: true, vetoed: true, cancelled: true, stale: true });
const SCOPES = keys<RecoveryScope>({ identity: true, history: true, provider: true });

describe("English copy catalog", () => {
  it("has a non-empty string for every key of every copy type", () => {
    const entries = [...all("conversation", conversationCopy), ...all("onboarding", onboardingCopy), ...all("shell", shellLabels), ...all("switcher", switcherLabels), ...all("app", appStrings), ...all("landing", landingCopy), ...all("scanner", scannerCopy), ...all("unlock", unlockCopy),
      ...all("deviceScanner", deviceScannerCopy), ...all("devices", devicesCopy), ...all("join", joinCopy), ...all("recovery", recoveryCopy), ...all("home", homeCopy), ...all("backup", backupCopy), ...all("groups", groupsCopy), ...all("expressive", expressiveCopy), ...all("channels", channelsCopy)];
    expect(entries.length).toBeGreaterThan(200);
    expect(entries.filter(([, s]) => s.trim() === "").map(([p]) => p)).toEqual([]);
  });
  const has = (rec: Readonly<Record<string, string>>, codes: readonly string[]): string[] => codes.filter((c) => (rec[c] ?? "").trim() === "");
  it("words every machine reason code", () => {
    expect(has(conversationCopy.notices, NOTICES)).toEqual([]);
    for (const r of [conversationCopy.delivery.rejected, conversationCopy.composer.rejected, conversationCopy.request.rejected, onboardingCopy.invite.rejected]) expect(has(r, REASONS)).toEqual([]);
    expect(has(conversationCopy.composer.needsAction, ACTIONS)).toEqual([]);
    const p = onboardingCopy.protect;
    expect(has(p.errors, VAULT)).toEqual([]);
    expect(has(p.reason, WRAP)).toEqual([]);
    expect(has(p.method, METHODS)).toEqual([]);
    expect(has(p.needsGesture, STAGES)).toEqual([]);
    expect(has(p.limits, LIMITS)).toEqual([]);
    expect(has(onboardingCopy.home.observers, OBSERVERS)).toEqual([]);
    expect(has(onboardingCopy.home.origin, ORIGINS)).toEqual([]);
  });
  it("words every device, link and recovery code", () => {
    const d = devicesCopy;
    for (const o of [d.outcome, joinCopy.outcome, recoveryCopy.outcome]) { expect(has(o.rejected, REASONS)).toEqual([]); expect(has(o.needsAction, ACTIONS)).toEqual([]); }
    expect(has(d.controlState, FROZEN)).toEqual([]);
    expect(has(d.role, ROLES)).toEqual([]);
    expect(has(d.state, DEVICE_STATES)).toEqual([]);
    expect(has(d.lastSeen, LAST_SEEN)).toEqual([]);
    expect(has(d.cautions, CAUTIONS)).toEqual([]);
    expect(has(d.link.requestState, LINK_STATES)).toEqual([]);
    expect(has(d.link.offerState, OFFER_STATES)).toEqual([]);
    expect(has(joinCopy.state, LINK_STATES)).toEqual([]);
    expect(has(recoveryCopy.policy, POLICIES)).toEqual([]);
    expect(has(recoveryCopy.custodian, CUSTODIANS)).toEqual([]);
    expect(has(recoveryCopy.requestState, RECOVERY_STATES)).toEqual([]);
    expect(SCOPES.filter((s) => recoveryCopy.scope[s].title === "" || recoveryCopy.start.consequences[s].length === 0)).toEqual([]);
  });
  it("suspend and permanent removal never share wording", () => {
    expect(devicesCopy.suspend.action).not.toBe(devicesCopy.revoke.action);
    expect(devicesCopy.suspend.confirm).not.toBe(devicesCopy.revoke.confirm);
    expect(devicesCopy.suspend.consequences.filter((c) => devicesCopy.revoke.consequences.includes(c) && !/already on it/.test(c))).toEqual([]);
  });
  // ADR-0186 decision 2 (operator: "they better know it's Cloudflare, besides, they click it and make/login a Cloudflare account"): the first-run
  // setup choice names its vendor, and only that group of strings may. Everything else stays vendor-free.
  const NAMING_ALLOWED = ["o.relay.cloudflare.", "h.advanced.add.relay.cloudflare."];
  const PROVIDER_NAMES = /\b(?:Google|Apple|Microsoft|Cloudflare|WebAuthn|PRF|IndexedDB)\b/;
  const MACHINE_CODES = /\b[a-z]+_[a-z_]+\b/;
  const people = [...all("c", conversationCopy), ...all("o", onboardingCopy), ...all("a", appStrings), ...all("d", devicesCopy), ...all("l", joinCopy), ...all("r", recoveryCopy), ...all("b", backupCopy), ...all("h", homeCopy), ...all("g", groupsCopy), ...all("e", expressiveCopy), ...all("n", channelsCopy)];
  it("shows no provider names or raw machine codes to people", () => {
    const text = people.filter(([path]) => !NAMING_ALLOWED.some((a) => path.startsWith(a))).map(([, s]) => s).join("\n");
    expect(text).not.toMatch(PROVIDER_NAMES);
    expect(text).not.toMatch(MACHINE_CODES);
  });
  it("describes pack file problems without internal vocabulary", () => {
    const { choosePackFile, packTooLarge, packNeedsEarlier, packChanged, reviewFailed, installFailed } = expressiveCopy;
    expect([choosePackFile, packTooLarge, packNeedsEarlier, packChanged, reviewFailed, installFailed].join(" "))
      .not.toMatch(/\b(?:cbor|codec|blob|signature|ciphertext|digest|schema|manifest)\b/i);
  });
  it("the one exception: the delivery-service setup names Cloudflare, and no other vendor, in its own group", () => {
    const allowed = people.filter(([path]) => NAMING_ALLOWED.some((a) => path.startsWith(a)));
    expect(allowed.length).toBeGreaterThan(0);
    expect(allowed.some(([, s]) => /\bCloudflare\b/.test(s))).toBe(true);
    // The line under the one button names what the vendor's page offers (operator, 2026-12-24, ADR-0376); nothing else may name them.
    const noButton = allowed.map(([, s]) => s.replaceAll("Free. You can sign in there with Google or Apple", "")).join("\n");
    expect(noButton).not.toMatch(/\b(?:Google|Apple|Microsoft|WebAuthn|PRF|IndexedDB)\b/);
    expect(allowed.map(([, s]) => s).join("\n")).not.toMatch(MACHINE_CODES);
    // The choice itself, and everything around it, says "Beacon" (the operator's word) and never the technical names.
    // (The example address is a real address shape, "om-relay" being the setup's default name; it is not prose.)
    // OM_ADMISSION is the literal name of the box on Cloudflare's deploy form (the person must match it letter for letter); it is a field
    // name, not prose, so it is removed before the plain-words check. Operator test of the real flow, 2026-11-04.
    // "Workers" is the name of the permission Cloudflare's consent page asks for (ADR-0349); the permission line must name it and say it
    // covers every one in the account (ADR-0130 rule 2), so it is removed from that one line before the plain-words check.
    const permissionWords = (path: string, s: string): string => (path.endsWith("cloudflare.signIn.permission") ? s.replace(/\bWorkers?\b/g, "") : s);
    const relay = people.filter(([path]) => path.startsWith("o.relay.") && path !== "o.relay.cloudflare.addressExample").map(([path, s]) => [path, permissionWords(path, s.replaceAll("OM_ADMISSION", ""))] as const);
    expect(relay.map(([, s]) => s).join("\n")).not.toMatch(/\b(?:relay|Worker|Durable|admission|hash|SHA)\b/i);
    expect(relay.map(([, s]) => s).join("\n")).not.toMatch(/\bHome\b/); // "a computer at home" is plain speech; the technical name "Home" is not
    // The walkthrough still needs to confirm which label is visible and which account options are offered.
    const c = onboardingCopy.relay.cloudflare;
    expect(c.steps.some((x) => /OM setup value/.test(x) && /OM_ADMISSION/.test(x))).toBe(true);
    expect(c.steps.join("\n").replaceAll("OM_ADMISSION", "")).not.toMatch(/\bOM_|ADMISSION/);
    expect(c.accounts.cloudflare.heading).toMatch(/Cloudflare/);
    expect(c.accounts.cloudflare.body).toMatch(/cloudflare\.com/);
    expect(c.accounts.cloudflare.body).toMatch(/Stop if it asks for payment details/);
    expect(c.accounts.git.body).toMatch(/GitHub/);
    expect(c.accounts.git.shareAdvice).toMatch(/new free GitHub account/);
    expect(c.accounts.git.shareAdvice).toMatch(/all repositories.*that separate account/);
    expect(c.accounts.confirm).toBe("I have it");
    expect(c.accounts.unverified).toMatch(/not yet walked through/);
    expect(c.accounts.git.body).toMatch(/GitLab if Cloudflare offers it/);
    expect(c.accounts.git.shareAdvice).toMatch(/GitLab has not been tested yet/);
    expect(c.openAgain).toMatch(/Check what the new tab asks you to do/);
    expect(c.signIn.permission).toMatch(/every Worker .* in your account, not only OM's/); // ADR-0130 rule 2, behind the info button
    expect(c.signIn.line.length).toBeLessThan(50); // operator, 2026-12-20: short, nothing technical on the card
    expect(c.signIn.start).toBe("Continue to Cloudflare");
    // Operator, 2026-12-19 ("too many words"): one short line on page one, the rest behind Learn more.
    expect(onboardingCopy.relay.heading).toBe("Let’s set up your Beacon");
    // The explainer claims ownership, never secrecy from the host or an audit.
    const explainer = beaconExplainerCopy.lines.join(" ");
    expect(explainer).toMatch(/Cloudflare runs it, so it can see/);
    expect(explainer).not.toMatch(/audited|nobody can see|anonymous/i);
    expect(beaconExplainerCopy.url).toMatch(/\/om\/blob\/main\/docs\/HOW_OM_WORKS\.md$/);
    expect(c.otherWay).toMatch(/GitHub/);
    expect(c.otherWayInfo.join(" ")).toMatch(/GitLab may work too, but we have not tried it yet/); // never promised
    expect(c.signIn.failed.refused).toMatch(/not yours/);
    expect(c.signIn.account).toMatch(/Stop if Cloudflare asks for payment details/);
  });
  it("the more-than-one-Beacon copy says \"Beacon\" and never the technical names", () => {
    const text = all("h.advanced", homeCopy.advanced).filter(([path]) => path !== "h.advanced.add.relay.cloudflare.addressExample" && !path.startsWith("h.advanced.add.relay.cloudflare.steps") && path !== "h.advanced.add.relay.cloudflare.signIn.permission").map(([, s]) => s).join("\n");
    expect(text).not.toMatch(/\b(?:relay|Worker|Durable|admission|hash|SHA)\b/i);
    expect(text).not.toMatch(/\bHome\b/);
    expect(text).toMatch(/Beacon/);
    expect(text).not.toMatch(/delivery service/i);
  });
  it("a contact's recovery is calm, never certain, names no protocol term, and says what each action does (ADR-0190)", () => {
    const c = recoveryCopy.contact;
    expect(c.days(3)).toBe("about 3 days");
    expect(c.days(1)).toBe("about a day");
    expect(c.days(0)).toBe("less than a day");
    expect(c.waiting.title("Maria")).toBe("Maria is recovering their account on a new device");
    expect(c.waiting.body(c.days(3))).toMatch(/waiting about 3 days to be sure/);
    expect(conversationCopy.composer.peerRecovering("Maria")).toBe("Not sent. Maria is recovering their account; you can message them once it finishes.");
    expect(c.accepted("Maria")).toMatch(/^Maria recovered their account on a new device\./);
    const text = all("contact", c).map(([, s]) => s).join("\n");
    expect(text).not.toMatch(/\b(?:digest|epoch|policy|RecoveryRequest|veto|quorum|hash|relay|ratchet|key|credential)\b/i);
    expect(text).not.toMatch(/\b(?:safe|secure|verified|guaranteed|definitely|certainly)\b/i); // OM waits; it never claims to know
    expect(c.ready.consent("Maria")).toMatch(/checked with Maria another way/); // consent says what the yes does
    expect(c.ready.consent("Maria")).toMatch(/safety code will change/);
    expect(c.waiting.declineNote("Maria")).toMatch(/stays as it is/);
  });
  it("held group invitations are worded as a calm entry, say nothing was joined, and use no jargon", () => {
    const h = groupsCopy.held;
    expect(h.title(1)).toBe("You have a group invitation");
    expect(h.title(3)).toBe("You have 3 group invitations");
    expect(h.from("Ana", "Book club")).toBe("Ana invited you to Book club");
    expect(h.from("", "Book club")).toBe("You are invited to Book club"); // the inviter is unknown on this screen: still a sentence
    expect(h.overflow.title).toBe("Some group invitations couldn't be kept");
    expect(h.overflow.invites).toBe("Ask them to invite you again.");
    expect(h.body).toMatch(/not in the group yet/);
    expect(h.body).toMatch(/nobody there has been told anything/);
    const text = all("g.held", h).map(([, v]) => v).join("\n");
    expect(text).not.toMatch(/\b(?:module|wasm|queue|lane|verified|relay|MLS|epoch|Welcome|Commit)\b/i);
    expect(text).not.toMatch(/!/); // calm: no exclamation, no alarm
  });
  it("protection copy: the three existing names, every leaf present, plain words, honest about what it changes, no jargon", () => {
    const c = protectionCopy;
    const leafs = all("protection", c);
    for (const [path, text] of leafs) expect(text.trim(), path).not.toBe("");
    expect([c.level.recommended.name, c.level.hardened.name, c.level.maximum.name]).toEqual(["Recommended", "Hardened", "Maximum Privacy"]); // no fourth name (ADR-0189 section 3)
    expect(c.intro).toMatch(/same strong encryption/); // a level is never weaker crypto (SECURITY_PRIVACY_PROFILES section 1)
    expect(c.scope).toMatch(/only|one thing/); // says what it does today and nothing more
    expect(c.loosen.body.recommended).toMatch(/without asking you/); // a loosening names what changes
    expect(c.loosen.body.recommended).toMatch(/less careful/);
    expect(c.use("Hardened")).toBe("Use Hardened");
    const text = leafs.map(([, v]) => v).join("\n");
    expect(text).not.toMatch(/\b(?:digest|epoch|policy|veto|quorum|hash|relay|ratchet|key|credential|metadata|padding|cover traffic|onion|anonymity|PQ|post-quantum)\b/i);
    expect(text).not.toMatch(/\b(?:safe|secure|guaranteed|anonymous|untraceable|unbreakable)\b/i); // no badge: a level is a policy, not a promise
    expect(text).not.toMatch(/!/);
    expect(appStrings.settingsProtection).toBe("Protection");
    expect(appStrings.settingsRows.protection.length).toBeGreaterThan(10);
  });
});

it("uses plain expressive-media copy and limits provenance to signer evidence", () => {
  const strings = all("expressive", expressiveCopy).map(([, value]) => value).join("\n");
  expect(strings).not.toMatch(/\b(?:codec|blob|signature|webp|verified|official|licensed)\b/i);
  expect(expressiveCopy.signedBy).toBe("Signed by");
});

describe("waiting lines (operator, 2026-12-21)", () => {
  it("have no full stop, name no other app and make no security claim words", () => {
    const all = [...Object.values(loadingLines).flat(), ...ownershipLines, ...landingCopy.taglines];
    for (const line of all) {
      expect(line, line).not.toMatch(/[.!?]$/);
      expect(line, line).not.toMatch(/\b(WhatsApp|Signal|Telegram|Messenger|iMessage)\b/);
      expect(line, line).not.toMatch(/\b(secure|unhackable|military|audited)\b/i);
    }
  });
  it("mixes one line in three from the other list", () => {
    const mixed = mixLines(["a", "b", "c", "d"], ["X"], 3);
    expect(mixed).toEqual(["a", "b", "X", "c", "d", "X"]);
  });
});

describe("iPhone Home Screen step (ADR-UIUX-0029)", () => {
  it("one-line text has no full stop, and nothing on the page names a vendor or uses setup jargon", async () => {
    const { iosHomeScreenCopy: c, iosPasteCopy: p } = await import("./en");
    const lines = [c.heading, c.invited("Ana"), c.line, ...c.steps, c.whyLabel, ...Object.values(c.invite), ...c.inApp.steps, c.inApp.heading, c.inApp.line, c.inApp.copy, c.inApp.copied, c.tooOld.heading, c.tooOld.line, ...Object.values(p)];
    for (const line of lines) expect(line.endsWith(".")).toBe(false);
    expect([...lines, ...c.why].join(" ")).not.toMatch(/relay|Beacon|Cloudflare|delivery service|PWA|storage/i);
  });
});

describe("people-facing words (operator, 2026-12-21)", () => {
  it("say group, never Room: code keeps Room, every visible string says group or group chat", async () => {
    const mod: Record<string, unknown> = await import("./en");
    const found: string[] = [];
    const walk = (v: unknown, path: string, depth: number): void => {
      if (depth > 12) return;
      if (typeof v === "string") { if (/\bRooms?\b/.test(v)) found.push(`${path}: ${v}`); }
      else if (typeof v === "function") {
        let r: unknown;
        try { r = (v as (...a: unknown[]) => unknown)("Ana", "Ben"); } catch { return; }
        walk(r, `${path}()`, depth + 1);
      } else if (Array.isArray(v)) v.forEach((x, i) => { walk(x, `${path}[${String(i)}]`, depth + 1); });
      else if (typeof v === "object" && v !== null && !("$$typeof" in v)) for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`, depth + 1);
    };
    for (const [k, v] of Object.entries(mod)) walk(v, k, 0);
    expect(found).toEqual([]);
  });
});

describe("shuffled", () => {
  it("keeps every line once, in an order the given chance decides", () => {
    const lines = ["a", "b", "c", "d"];
    expect(shuffled(lines, () => 0)).toEqual(["b", "c", "d", "a"]);
    expect(shuffled(lines, () => 0.999)).toEqual(lines);
    expect(lines).toEqual(["a", "b", "c", "d"]);
  });
});
