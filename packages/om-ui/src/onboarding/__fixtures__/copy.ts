import type {
  ClientOriginChoiceCode, HomeObserverCode, LimitCode, RejectReason, VaultErrorReason, VaultStage, WrappingMethod, WrappingReason,
} from "@om/platform-api";
import type { OnboardingCopy, UnlockCopy } from "../copy";
import { testJoinCopy } from "../../devices/__fixtures__/copy";

const rec = <K extends string>(keys: readonly K[], f: (k: K) => string): Readonly<Record<K, string>> => Object.fromEntries(keys.map((k) => [k, f(k)])) as Record<K, string>;
const REASONS: readonly RejectReason[] = ["invalid", "unsupported", "unauthorized", "revoked", "expired", "stale_state", "conflict", "policy_denied", "quota", "rate_limited", "integrity_failure", "unavailable", "not_found"];
const VAULT_ERRORS: readonly VaultErrorReason[] = [
  "invalid_profile_id", "invalid_purpose", "invalid_key", "not_found", "corrupt", "locked", "already_exists", "conflict", "needs_user_gesture", "ceremony_failed",
  "prf_unavailable", "unwrap_failed", "unsupported_factor", "passphrase_required", "wrong_passphrase", "unsupported_platform", "malformed", "unsupported_version", "wrong_purpose", "integrity_failure",
  "crypto_failed", "storage_failed", "delete_unverified",
];
const WRAPPING_REASONS: readonly WrappingReason[] = ["prf_verified", "device_key_requested", "webauthn_absent", "prf_not_enabled", "prf_no_output", "webauthn_create_failed", "webauthn_get_failed"];
const METHODS: readonly WrappingMethod[] = ["webauthn-prf", "device-key"];
const STAGES: readonly VaultStage[] = ["enroll_create", "enroll_verify", "unlock", "rotate_unwrap"];
const LIMITS: readonly LimitCode[] = [
  "secure_surface_unavailable", "backup_exclusion_unavailable", "clipboard_sensitive_unsupported", "clipboard_unavailable", "notification_removal_unavailable",
  "notification_removal_partial", "input_privacy_partial", "input_privacy_unavailable", "background_push_none", "local_discovery_not_automatic",
  "local_discovery_unavailable", "call_system_integration_unavailable",
];
const OBSERVERS: readonly HomeObserverCode[] = ["sponsor_sees_metadata", "host_sees_metadata", "host_sees_ciphertext", "no_third_party"];
const ORIGINS: readonly ClientOriginChoiceCode[] = ["default_origin", "independent_origin_available", "independent_origin_active"];

export const testUnlockCopy: UnlockCopy = {
  heading: "Unlock OM", body: "Unlock your data on this device.", bodyPassphrase: "Type your password.", passphraseLabel: "Passphrase", unlock: "Unlock", working: "Unlocking", workingSlow: "Unlocking, this takes a few seconds",
  continueCeremony: "Continue", needsGesture: rec(STAGES, (s) => `Another confirmation is needed (${s})`), errors: rec(VAULT_ERRORS, (e) => `Error: ${e}`), openRecovery: "Open recovery",
};

export const testCopy: OnboardingCopy = {
  frame: { brand: "OM", beta: "Beta", step: (n, total) => `Step ${String(n)} of ${String(total)}` },
  welcome: { heading: "Welcome", body: "Set up this device.", start: "Get started" },
  join: {
    choiceHeading: "How do you want to begin", startNew: "Start new", startNewHint: "First time using OM", useExisting: "I already use OM", useExistingHint: "Add this device to your account",
    protectHeading: "Lock this device first", protectBody: "OM locks itself before it joins.", protectAction: "Lock this device", back: "Go back", link: testJoinCopy,
  },
  protect: {
    heading: "Protect this device", body: "Your data is locked on this device.", action: "Protect this device", working: "Protecting",
    passkeyUser: { name: "me", displayName: "Me" }, defaultProfileLabel: "Me", resultHeading: "Protection chosen", moreOptions: "More options",
    method: rec(METHODS, (m) => `Method: ${m}`), reason: rec(WRAPPING_REASONS, (r) => `Because: ${r}`),
    reducedAtRest: "REDUCED: a synced passkey protects this vault.", deviceKeyLimit: "DEVICE KEY: a copy of this browser profile opens local data without a passkey prompt.",
    nativeRecommended: "Use a native app for Hardened protection.", limitsHeading: "What this browser cannot do", limits: rec(LIMITS, (l) => `Limit: ${l}`),
    needsGesture: rec(STAGES, (s) => `Another confirmation is needed (${s})`), continueCeremony: "Continue confirmation",
    waiting: { body: "Waiting for this device.", slow: "Still waiting.", skip: "Skip this prompt" },
    errors: rec(VAULT_ERRORS, (e) => `Error: ${e}`), retry: "Try again",
    existing: { already_exists: "This browser already has an OM vault.", corrupt: "The OM vault here is damaged." }, openRecovery: "Open recovery",
    profileFailed: "Could not create your identity.", retryProfile: "Retry identity",
    passphrase: {
      toggle: "Also use a passphrase", hint: "Adds a second lock.", warning: "If you forget it, this data cannot be recovered.", label: "Passphrase",
      confirmLabel: "Repeat passphrase", tooShort: (n) => `Use at least ${String(n)} characters.`, mismatch: "The passphrases do not match.", slowNote: "Unlocking takes a few seconds.",
    },
  },
  recovery: {
    heading: "Your recovery key", body: "Write this key down. It is shown once.", shownAnnouncement: "Recovery key shown on screen.", keyLabel: "Recovery key",
    group: (n, t) => `Group ${String(n)} of ${String(t)}:`, loading: "Loading key", unavailable: "The key is no longer available.",
    copy: "Copy key", copied: "Copied", copiedOpen: "Copied. Other apps can read your clipboard.", copyUnavailable: "Copy is not available here; write the key down.", copyFailed: "Copy failed",
    toVerify: "Check my copy", verifyHeading: "Check your recovery key",
    second: { step: (n) => `Code ${String(n)} of 2`, heading: "Relationship code (contacts only)", body: "Brings your contacts back.", shownAnnouncement: "Your Relationship code is now on screen.", keyLabel: "Relationship code" }, verifyBody: "Type the requested groups.", verifyField: (n) => `Group ${String(n)}`,
    showAgain: "Show key again", saved: "I saved it", confirming: "Confirming", confirmFailed: "Could not confirm.",
  },
  invite: {
    heading: "Add your first contact", body: "Invite someone you know.", share: "Share invite link", shareTitle: "Join me", shareText: "Open this link in OM.",
    shareFailed: "Sharing failed", copyLink: "Copy link", copied: "Copied", copyFailed: "Copy failed", sharedByCopy: "Link copied", linkLabel: "Your invite link", autoAdd: "Add them automatically", autoAddHint: "For the first person, within a day", expires: (ms) => `Expires at ${String(ms)}`,
    showQr: "Show my QR", qrLabel: "Your invite QR code", qrScreen: { title: "My QR code", making: "Making your code", share: "Share picture", save: "Save picture", askFirst: "You will be asked first", imageFailed: "Picture failed", retry: "Try again" }, scan: "Scan QR", scanDenied: "Camera not allowed", scanNothing: "Nothing scanned",
    acceptHeading: "Accept an invitation", acceptLabel: "Invitation link", haveInvite: "Have an invite?", accept: "Accept invitation",
    parseError: { empty: "Enter a link", too_long: "That link is too long", malformed: "That is not an OM invitation" },
    rejected: rec(REASONS, (r) => `Invitation rejected: ${r}`), failed: "Something went wrong", queued: "Saved on this device; it goes out when connected", skip: "Skip for now",
  },
  incoming: {
    heading: "Accept this invite?", body: "Someone sent you an invite.", accept: "Accept invite", decline: "Not now", accepting: "Sending", parseError: "That invite link does not work.", rejected: rec(REASONS, (r) => `Invite not accepted: ${r}`),
    failed: "Something went wrong", queued: "Saved on this device"
  },
  home: {
    toggle: "Where is my Home?", heading: "Home facts", loading: "Loading", loadFailed: "Could not load Home facts", tier: (t) => `Home tier ${t}`, intro: "A Home holds your messages.",
    observers: rec(OBSERVERS, (o) => `Observer: ${o}`), migrationAvailable: "You can move your Home.", migrationUnavailable: "Moving is not available.",
    origin: rec(ORIGINS, (o) => `Origin: ${o}`),
  },
  relay: {
    heading: "Set up your delivery service",
    otherWays: "Other ways", useExisting: { choice: "I already use OM", line: "Add this device", checking: "Looking for your Beacon", failed: { not_a_link: "Not a usable link", unreachable: "Beacon did not answer", too_old: "Update your Beacon first", failed: "Could not save" } }, learnMore: "Learn more", advancedIntro: "Coming later", later: { items: ["Install on your own server"] },
    cloudflare: {
      steps: ["Copy your setup value.", "Open Cloudflare setup.", "Paste your setup value and deploy.", "Come back and paste the address."],
      addressExample: "Looks like https://om-relay.you.workers.dev", protect: "Protect that Cloudflare account with a passkey.", open: "Open Cloudflare setup", opensNewTab: "(opens in a new tab)", openAgain: "You can use this button again.",
      help: { heading: "If setup stops", repositoryAccess: "Check the access you granted.", gitLabUnavailable: "Review your account options.", quota: "Check your plan limit.", failed: "Check the last error.", wrongValue: "Copy the setup value again." },
      notReady: "Not ready yet.", fixValue: "Set the setup value in Cloudflare.", otherWay: "Use your Cloudflare account + GitHub", otherWayLine: "Free.", otherWayInfo: ["Cloudflare copies the setup into GitHub."], otherWayMore: "More about the GitHub way", signIn: { heading: "Sign in to Cloudflare", line: "Free and quick.", intro: "Sign in and OM sets it up.", permission: "The permission covers every Worker in your Cloudflare account.", calls: "It also turns on help for calls.", callsOff: "Help for calls is off.", storage: "It also sets up space for files.", account: "You need a Cloudflare account.", learnMore: "Learn more", start: "Sign in to Cloudflare", opening: "Opening sign-in", steps: { signing_in: "Finishing sign-in", release: "Checking files", deploying: "Setting up", checking: "Checking", saving: "Saving" }, chooseHeading: "Accounts", chooseIntro: "Choose an account.", use: (n: string) => `Use ${n}`, notAnswering: "Not answering yet.", address: (u: string) => `Address: ${u}`, checkAgain: "Check again", failed: { declined: "Declined.", refused: "Cloudflare turned it down.", expired: "Expired.", sign_in: "Sign-in failed.", blocked: "Blocked.", release: "Release failed.", no_account: "No account.", no_free_name: "No free name.", not_confirmed: "not confirmed", wrong_account: "wrong account", same_account: "same account", calls_refused: "calls refused", storage_refused: "storage refused", maybe_changed: "maybe changed", deleted_not_made: "deleted not made", cannot_update: "cannot update", deploy: "Deploy failed.", save: "Save failed.", start: "Start failed." }, revokeFailed: "Remove the permission yourself.", ready: "Ready.", continue: "Continue", again: "Sign in again", back: "Back", details: "Details", existing: { heading: "You already use OM", body: "Nothing new was made", addHint: "Open Devices on your other device", add: "Add this device", lost: "I lost my other device", separate: "Start a separate one", guestBody: "This device has its own new OM", guestFinish: "Finish this one separately", guestUseExisting: "Use my existing OM instead", startOver: "Start over on this Beacon", choose: { heading: "Which Beacon?", body: { recover: "Pick one to take over", start_over: "Pick one to delete" }, changed: (at: number) => `Changed ${String(at)}`, nth: (n: number) => `Beacon ${String(n)}`, pick: { recover: "Take over this one", start_over: "Delete this one" }, back: "Back, change nothing", all: { button: "Delete all", heading: "Delete all of these?", body: "Everything on them is lost", yes: "Delete all and start new", no: "Keep them" } }, act: { recover: (n: string) => `Take over ${n}`, start_over: (n: string) => `Delete ${n} and start over` }, other: { heading: "A different Beacon", body: (h: { readonly account: string; readonly script: string }, b?: { readonly account: string; readonly script?: string }) => `Now ${h.account} ${h.script}, before ${b?.account ?? "unknown"} ${b?.script ?? ""}`, no: "Stop" }, confirm: { recover: { heading: "Take over", body: "Other devices lose control", yes: "Take over this Beacon", no: "Back" }, start_over: { heading: "Delete it", body: "Everything on it is lost", yes: "Delete and start over", no: "Keep it" } } } }, accounts: { heading: "Before you start", intro: "You need two accounts.", cloudflare: { heading: "A Cloudflare account", body: "Sign in to Cloudflare." }, git: { heading: "A GitHub or GitLab account", body: "Sign in to GitHub.", shareAdvice: "Use a new account if you prefer." }, unverified: "Screens may differ.", confirm: "I have it", confirmed: "Confirmed", next: "Continue", nextWaiting: "Confirm both to continue.", back: "Back" },
    },
    setup: {
      heading: "Set up your delivery service", valueLabel: "Your setup value", valueNote: "It is not a secret.", preparing: "Making your setup value", prepareFailed: "Setup value failed", copy: "Copy setup value", copied: "Setup value copied",
      copyFailed: "Copy failed", addressLabel: "Address of your delivery service", addressHint: "Starts with https://", setupValueInAddress: "Paste the service address here.", check: "Check and continue", checking: "Checking the address", saveFailed: "Not saved", notLocked: "Not locked", justDeployed: "Wait a minute and check again.", wrongPageInAddress: "That is a setup page.", welcomeBack: "Welcome back.", back: "Back",
    },
    invalid: { malformed: "Not a web address", not_https: "Must be https", credentials: "No credentials", query_or_fragment: "No query" },
    result: {
      ok: (id) => `Answered as ${id}`, health: { healthy: "Working", degraded: "Reduced service", unhealthy: "Not working", unknown: "Unknown" }, unreachable: "Could not reach it", failing: (n) => `Server error ${String(n)}`,
      notAHome: "Not a delivery service", wrongVersion: (o) => `Wrong version ${o}`, noMailbox: "Does not deliver messages",
    },
  },
};
