# OM on Google Play: setup and releases

OM is in beta. It has **not been independently audited, and we make no security claims**.

How to get the Android app ([`apps/android`](../apps/android/README.md), [ADR-0355](../decisions/ADR-0355-android-first-a-thin-host-that-packages-the-web-bundle.md))
onto Google Play. Store listings are optional: the web app stays the main client
([ADR-0178](../decisions/ADR-0178-pwa-canonical-store-independent-distribution.md)). Google's rules were read on 2026-12-28 and
change often, so trust Play Console over this page when they differ.

## What a build can carry

The app holds one **signed web release**. Use **0.4.2 or later**: 0.4.1 still knows the app by its old package name, so a sign-in
started in the app would not come back into it (the script warns about this). The Android host itself is built from the checkout
you run the command in.

The script refuses a web release whose signing delegation has ended.

## Your steps, once, in this order

### 1. Keep the account open

In Play Console, open **Manage account > Account details > Contact details**, verify the contact email and phone number, and save.
Do any identity or device task that the Home page shows. Google closes an old account that is not used
([Inactive accounts](https://support.google.com/googleplay/android-developer/answer/11605267)); verified contacts and an uploaded
build (step 4, internal testing counts) are what keep it open.

The developer email on your store page is public. Use one you are happy to publish.

### 2. Create the app

**Do these first.** The package name is `app.omchat`, after the domain omchat.app, and it is permanent.

- omchat.app is registered (2026-12-28) and the app runs as it (ADR-0417). It keeps a person's data under that address,
  so upload only builds made after the move.

**Create app**:

| Field | Value |
|---|---|
| App name | `OM` |
| Package name | `app.omchat` (**permanent**, it can never be changed or reused) |
| Default language | English (United States) |
| App or game | App |
| Free or paid | Free |

Give a contact email and accept the declarations, which include the Play App Signing terms. Creating the app also registers the
package name for Android developer verification
([guide](https://developer.android.com/developer-verification/guides/google-play-console)).

### 3. Make the upload key

```sh
keytool -genkeypair -v -keystore <vault>/om-upload.jks -alias om-upload -keyalg RSA -keysize 4096 -validity 10000 \
        -dname "CN=OM upload key, O=SeedLife"
chmod 600 <vault>/om-upload.jks
```

Keep the file and its password in your personal vault. Google holds the key that signs what people install
([Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756), automatic for new apps). Your upload key
only proves a file comes from you, and can be reset if lost.

### 4. Let the script upload

1. In [Google Cloud](https://console.cloud.google.com/), make a project, enable the **Google Play Android Developer API**, create a
   service account and download one JSON key for it ([getting started](https://developers.google.com/android-publisher/getting_started)).
2. In Play Console, **Users and permissions > Invite user**: give the service account's email address, app access to OM only, with
   **View app information (read-only)** and **Release apps to testing tracks**. Leave production out until you want it.
3. Save the JSON key beside the upload key and `chmod 600` it. It can release OM, so treat it like the upload key.

The first build can go up this way too: once the app exists (step 2), the API accepted its first bundle on the internal track
(tried 2026-12-29, version 0.4.2).

### 5. Add yourself as a tester

In Play Console: **Test and release > Testing > Internal testing > Testers**, make an email list with your own address (up to
100), open the opt-in link on your phone and install. The link can take a few hours to work the first time
([internal testing](https://support.google.com/googleplay/android-developer/answer/9845334)). The API can only set Google Groups
as testers, not email addresses. Internal testing needs no finished store listing and no data safety form. Google says every app
must give a privacy policy link in Play Console ([rule](https://support.google.com/googleplay/android-developer/answer/10144311));
if Console asks for it here, link the policy as in step 7 first.

### 6. Links that open the app

Play Console, **Test and release > App integrity** (app signing): copy **every** SHA-256 fingerprint shown under the app signing
key (there can be three). Put them in [`apps/web/public/.well-known/assetlinks.json`](../apps/web/public/.well-known/assetlinks.json), from
[`assetlinks.template.json`](../apps/android/assetlinks.template.json). The next web release publishes it. A file added to the
website by hand is wiped by the next staging. Until then, `omchat.app` links open in the browser.

### 7. Link the privacy policy

[`PRIVACY_POLICY.md`](play-listing/PRIVACY_POLICY.md) was approved on 30 December 2026. The web build makes it into
`https://omchat.app/privacy.html`, which is live from the first web release after that date. Put that address in Play
Console under **App content > Privacy policy**; until it is live, use the file's GitHub address.

## The computer

Signing keys and the service account key never go into this repository. The maintainers can also run a release from a private
workflow that holds the upload key as an encrypted secret.

It needs Git, unzip, JDK 17 or newer, Node 24, Gradle 8.14 and the Android SDK command-line tools
([download](https://developer.android.com/studio)), with `ANDROID_HOME` set and:

```sh
yes | sdkmanager --licenses
sdkmanager "platforms;android-36" "build-tools;36.0.0" "build-tools;35.0.0"
```

The Android Gradle Plugin (8.11.1) also asks for build-tools 35.0.0, because the app does not name a build-tools version.
Without it the build stops with "licences have not been accepted".

## Each release after that

```sh
export OM_UPLOAD_KEYSTORE=<vault>/om-upload.jks OM_PLAY_KEY=<vault>/om-play.json
deploy/android-release.sh <version> --build 1 --dry-run   # checks and builds; signs and uploads nothing
deploy/android-release.sh <version> --build 1             # asks for the keystore password, then uploads to internal testing
```

- Except for a dry run, it first stops unless the checkout's commit passed its checks ([`require-checks.mjs`](require-checks.mjs); needs `gh`).

- Give a version, a release folder or the release zip. `release-sign-and-stage.sh` keeps each new release in
  `apps/web/release/`; older ones are read from the website repository.
- Play takes each version code once. Raise `--build` to upload the same web version again.
- A track other than `internal` asks you to type its name first.
- Until the app has been published once, Play may accept only a draft: the script then says so, and you press the rollout button
  in Play Console.

## Before closed testing or the public store

Internal testing needs none of this. A wider track does.

- **Testers:** a personal account created after 13 November 2023 must first run a closed test with 12 testers for 14 days
  ([rule](https://support.google.com/googleplay/android-developer/answer/14151465)). An older account is not covered.
- **Store page:** texts and pictures in [`play-listing/`](play-listing/listing.md), plus at least two phone screenshots.
- **Privacy policy and data safety:** step 7 and [`DATA_SAFETY.md`](play-listing/DATA_SAFETY.md). Google also wants the policy, or
  a link to it, **inside the app**. The first screen links to it, but someone already set up cannot get back there, so Settings
  still needs a link.
- **Account deletion:** the policy's "Deleting your profile" section is the web link Google asks for
  ([rule](https://support.google.com/googleplay/android-developer/answer/13327111)).
- **Foreground service:** the message alerts use the "special use" type. Declare it under **App content** with a description and a
  video ([rule](https://support.google.com/googleplay/android-developer/answer/13392821)). Google may refuse it.
- **App access:** a reviewer must be able to use the app, so give an invitation link and the steps to chat as a guest.
- **User content:** OM has block and report. Google also asks that people accept terms before they post
  ([rule](https://support.google.com/googleplay/android-developer/answer/9876937)). OM has no such step, and adding one is a product
  decision that has not been made.
- **Content rating, target audience and ads:** answer in Play Console. OM has no ads.

## Not yet tried

The app has never run on a person's phone. Install the internal test on one and go through the list under "Next jobs" in
[`2026-12-21-native-apps.md`](../docs/handoff/2026-12-21-native-apps.md) before inviting anyone.
