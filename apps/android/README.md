# OM for Android (thin host)

A small Android app that shows OM's own web bundle in a system WebView, at `https://om.lonunjie.org`, served from inside
the app ([ADR-0355](../../decisions/ADR-0355-android-first-a-thin-host-that-packages-the-web-bundle.md), under
[ADR-0178](../../decisions/ADR-0178-pwa-canonical-store-independent-distribution.md)). The web app (PWA)
stays the canonical client. This host adds only platform capabilities; no messaging, crypto or account logic lives in Java.

**Status: construction.** Never built on a person's phone yet. It has no notifications while closed (a WebView has no Web
Push; the wake adapter is later work), and some web features need a host bridge first. See
[`2026-12-21-native-apps.md`](../../docs/handoff/2026-12-21-native-apps.md) for what works, what does not, and the next jobs.

## What it does

- Packages a built web bundle (a release folder's `site/`) as `assets/www` and answers every request for
  `https://om.lonunjie.org/...` from it (`BundleServer.java`), with the bundle's own `_headers` (CSP and the rest).
  Addresses without a file extension get the app shell, as on the site. A missing file is a 404, never a network fetch.
- Only the site's server-side parts go to the network: `/cf-setup/` (the setup pass-through, ADR-0353) and
  `/relay-release/`. Other origins (a person's Beacon, Cloudflare's API) are reached as the web app reaches them.
- Links to any other site open in the person's browser.
- Camera and microphone: the page's request is mapped to Android's runtime permission; only OM's own page may ask.
- File picking through the system picker. Back goes back in OM, then leaves.
- No cloud backup and no device-to-device copy of app data (OM moves to a new device by linking it).
- App Links: `https://om.lonunjie.org/...` links open the app once the site serves `/.well-known/assetlinks.json`
  (template: [`assetlinks.template.json`](assetlinks.template.json)).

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

Version: `versionName` is the web version from [`apps/web/package.json`](../web/package.json); `versionCode` is
`(major*10000 + minor*100 + patch) * 100 + omBuild` (`-PomBuild=0..99`).
