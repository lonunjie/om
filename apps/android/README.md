# OM for Android (thin host)

A small Android app that shows OM's own web bundle in a system WebView, at `https://om.lonunjie.org`, served from inside
the app ([ADR-0355](../../decisions/ADR-0355-android-first-a-thin-host-that-packages-the-web-bundle.md), under
[ADR-0178](../../decisions/ADR-0178-pwa-canonical-store-independent-distribution.md)). The web app (PWA)
stays the canonical client. This host adds only platform capabilities; no messaging, crypto or account logic lives in Java.

**Status: construction.** Never run on a person's phone yet. See
[`2026-12-21-native-apps.md`](../../docs/handoff/2026-12-21-native-apps.md) for the quirks and the next jobs.

## What it does

- Packages a built web bundle (a release folder's `site/`) as `assets/www` and answers every request for
  `https://om.lonunjie.org/...` from it (`BundleServer.java`), with the bundle's own `_headers` (CSP and the rest).
  Addresses without a file extension get the app shell, as on the site. A missing file is a 404, never a network fetch.
- Only the site's server-side parts go to the network: `/cf-setup/` (the setup pass-through, ADR-0353) and
  `/relay-release/`. Other origins (a person's Beacon, Cloudflare's API) are reached as the web app reaches them.
- Links to any other site open in the person's browser.
- Camera and microphone: the page's request is mapped to Android's runtime permission; only OM's own page may ask.
- Location: only for sharing where you are once. Android asks when the person presses it (precise or approximate is their choice); only OM's own page may ask.
- File picking through the system picker. Back goes back in OM, then leaves.
- One bridge, `window.omHost`, for OM's own page only ([ADR-0364](../../decisions/ADR-0364-android-host-bridge-and-persistent-wake.md)):
  save a file through the system saver (`SaveFiles.java`), take a share from another app (`ShareIn.java`), open sign-in in
  a Custom Tab (`SignInTab.java`) and, while notifications are on, listen for new messages (`HostAlerts.java`,
  `WakeService.java`). No messaging or crypto logic is in Java.
- No cloud backup and no device-to-device copy of app data (OM moves to a new device by linking it).
- App Links: `https://om.lonunjie.org/...` links open the app once the site serves `/.well-known/assetlinks.json`
  (template: [`assetlinks.template.json`](assetlinks.template.json)).

## Check on an emulator

A manual run of the workflow, on any branch (`gh workflow run android.yml --ref <branch>`), also installs a debug-signed
APK on an emulator and runs [`ci/emulator-check.mjs`](ci/emulator-check.mjs); screenshots and logcat are artifacts.

## Build

Needs JDK 17 or newer, Gradle 8.14, and the Android SDK (platform 36). No Gradle wrapper is committed; the CI uses a pinned
Gradle.

```sh
# a development bundle from this checkout (unsigned web bundle, dev mode)
cd apps/web && node build/release.mjs --dev --no-zip --out /tmp/om-web && cd -
gradle -p apps/android :app:assembleRelease :app:bundleRelease -PomWebDir=$(ls -d /tmp/om-web/*/site)
```

For a build that may go to a store, package a **signed** web release: unpack `om-web-X.Y.Z.zip`, check it with
`node apps/web/build/verify-release.mjs <folder> --require-signed`, and pass `-PomWebDir=<folder>/site`. The GitHub
workflow does exactly this when given the release zip's address (`.github/workflows/android.yml`).

Outputs are unsigned: `app/build/outputs/apk/release/app-release-unsigned.apk` and
`app/build/outputs/bundle/release/app-release.aab`. Sign them on the operator's machine with
[`deploy/android-sign.sh`](../../deploy/android-sign.sh); no signing key is ever in GitHub.

Version: `versionName` is the version of the web release inside the app (its `bundle-manifest.json`); `versionCode` is
`(major*10000 + minor*100 + patch) * 100 + omBuild` (`-PomBuild=0..99`).

## Google Play

One command on the operator's machine builds, signs and uploads a signed web release:
[`deploy/android-release.sh`](../../deploy/android-release.sh). The account, key and first-upload steps are in
[`ANDROID_PLAY.md`](../../deploy/ANDROID_PLAY.md).
