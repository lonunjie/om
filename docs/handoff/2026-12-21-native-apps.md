# Native apps: Android host prepared, iOS notes, quirks and next jobs (2026-12-21)

Decision: [ADR-0355](../../decisions/ADR-0355-android-first-a-thin-host-that-packages-the-web-bundle.md) (under ADR-0178).
The PWA stays the canonical client. This note is where the next native job starts.

## What exists

| Piece | Where | State |
|---|---|---|
| Android host (WebView serving the packaged bundle as `https://om.lonunjie.org`) | [`apps/android`](../../apps/android/README.md) | builds an unsigned APK and AAB; a manual CI run also opens a debug build on an emulator; never run on a phone |
| Unsigned APK and AAB in CI | [`.github/workflows/android.yml`](../../.github/workflows/android.yml) | works (run 50812124520, about 10 minutes, most of it the Core wasm build); a push touching `apps/android` or a manual run starts it |
| Signing on the operator's machine | [`deploy/android-sign.sh`](../../deploy/android-sign.sh) | tested here with a throwaway key on a fake bundle (AAB path, refusal paths); the APK path needs the SDK's `zipalign` and `apksigner` and is untested |
| App Links file | [`apps/android/assetlinks.template.json`](../../apps/android/assetlinks.template.json) | template only; publish at `/.well-known/assetlinks.json` once Play shows the app-signing key |

Operator-only steps: see [`ANDROID_PLAY.md`](../../deploy/ANDROID_PLAY.md); and later the Apple Developer Program (USD 99 a year) for iOS. Only the Google account is needed now.

## Android host quirks (WebView, not Chrome)

- **No Web Push in a WebView.** While notifications are turned on, the host's foreground service holds the Beacon's wake
  sockets and shows a content-free notice ([ADR-0364](../../decisions/ADR-0364-android-host-bridge-and-persistent-wake.md)).
  It asks `POST_NOTIFICATIONS` from the person's tap and creates the Messages, Calls and Other channels. Alerts stop after
  the process ends or the phone restarts until OM is opened. `unifiedpush` is not built: the Home's sender refuses a
  distributor's endpoint. A call that rings a locked phone still needs a full-screen-intent notification and, on Android
  14+, Play's declaration for it.
- **Updates come only with the app.** The service worker's manifest and update checks are answered from the package, so
  a new web release reaches the app only as a new app version. Unchecked: whether the web runtime refuses a packaged
  release once its delegation expires (`update/floor.ts` checks the delegation; if it does so at every start, each app
  version must be replaced before its delegation's `expires`).
- **Sign-in pages refuse embedded web views**, so the host opens Cloudflare's in a Custom Tab. The return is an App Link;
  until [`assetlinks.json`](../../apps/web/public/.well-known/assetlinks.json) is published it lands in the browser, where a page offers one link back into the app.
- **Downloads.** A WebView drops `blob:` downloads; the page saves through the host bridge into the system file saver.
  File *picking* works (`onShowFileChooser`).
- **Location** (sharing where you are once) is mapped the same way; before 2026-12-26 the host had it switched off.
- **Camera and microphone** need both the web permission and Android's runtime permission; the host maps one to the other
  and grants only OM's own page. Calls in the background: Android may stop the camera and microphone when the app leaves
  the screen unless a foreground service with the `camera`/`microphone` type runs (Android 14+ rules). Not built.
- **Already installed.** The web app cannot yet tell that it runs inside the app (release 0.4.1 cannot), so the host marks
  the "add OM to your Home Screen" step as passed before the web scripts run. Later, `isStandalone` in
  `apps/web/src/install/useInstall.ts` can treat the host (`window.omHost`) as installed.
- **Back button.** Android 16 with target SDK 36 uses predictive back only; the host registers `OnBackInvokedCallback`
  (back in OM's history, then leave). The web app's own in-page back (closing a sheet) is not seen by the host; if a sheet
  should close on Back, the web app needs to push a history entry for it.
- **Edge to edge.** Target SDK 35+ draws behind the system bars; the host pads the WebView by the bars and the keyboard, so
  `env(safe-area-inset-*)` stays 0 inside. Display cutouts in landscape are not handled yet.
- **Share target.** The host takes `SEND` intents and the installed PWA has a `share_target`; in both the person picks the
  chat and presses send.
- **WebView version.** The WebView is updated through Play, separately from Android. Very old WebViews lack features the
  web app needs (Trusted Types, WebRTC insertable streams); the web app's capability probe should name the problem
  rather than fail silently.
- **Storage is the app's own.** Installing the app is a new device to link (distribution strategy, "PWA-to-native
  migration"); nothing is copied from Chrome. No cloud backup or device-to-device transfer of app data.
- **Signing and Play.** Play App Signing holds the app-signing key; the operator signs with an upload key. App Links
  verification needs the app-signing key's SHA-256 in [`assetlinks.json`](../../apps/web/public/.well-known/assetlinks.json). Android developer verification (ADR-0178
  context) applies to directly installed APKs on certified devices where it is enforced.
- **Not yet in the host:** `FLAG_SECURE` and the other Hardened controls in the capability matrix, Android Keystore
  wrapping of the device vault key. The page asks the host through `window.omHost` (ADR-0364).

## iOS notes (Home Screen PWA now; host later)

- Web Push works only for a web app added to the Home Screen (iOS/iPadOS 16.4+), never in a Safari tab. Each permission
  prompt needs a tap.
- No `beforeinstallprompt`: the web app can only show instructions (Share, then Add to Home Screen). The "Install OM"
  row should explain that on iPhone.
- Storage can be evicted: Safari may clear a site's storage after weeks without use; a Home Screen web app is treated
  better but still has no hard guarantee. The web app should ask for persistent storage (`navigator.storage.persist()`)
  and keep pointing people to the sealed backup.
- Safe areas: the page already uses `viewport-fit=cover`; layouts must use `env(safe-area-inset-*)` for the notch and the
  home indicator.
- A web view of a website risks App Store rejection under guideline 4.2; a host that packages its code and adds CallKit,
  push and other native capabilities is what ADR-0178 and ADR-0355 describe. The host would be WKWebView with a custom
  scheme handler serving the packaged bundle, built on GitHub's macOS runners unsigned and signed on the operator's Mac.

## Google Play (2026-12-28)

The operator's Play developer account is open again. [`deploy/android-release.sh`](../../deploy/android-release.sh) builds the
host around a signed web release, signs it with the upload key and uploads it to a track (default internal);
[`ANDROID_PLAY.md`](../../deploy/ANDROID_PLAY.md) has the operator's steps and
[`deploy/play-listing/`](../../deploy/play-listing/listing.md) the store texts, graphics and draft privacy and data safety answers.
The script has been run end to end against stand-ins for Gradle and Google with the real 0.4.1 release; **not yet on the build
computer, with a real key or against Play**. The package name is `app.omchat` (the operator picked omchat.app); the web app
has not moved, and release 0.4.1 still returns sign-ins to the old name, so the first upload waits for the next web release.
The first upload is by hand. [`assetlinks.json`](../../apps/web/public/.well-known/assetlinks.json) belongs in
`apps/web/public/.well-known/`, so a web release carries it.

Still open for a track wider than internal testing: a privacy policy link inside the app (Play requires one), screenshots, the
foreground service declaration and video, and whether OM asks
people to accept terms before posting (Play's user content rule; not designed).

## Web app manifest

Has share target, shortcuts, narrow and wide screenshots, 192 and 512 `any` and `maskable` icons and a `monochrome` icon;
the dark theme colour is a `theme_color` meta tag in `index.html`. Retake the screenshots when the welcome screen changes.
Leave out `related_applications` / `prefer_related_applications` (ADR-0178: the PWA is canonical). `id` stays `/` forever,
or installed copies split.

## Next jobs, one each

1. First phone run: sign a CI APK with a throwaway key and check a chat, a call, notifications (also with the screen off
   for hours), share, save and sign-in. The CI emulator job checks only the first screen, the bridge, Back and the file
   picker.
2. Decide whether a Home may call a UnifiedPush endpoint; then build `unifiedpush`.
3. Add [`assetlinks.json`](../../apps/web/public/.well-known/assetlinks.json) to `apps/web/public/.well-known/` once the app-signing key exists (the next web release publishes it).
4. iOS host, only when the operator decides to pay for the Apple Developer Program.
