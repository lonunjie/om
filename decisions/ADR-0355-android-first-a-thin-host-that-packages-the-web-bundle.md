# ADR-0355 — Android first: a thin host that packages the signed web bundle; iOS stays the Home Screen PWA for now

- **Status:** Accepted by operator delegation (Majal, 2026-12-21: "make preparations to allow android and ios releases. so when we build, our primary is pwa, but we take note of android and ios quirks. can we use github actions to package android and ios? what do you think is best?"; standing direction of 2026-12-19 to push good work). It implements [ADR-0178](ADR-0178-pwa-canonical-store-independent-distribution.md) and amends nothing. No release: OM is in construction (ADR-0340), and the beta line "not independently audited; no security claims" stands.
- **Date:** 2026-12-21
- **Decided by:** agent under operator delegation
- **Builds on:** ADR-0178 (PWA canonical; shells are thin hosts of the same signed bundle; never app code from a live origin), ADR-0130 (distribution and provider trust roots; rule 1's "native app" on the invite landing), ADR-0152 (Android wake adapters `fcm | unifiedpush | persistent | none`), ADR-0347 (dev-stage gates), the operator's 2026-12-12 decision that signing happens on local machines and no release secret goes to GitHub.
- **Design sources read:** ADR-0178, ADR-0130, ADR-0152 (decisions 1 and 2), [`PWA_NATIVE_AND_CLIENT_DISTRIBUTION_STRATEGY.md`](../docs/architecture/client/PWA_NATIVE_AND_CLIENT_DISTRIBUTION_STRATEGY.md), [`ROADMAP.md`](../ROADMAP.md), [`PLATFORM_CAPABILITY_MATRIX.md`](../docs/architecture/client/PLATFORM_CAPABILITY_MATRIX.md) section 1, [`NOTIFICATIONS_AND_PUSH.md`](../docs/architecture/client/NOTIFICATIONS_AND_PUSH.md) sections 5 and 6, [`deploy/REBUILD-AND-COMPARE.md`](../deploy/REBUILD-AND-COMPARE.md), [`apps/web/build/release.mjs`](../apps/web/build/release.mjs) and [`verify-release.mjs`](../apps/web/build/verify-release.mjs). **Not read in full:** [`CLIENTHOST_UPDATE_LIFECYCLE.md`](../docs/architecture/client/CLIENTHOST_UPDATE_LIFECYCLE.md), [`DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION.md`](../docs/architecture/client/DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION.md), [`ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md`](../docs/architecture/client/ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md), [`SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md`](../docs/architecture/providers/SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md), the UX documents and the constitution beyond its digest.

## Context

The operator asked to prepare Android and iOS releases while the PWA stays primary, and whether GitHub Actions can package
them. ADR-0178 already fixes the shape: a native shell embeds the same `om-web` bundle in a system web view, adds only
`PlatformAdapter` capabilities, and **never loads app code from a live remote origin** (rule 3); store listings are
optional conveniences (rule 4). What was open is the concrete first host, how it is built and signed, and what iOS does.

A Trusted Web Activity (TWA, the usual "PWA in the Play Store" wrapper) was considered first, because it is the least
work and keeps Web Push. It shows the live site in Chrome, so the code a person runs is whatever the origin serves at that
moment. That is exactly what ADR-0178 rule 3 calls non-conformant, so a TWA is not used. If the operator prefers a TWA, it
needs an ADR that amends ADR-0178, which this delegated ADR cannot do.

## Decision

1. **Android first, as a thin WebView host** (`apps/android`, package `org.lonunjie.om`, the reverse of
   `om.lonunjie.org`). It packages a built web bundle as app assets and serves it to a system WebView *as*
   `https://om.lonunjie.org` from inside the app, with the bundle's own `_headers` (CSP and companions). A missing file is
   a 404, never a network fetch. Only the site's server-side parts go to the network: `/cf-setup/` (ADR-0353) and
   `/relay-release/`. Same origin name, so origin-based checks (the copy-site notice) behave as on the
   site; the WebView's storage is the app's own, so installing the app is a new device link, as the distribution
   strategy's "PWA-to-native migration" requires.
   **Amended 2026-12-28 (operator, who picked the domain omchat.app):** the app's package name is `app.omchat`, not
   `org.lonunjie.om`. Nothing had been uploaded under the old name. The Java `namespace` is internal and unchanged, and so is
   the web address: the app still runs as `om.lonunjie.org` until the web app itself moves, which is a separate change.
2. **Store builds package a signed web release.** A build for anyone else carries the bytes of a signed `om-web-X.Y.Z`
   release: CI checks the release zip with *this repository's* [`verify-release.mjs`](../apps/web/build/verify-release.mjs) (which pins the release roots) before
   packaging it, and the signing script refuses to sign unless every packaged web file equals that signed release's
   `site/`. A push to `main` packages a development bundle (unsigned web bundle, dev mode) for testing only.
3. **Java only, no framework.** Plain `android.app.Activity` plus `androidx.webkit` (service-worker interception). No
   Kotlin, Capacitor or Cordova: fewer dependencies to trust, and no JavaScript bridge until a `PlatformAdapter`
   capability needs one. Capacitor stays a candidate for the iOS host if it saves real work then.
4. **Built unsigned in GitHub Actions, signed on the operator's machine.** `.github/workflows/android.yml` builds an
   unsigned APK and AAB on pushes that touch the host and on manual runs, and uploads them as a 14-day artifact with a
   hash list of the packaged web files. `deploy/android-sign.sh` signs on the operator's machine with a keystore path and
   alias given as arguments; passwords go only to the signing tools' prompts. No key, password or release secret is in
   GitHub.
5. **Google Play is optional and the operator's step.** Opening a Play Console developer account (one-time fee, identity
   check, and for a new personal account Google's closed-testing period before production) is the operator's. Play App
   Signing holds the app-signing key; the operator's key is the upload key. `/.well-known/assetlinks.json` on the site,
   from [`apps/android/assetlinks.template.json`](../apps/android/assetlinks.template.json), names the app-signing key's SHA-256 (and the upload key only if directly
   signed APKs are handed out). It is not published until a real fingerprint exists. Direct APK download stays possible
   (ADR-0178 rule 4b), subject to Android developer verification where it is enforced.
6. **iOS: the Home Screen PWA is the iOS app for now.** It already has Web Push (iOS/iPadOS 16.4+ from the Home Screen).
   An App Store host needs the Apple Developer Program (USD 99 a year) and risks rejection under App Store guideline 4.2
   (minimum functionality) for a web view of a website; Apple's 4.2 concern is weaker for a host that packages its code and
   adds native capabilities (CallKit, push), which is what ADR-0178 asks for anyway. When the operator wants it, the iOS host
   is the same pattern (WKWebView with a custom scheme handler serving the packaged bundle), built on GitHub's macOS runners
   unsigned and signed on the operator's Mac. Nothing for iOS is built now.
7. **Not in this first host (later `PlatformAdapter` work, each its own job):** notifications while OM is closed (an
   Android wake adapter from ADR-0152: `unifiedpush` or `persistent` first, `fcm` optional); the Cloudflare sign-in
   return (needs a Custom Tab and an App Link back, since sign-in pages refuse embedded web views); saving files the web
   app offers as downloads; the share target; `FLAG_SECURE` and the other Hardened controls in the capability matrix.
   The web app keeps reporting these from its runtime capability probe, never from a platform guess.

## Consequences

- `apps/android` joins the `client_endpoint_distribution` code paths through `apps/`; the design gate already covers it.
- The ROADMAP row "Phone apps people can install from a store" moves from ✗ to ◐ (host prepared, never built on a phone).
- Quirks, manifest gaps and the next jobs are in [`2026-12-21-native-apps.md`](../docs/handoff/2026-12-21-native-apps.md).
- A store listing adds store-policy and review obligations to that distribution only (distribution strategy section 7).

## Where did authority go?

Nowhere new. The app runs only code from a signed web release that the repository's own verifier accepted; the store,
GitHub and the live site cannot change it. The upload key is the operator's and stays in the operator's vault; Google
holds the app-signing key for the Play distribution only, which is one replaceable distribution among several (ADR-0130).
