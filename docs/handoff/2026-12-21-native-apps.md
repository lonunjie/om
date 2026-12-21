# Native apps: Android host prepared, iOS notes, quirks and next jobs (2026-12-21)

Decision: [ADR-0355](../../decisions/ADR-0355-android-first-a-thin-host-that-packages-the-web-bundle.md) (under ADR-0178).
The PWA stays the canonical client. This note is where the next native job starts.

## What exists

| Piece | Where | State |
|---|---|---|
| Android host (WebView serving the packaged bundle as `https://om.lonunjie.org`) | [`apps/android`](../../apps/android/README.md) | builds: the first CI run on 117f086 produced an unsigned APK and AAB (about 16 MB zipped together with a dev web bundle); never run on a phone or emulator |
| Unsigned APK and AAB in CI | [`.github/workflows/android.yml`](../../.github/workflows/android.yml) | works (run 50812124520, about 10 minutes, most of it the Core wasm build); a push touching `apps/android` or a manual run starts it |
| Signing on the operator's machine | [`deploy/android-sign.sh`](../../deploy/android-sign.sh) | tested here with a throwaway key on a fake bundle (AAB path, refusal paths); the APK path needs the SDK's `zipalign` and `apksigner` and is untested |
| App Links file | [`apps/android/assetlinks.template.json`](../../apps/android/assetlinks.template.json) | template only; publish at `/.well-known/assetlinks.json` once Play shows the app-signing key |

Operator-only steps, when the operator wants them: make the upload key (command in `deploy/android-sign.sh`), open a
Play Console account (one-time fee, identity check; a new personal account must run a closed test before production),
and later the Apple Developer Program (USD 99 a year) for iOS. Nothing here needs either account yet.

## Android host quirks (WebView, not Chrome)

- **No Web Push in a WebView.** The installed PWA gets notifications; the Android app gets none while closed until a wake
  adapter exists (ADR-0152: `unifiedpush` or `persistent` first, `fcm` optional, `none` valid). The app also needs the
  `POST_NOTIFICATIONS` runtime permission (Android 13+), asked in OM's own first-run moment, not at launch. Notification
  channels (Messages, Calls, Other) are created by the host; people can then turn each off in Android settings. A call
  that rings a locked phone needs a full-screen-intent notification and, on Android 14+, Play's declaration for it.
- **Updates come only with the app.** The service worker's manifest and update checks are answered from the package, so
  a new web release reaches the app only as a new app version. Unchecked: whether the web runtime refuses a packaged
  release once its delegation expires (`update/floor.ts` checks the delegation; if it does so at every start, each app
  version must be replaced before its delegation's `expires`).
- **Sign-in pages refuse embedded web views.** Google (and so "Continue with Google" on Cloudflare) blocks sign-in inside
  a WebView. The host opens every other site in the browser, so the "Sign in to Cloudflare" setup leaves the app; the
  return needs a Custom Tab plus an App Link back into the app (or a redirect the host catches). Not built.
- **Downloads.** History export, backups and "save file" that the web app offers as a `blob:` download do not reach a
  WebView's DownloadListener as a fetchable address. Needs a host capability (a save-file bridge into the system file
  saver). File *picking* works (`onShowFileChooser`).
- **Camera and microphone** need both the web permission and Android's runtime permission; the host maps one to the other
  and grants only OM's own page. Calls in the background: Android may stop the camera and microphone when the app leaves
  the screen unless a foreground service with the `camera`/`microphone` type runs (Android 14+ rules). Not built.
- **Back button.** Android 16 with target SDK 36 uses predictive back only; the host registers `OnBackInvokedCallback`
  (back in OM's history, then leave). The web app's own in-page back (closing a sheet) is not seen by the host; if a sheet
  should close on Back, the web app needs to push a history entry for it.
- **Edge to edge.** Target SDK 35+ draws behind the system bars; the host pads the WebView by the bars and the keyboard, so
  `env(safe-area-inset-*)` stays 0 inside. Display cutouts in landscape are not handled yet.
- **Share target.** "Share to OM" from other apps needs an intent filter in the host and a page route in the web app; the
  PWA manifest has no `share_target` either (see gaps below).
- **WebView version.** The WebView is updated through Play, separately from Android. Very old WebViews lack features the
  web app needs (Trusted Types, WebRTC insertable streams); the web app's capability probe should name the problem
  rather than fail silently.
- **Storage is the app's own.** Installing the app is a new device to link (distribution strategy, "PWA-to-native
  migration"); nothing is copied from Chrome. No cloud backup or device-to-device transfer of app data.
- **Signing and Play.** Play App Signing holds the app-signing key; the operator signs with an upload key. App Links
  verification needs the app-signing key's SHA-256 in `assetlinks.json`. Android developer verification (ADR-0178
  context) applies to directly installed APKs on certified devices where it is enforced.
- **Not yet in the host:** `FLAG_SECURE` and the other Hardened controls in the capability matrix, Android Keystore
  wrapping of the device vault key, a `PlatformAdapter` bridge object for the web app to ask the host for any of the above.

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

## PWA manifest gaps (`apps/web/public/manifest.webmanifest`)

- No `share_target` (Android "Share to OM" for the installed PWA).
- No `screenshots`: Chrome's richer install sheet on Android needs at least one, with `form_factor` narrow and wide.
- No `shortcuts` (for example "New chat").
- One `theme_color` (light). A dark one needs `theme_color` meta tags with `media` in `index.html`; the manifest cannot
  hold two.
- No `related_applications` / `prefer_related_applications`. Leave it out: ADR-0178 makes the PWA canonical, and setting
  it would make Chrome push people to the store app.
- Icons: 192 and 512 `any`, one 512 `maskable`, an SVG; a 192 `maskable` and a `monochrome` icon (Android themed icons)
  are missing.
- `id` is `/`: correct, keep it fixed forever, or installed copies split.

## Next jobs, one each

1. First phone run: sign a CI APK with a throwaway key, install it (operator or the emeth batch with an emulator),
   check the first screen, a chat, a call, and a file pick.
2. Android wake adapter (ADR-0152) with notification channels and the `POST_NOTIFICATIONS` ask.
3. Cloudflare sign-in from the app: Custom Tab out, App Link back.
4. Save-file bridge for exports and backups; share target (host intent filter and `share_target` in the PWA manifest).
5. PWA manifest gaps above (screenshots, shortcuts, maskable 192, monochrome icon, dark theme colour).
6. iOS host, only when the operator decides to pay for the Apple Developer Program.
