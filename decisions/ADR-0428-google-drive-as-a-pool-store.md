# ADR-0428 — Google Drive as a store of the storage pool

- **Status:** Accepted
- **Date:** 2026-12-29
- **Decided by:** operator (Majal, 2026-12-29: "Can we add Google Drive and iCloud to the storage? Most people have them"
  and, on the recovery key opening the kept files, "yes. Just one key"). The details below are delegated.
- **Scope:** `reference_client_ui`, `provider_reference`.
- **Builds on:** [ADR-0419](ADR-0419-the-storage-pool-file-list-and-keys.md) (pieces, list, keys, caps),
  [ADR-0425](ADR-0425-the-beacon-keeps-the-pool.md), PROVISIONING_AND_BOOTSTRAP section 4 (token custody).

## Problem

Most people have no R2 bucket or NAS. Most have Google Drive.

## Decision

1. **Drive is one more store.** The same sealed pieces and sealed list, under the same names, as files in one folder
   the app makes. Nothing about the list or the keys changes, and the recovery key stays the one key.
2. **The app asks for `drive.file` only:** the files it makes, nothing else in the Drive. Google lists this scope as
   non-sensitive.
3. **Sign-in runs no Google code and leaves no lasting token.** A separate window goes to Google's authorization page
   and returns to the app's own address with an access token that lasts an hour. Google calls this flow legacy and
   recommends its own script; the app loads no third-party script (`script-src 'self'`), and the other browser flow
   needs a client secret or a server of ours. The token is held in memory only, never stored (ADR-0130 point 2), and
   is revoked when the store is removed. After the hour, or after the app is closed, the store shows "Signed out"
   until the person presses "Sign in"; kept files stay counted. If Google withdraws this flow, this decision is
   revisited.
4. **Each store has a cap** (ADR-0419 decision 6), kept in the list. Drive and S3 default to 10 GB and the person can
   change it when adding; the Beacon keeps its own cap (ADR-0425). Past a cap nothing is written there and nothing is
   deleted to make room.
5. **The OAuth client is replaceable convenience.** A build without a client ID offers no Drive. (The Android app did
   not offer it at first; see the amendment below.)
6. **iCloud waits.** It needs CloudKit, which to our knowledge needs a paid Apple Developer membership and a
   container that only its holder can make.

## Limits

Google sees the account, how many objects, their sizes and when they are written, not names, contents or keys. Not yet
tried against Google itself, only against a fake. An installed iPhone web app may open the sign-in outside itself,
where the answer cannot reach it.

## Amendment 2026-12-30: the Android app

Operator: "Why isn't gdrive active on android? It should." The app opens Google's page in the person's own browser
(ADR-0364), marked in `state` as begun in the app. Google returns to `omchat.app` in that browser, which takes the token
out of its address and offers one press back into OM, through an address only the app's package can receive. The host
hands it to the page that was waiting, without reloading it. The token passes through an Android intent on the same
phone and lasts an hour; an answer whose `state` does not match the waiting sign-in is dropped. Not yet tried on a phone.

## Where did authority go?

Nowhere new. Google keeps sealed bytes it cannot read and can only lose, withhold or refuse them.
