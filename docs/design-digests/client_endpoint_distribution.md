# Design summary: client_endpoint_distribution

<!-- sources: 2a7c7437add609b319e2d03ab2902a994c477ec8b80b87307d21e6c103639a0b -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Read the cited section when a line touches your change. Client host, vault, push, update and extension code needs the originals in full.

## Clients and shells
- The PWA is the canonical client: every user-facing feature ships there first; a native-only feature must be a platform capability. [ADR-0178 §Decision; PWA_NATIVE_AND_CLIENT_DISTRIBUTION_STRATEGY §1]
- Native shells package the same signed web bundle and never load app code from a live remote origin; no messaging, crypto, session, recovery or provider logic in Kotlin or Swift; no store listing is required for any feature or update. [ADR-0178 §Decision]
- Android is a thin Java WebView host under the site's origin name; its one bridge answers only that origin's main frame; its wake is `persistent` only (a generic notice, no decrypt, no FCM, off by default). The one thing it fetches is the public pages of channels whose alerts are on. iOS is the Home Screen PWA for now. [ADR-0355 §Decision; ADR-0364 §Decisions; ADR-0364 §Amendment 2026-12-30: channel alerts, looked for by the phone]
- One portable Core holds security and state logic; `om-ui` is shared; shells add capabilities only. [ADR-0045; CLIENT_AND_EXTENSION_ARCHITECTURE §2026-09-22 13:42 canonical addendum]
- Moving to another origin, host or a native app is a new device link with fresh keys and push registration; never copy browser database or key files. [DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION §6; DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION §8; ADR-0059]
- The hosting origin is part of the endpoint: strict CSP, no third-party or analytics scripts, no remote code; never claim the PWA survives a malicious origin. [DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION §3; PWA_REFERENCE_CLIENT §Security rules for the web origin]

## Vault and profiles
- Each IdentityProfile has its own vault key and subkeys; private keys are not exposed to UI code. [DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION §4]
- Vault wrapping: WebAuthn PRF only when a real PRF output was returned, else a non-extractable WebCrypto key; a passphrase only as an extra factor, never alone; the vault's credential or salt is never the recovery one. Say the weaker property when a synced passkey wraps the vault. [DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION §5; DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION §2026-10-01 V-006 browser-matrix resolution]
- Browser storage is a cache: say whether durable storage is granted and never infer that a backup exists. [DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION §7]
- All tables, keys and caches take a `profile_id`; no query, draft, notification or deep link may cross profiles; async work keeps the profile it started in; no cross-profile blob dedup or shared install id. [MULTI_IDENTITY_AND_PROFILE_ISOLATION §Isolation boundary; MULTI_IDENTITY_AND_PROFILE_ISOLATION §V1 ProfileExecutionContext; ADR-0060]

## Push and notifications
- Push only wakes: no sender, name, text, group or AccountID in it; its failure never loses a message; changing the adapter never changes identity. [NOTIFICATIONS_AND_PUSH §1; NOTIFICATIONS_AND_PUSH §8; ADR-0038]
- Web push goes through the person's own Home (a browser guest: the inviter's, messages only) with an empty body; per device and mailbox; off by default; at Maximum Privacy only after confirming the stated cost; the service worker never opens the vault or fetches. [ADR-0210 §Decision; ADR-0354 §Decision]
- Each profile needs its own subscription or a declared linkage: today the switch is not offered with more than one profile. [NOTIFICATIONS_AND_PUSH §Multiple IdentityProfiles; ADR-0210 §Decision]

## Updates and release trust
- The owner pins the release root; release metadata can never change it; there is no remote disable and no floor set by anyone but the owner. [CLIENTHOST_UPDATE_LIFECYCLE §4; CLIENTHOST_UPDATE_LIFECYCLE §8; ADR-0130]
- Automatic deployment needs two independent transparency observations plus a delay (default 24 h); no monitor exists yet, so every update is approved by the owner. [CLIENTHOST_UPDATE_LIFECYCLE §4; ADR-0358 §Decision]
- A shared ClientHost is never privileged: named to the user, serves only unmodified logged releases, sits apart from the Home's hosting account; a sponsor does not serve the invitee's client by default. [CLIENTHOST_UPDATE_LIFECYCLE §9; ADR-0130]
- Beacon update or repair from the app: verify the release first, never older than seen, no destructive storage migration, nothing replaced on a refusal; repair only when the Beacon gives no answer. [ADR-0358 §Decision; ADR-0358 §Amendment 2026-12-22]

## Extensions
- No in-process plugins: executable ones are sandboxed Wasm components with no ambient authority and never receive keys, recovery, governance or a way to cover security UI. [PLUGIN_AND_APP_EXTENSION_ARCHITECTURE §Local client plugin execution format; PLUGIN_AND_APP_EXTENSION_ARCHITECTURE §Capabilities plugins never receive directly]
- A plugin send is confirmed by the user each time; unattended action is a labelled ServicePrincipal. Reading plaintext taints: no egress without the conversation's `plaintext_egress` (both people in a 1:1). A person's own agent connection is outside this: it sends the chats they grant to their AI (chosen chat by chat, or all of them past a warning), and others see a line in chat info. [ADR-0129; ADR-0421 §Decision; PLUGIN_AND_APP_EXTENSION_ARCHITECTURE §Plaintext taint applies to plugins]
- In the PWA, plugins and mini-apps run on a different site, isolated; else content capabilities are off. Added permissions on update need approval. [PLUGIN_AND_APP_EXTENSION_ARCHITECTURE §PWA: plugins run on a separate site; PLUGIN_AND_APP_EXTENSION_ARCHITECTURE §Permission upgrades never ride silently]
- Content, theme and sticker bundles are inert data. [PLUGIN_AND_APP_EXTENSION_ARCHITECTURE §Content bundles stay inert]

## Endpoint protection
- Every new device enrollment raises a non-suppressible notice on the other devices; so do standing plaintext-read grants. A notice is owed until acknowledged, never dropped for age. [ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE §2; ADR-0193 §Decision]
- Device linking: one-time secret, 300 s at most, one request accepted, a six-digit code compared by eye, approval signed by a control device. [ADR-0192 §Decision]
- Exclude keys and history from OS backups, guard snapshots, no automatic sensitive clipboard writes, explicit share only, ViewOnce never shared; where a platform cannot, say so. [ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE §4; ADR-0103]
- No duress PIN or hidden-profile promises. [ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE §3.2]
