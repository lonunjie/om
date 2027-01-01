# Automated testing with free services

Written 2026-12-30, after the operator asked for almost all checks to be automated. Prices and quotas were read that day.

## Runs by itself now (GitHub, standard runners, free for a public repository)

| Check | When |
|---|---|
| `verify`: design, evidence, TLC, Rust Core, web | twice a day on changed `main` |
| `nightly`: browser suite, Android emulator, iOS Simulator, Test Lab once set up | 02:17 Manila on changed `main` |
| `android` build, `wire-cddl` | on a push that touches them |
| `release-monitor` | every 6 hours |

Emulators and simulators are not phones: no real touch, camera, push or Home Screen install.

## Real devices

| Service | What it tests for OM | What it cannot | The operator's steps |
|---|---|---|---|
| Firebase Test Lab (Google), free plan: 5 physical and 10 virtual runs a day | A robot taps through the Android app on three real phones: crashes, freezes, layout on real Android and WebView versions, with video | Get past what needs an account or an invite; two people chatting; push | Run `tools/testlab_setup.sh` once in Cloud Shell, send back the two values it prints |
| Play pre-launch report | Google's own robot on its devices: crashes, performance, accessibility and security warnings for an uploaded build | It cannot type test credentials into a sign-in inside a WebView, so it sees what is open without an account | Open Play Console, Pre-launch report, and see whether build 0.4.2 has one |
| BrowserStack open source plan (approved): Automate with 5 parallel sessions, Percy 25k, Live for 1 user; no App Live | Real iPhone Safari and Android Chrome, and desktop Safari, Edge, Chrome and Firefox, against a deployed address | The installed Android app; past the Beacon or Home Screen step; push, camera, calls | Add the repository secrets `BROWSERSTACK_USERNAME` and `BROWSERSTACK_ACCESS_KEY`, then run the `browserstack` workflow |

### The BrowserStack smoke check

[`browserstack.yml`](../../.github/workflows/browserstack.yml) runs
[`browserstack-smoke.mjs`](../../apps/web/e2e/browserstack-smoke.mjs) by hand (any HTTPS address, by default
`https://omchat.app`) or on a push to a `browserstack/**` or `claude/browserstack-**` branch, never for a pull request.
It presses "Say hi", checks the layout, and stops at the Home Screen step on the iPhone and at the Beacon step elsewhere,
so no identity or server state is created. It speaks plain WebDriver, which drives the real browsers (Playwright's Safari
and Firefox are its own builds) and needs no package. It has not run on BrowserStack yet; on 2027-01-01 the same script
passed against `https://omchat.app` through a local stand-in for the WebDriver server, in Playwright's Chromium, WebKit and
Firefox. Not used yet: Percy and Live. The local end-to-end suite is not tunnelled there.

Test Lab is deprecated and shuts down on 2027-09-30. Google's replacement, Developer Device Platform, asks for billing; decide
in mid-2027.

## Still by hand

Two real phones chatting, notifications while closed, same-network (LAN) delivery and calls. A release upload to Play internal
testing is one scripted workflow that a person starts, on purpose: nothing is released without the operator's word.

## How a failure is noticed

GitHub emails whoever last changed a schedule line when its run fails, if their notification settings for Actions allow it
(GitHub, Settings, Notifications). No such email was found in the project's connected inboxes although runs had failed, so do
not rely on it until one has arrived.

Sources: [Test Lab quotas](https://firebase.google.com/docs/test-lab/usage-quotas-pricing),
[pre-launch report](https://support.google.com/googleplay/android-developer/answer/9842757),
[BrowserStack open source](https://www.browserstack.com/open-source).
