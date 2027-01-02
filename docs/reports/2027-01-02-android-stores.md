# OM in Android stores: status and what only the operator can do (2027-01-02)

Design sources read for the code in this change: the `client_endpoint_distribution` and `ux_accessibility_personalization`
documents and ADRs, ADR-0355 and ADR-0178; `discovery_first_contact` and `relay_reachability` by summary only. Store rules were read
from the official pages on 2027-01-02; anything marked "not confirmed" could not be loaded.

## Done

- **Signed APK on GitHub:** [android-v0.5.0](https://github.com/lonunjie/om/releases/tag/android-v0.5.0), made and signed by
  Google Play from the live bundle (0.5.0, 50001, built from `6ee29157`), with its SHA-256. Its one signer is in
  [`assetlinks.json`](../../apps/web/public/.well-known/assetlinks.json). For each later release, once Play has published it (tool in `hq`):
  `bin/lonunjie-om-android -- node bin/lib/om-play-apk.mjs om --key {play_key} --version X.Y.Z --build N --out DIR --publish --commit <sha>`.
  It is not automatic: the Play workflow has no right to publish releases in `om`.
- **"Get it on Google Play" on the web** (branch `work/om-stores`, not released): Android browsers on the official site only, on
  the first page, the Home Screen step and the invitation (guest join) screen. Not in the OM app, other WebViews, iPhone or
  desktop. Nothing redirects; the store opens in a new tab. **Carried over to the app: nothing by itself.** The invitation or
  link stays in the tab. After installing, tapping the same link again should open the app (Android App Links), or "Copy my
  link" then "I have an invite" in the app. Neither was tried on a phone. Chats already made in the browser stay there; the app
  is a new device to link. The invited setup that has no guest pass (the Beacon page) has no badge.
- **Store texts and pictures:** `fastlane/metadata/android/en-US/` (title, descriptions, icon, feature graphic, 4 screenshots,
  changelog).

## Stores

| Store | Status | Your remaining steps |
|---|---|---|
| Google Play | Live (`app.omchat`) | None |
| GitHub Releases | Live (0.5.0 APK) | None |
| Obtainium | Works now from the GitHub releases. Not in their app list: it asks for 100 stars | None |
| IzzyOnDroid | **Not eligible.** "Vibe-coded apps will be rejected … the code itself should be free of it". Not submitted | None. Do not submit unless their policy changes |
| F-Droid | Draft below, not submitted. Source build not tried with F-Droid's tools | A, B |
| Samsung Galaxy Store | **Blocked for an individual:** the Seller Portal allows Android apps only from a corporate commercial seller (seen signed in, 2027-01-02) | C |
| Huawei AppGallery | Account made; identity check in progress (1 to 2 days), AppGallery Connect is closed until then | D |
| Amazon Appstore | Still lists Fire tablets, Fire TV and Vega; phones are not listed. Rules beyond free registration not confirmed | E (optional) |
| Accrescent | Closed to new developers ("not currently accepting new allowlist requests") | Nothing; look again later |
| Aptoide, Uptodown, APKPure, Xiaomi, OPPO, vivo, HONOR, RuStore | Rules could not be loaded; not assessed | None for now |

Order worth doing: Huawei once verified, then F-Droid after about 2027-04-29. Amazon is small for a phone messenger.

## F-Droid

Facts: metadata is proposed as a request at https://gitlab.com/fdroid/rfp/issues or a merge request to
https://gitlab.com/fdroid/fdroiddata (GitLab account needed). They build from source with free tools; Rust and current Node.js
are allowed. Their pages say nothing about AI-written code (not confirmed either way). OM already builds from source on a clean
machine (`.github/workflows/android.yml`), as a development bundle; a production build without the release keys, pnpm packages
with native binaries and their scanner are untried.

**Timing.** Their [inclusion policy](https://f-droid.org/docs/Inclusion_Policy/) asks for at least 6 months of active public development
(exceptions: proven users, an author with other F-Droid apps, event apps). `om` became public on 2026-10-29, so submit around
2027-04-29. The source stays on GitHub; no GitLab mirror is needed, only an account to submit.

**Signing, decide first.** F-Droid can ship our signature only if its build reproduces our APK, and ours is made by Google Play,
so that is not realistic. F-Droid would sign with its own key: the two installs cannot update each other, and `omchat.app`
links open in the F-Droid install only if F-Droid's certificate is added to [`assetlinks.json`](../../apps/web/public/.well-known/assetlinks.json).

Before submitting: merge this branch to `main` (they read `fastlane/` there) and tag the release commit `v<version>`.

Draft request:

> **OM** (`app.omchat`): an end-to-end encrypted messenger with no operator. Each person's messages wait at a small relay they
> deploy in their own Cloudflare account (relay source in the same repository, AGPL-3.0-or-later).
> Source: https://github.com/lonunjie/om. License: MPL-2.0 for the app and core (see [`LICENSE.md`](../../LICENSE.md)).
> Build: Node 24 and pnpm, Rust 1.98.1 with `wasm32-unknown-unknown`, then `pnpm build` and
> `gradle -p apps/android :app:assembleRelease`. No proprietary libraries, ads or trackers; the only Android dependency is
> `androidx.webkit`. Likely anti-feature: NonFreeNet (the reference relay runs on Cloudflare).
> I am the author of the app.

## Samsung and Huawei: submission pack

- **File:** `om-0.5.0.apk` from the GitHub release (same signature as Play; no native libraries, so 64-bit and 16 KB page rules
  do not bite; target API 36). Upload the APK, not the AAB: with an AAB, Samsung must hold a signing key.
- **Name, descriptions, icon, screenshots:** `fastlane/metadata/android/en-US/`. Category: communication. Price: free.
- **Website** https://omchat.app, **public support** hi@omchat.app, **account and store contact** backstage@omchat.app,
  **privacy policy** https://omchat.app/privacy.
- **Content:** no ads, no purchases, ages 13+ (as on Play: 13-15, 16-17, 18+). Data answers: [`deploy/play-listing/DATA_SAFETY.md`](../../deploy/play-listing/DATA_SAFETY.md).
- **Reviewer note** (paste; the link is the `om` vault item `Cloudflare - OM`, hidden field `play-review-link-2027-01`):

```
No username or password.
1. Copy this link: <LINK>
2. Open OM and tap "I have an invite" (paste the link if asked).
3. Tap "Start test". You get two connected accounts, Tester A and Tester B.
4. Open the chat to send a message. To switch account, tap the round picture at the top left.
```

## Your steps

**A. F-Droid, the signing choice.** Accept a separately signed F-Droid install (recommended: it still works, and the two never
mix on one phone), or do not list there.

**B. F-Droid, the account.** 1. Sign up at https://gitlab.com/users/sign_up with backstage@omchat.app (you choose the password,
accept the terms, confirm the email). 2. After the merge and tag, open https://gitlab.com/fdroid/rfp/issues/new and paste the
draft, or tell an agent GitLab is signed in.

**C. Samsung.** Nothing to do for an individual. Only a registered business can list OM: corporate commercial seller status (it
asks for a D-U-N-S number). The portal says: "To sell Android content, a status change to corporate Commercial Distribution
Seller is necessary." A private commercial request unlocks Watch apps only.

**D. Huawei.** 1. Register a HUAWEI ID at https://developer.huawei.com/consumer/en/ with backstage@omchat.app. 2. Verify as an
**individual** (free; it asks for an ID or passport plus a bank document, and cannot later become a company account).
3. In AppGallery Connect create the app with package `app.omchat`, upload the APK and the pack. **Leave mainland China out** of
the countries (it needs local filings; not confirmed).

**E. Amazon, optional.** Create a free developer account at https://developer.amazon.com with backstage@omchat.app, then add the
app for Fire tablets. Fire tablets have no Google services, which OM does not use; not tried on one.
