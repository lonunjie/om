# Play Data safety answers (draft)

Not needed while the app is only on internal testing. Answers follow Google's definitions
([form help](https://support.google.com/googleplay/android-developer/answer/10787469), read 2026-12-28) and the code as of web
release 0.4.1. Check them again for each release that adds a network call. **You sign this form, so read it.**

## Answers

| Question | Answer |
|---|---|
| Collects or shares user data? | Yes, only the item below |
| All data encrypted in transit? | Yes |
| Can users ask for data to be deleted? | Yes (in the app, and the policy's "Deleting your profile") |
| Can users create an account? | Yes. The profile is made in the app. Deletion link: the privacy policy's "Deleting your profile" |

Data type to declare:

| Type | Collected | Shared | Processed ephemerally | Required | Purpose |
|---|---|---|---|---|---|
| Personal info > Other info | Yes | No | Yes | Optional | App functionality |

It covers the Cloudflare sign-in: during setup or update, the Cloudflare access token and account list pass through OM's website to
Cloudflare. They are held only in memory for each request and never stored or logged
([ADR-0353](../../decisions/ADR-0353-setup-pass-through-on-the-web-app-site.md)). A Cloudflare account's name can contain an email
address. Declaring it is the cautious reading.

## Why nothing else is declared

| Data | Why |
|---|---|
| Messages, photos, videos, audio, files, contacts, names, location | End-to-end encrypted: only the people they are for can read them. Google says such data need not be declared |
| Public channel posts | Published by the person to their own Beacon at their request. The developer receives none |
| Files kept in the person's own Google Drive (from the release after 0.4.2) | Encrypted before they leave the device and sent to their own account at their request. The developer receives none |
| Internet address and timing seen by a Beacon or a call helper | A service the person or their friend owns, not the developer's; not used to work out location |
| Problem and abuse reports | Sent by the person on GitHub, in their browser, outside the app |
| Crash logs, diagnostics, app activity, device IDs, advertising data | Not collected |

Two judgements that Google could read differently: a Beacon is treated as the person's own server, and public channel posts as the
person's own publishing. If Play's review disagrees, declare them as collected and optional, not shared.
