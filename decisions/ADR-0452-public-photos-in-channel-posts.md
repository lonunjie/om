# ADR-0452 — Photos in channel posts, public like the posts (operator decision)

- **Status:** Accepted (operator decision of 2026-12-30: "Go with your picks", the pick being to allow photos in channel posts, public because channels are public). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-30
- **Decided by:** the operator; written by an AI session at the operator's direction.
- **Amends:** ADR-0365 ("Not in this version: Photos and files in posts"; decision 5, the 16 MiB a Beacon keeps per channel).
- **Builds on:** ADR-0444 (posters on their own Beacons), the frozen `publication-body-post` (key 1 already lists attachment references).

## Context

ADR-0365 shipped channels as text. The frozen wire already lets a post list up to 32 attachment references, so photos
need no new signed object. A channel is public: anyone with its link reads it.

## Decision

1. **The reference is inside the signed post; the file is on a Beacon.** Each photo is encrypted as an attachment
   (AES-256-GCM-SIV) and its reference, key included, is in the signed, public post. The encryption hides nothing from
   someone with the channel link. It lets every reader check that the bytes are the ones the author named, and a Beacon
   that keeps the file without reading the channel holds only ciphertext.
2. **Where the file goes.** The owner's photos go to the channel's Beacon; a poster's go to the poster's own Beacon
   (ADR-0444). The file is a publication log of its own, named by the hash of its ciphertext, in entries of 60,000
   bytes. It is uploaded before the post is signed, so a post never names a file that was not stored; if signing is
   refused, the file is removed.
3. **Always drawn again.** The app never sends the chosen file. It draws the picture again, at most 1600 pixels on its
   longest side, as WebP or JPEG of about 400 KiB, so the place it was taken and the camera's details are not published.
   Moving pictures and files that are not photos are refused.
4. **Limits.** Core: at most 4 photos a post, 1 MiB each, JPEG, PNG or WebP, with a stated width and height. The app
   writes one a post and shows up to 4. A Beacon keeps 64 MiB a channel (16 MiB before); a full channel refuses more.
5. **Taking back.** Taking a post back removes its photos' files from this device's side: the owner's from the channel's
   Beacon, a poster's from theirs (`DELETE /v1/publications/{id}/{log}`, home-api.md section 9), retried until the
   Beacon answers. The owner cannot delete a poster's file from the poster's Beacon: the post shows as taken back, and
   the file stays there, unnamed, until the poster's Beacon drops it. Deleting the channel removes its files. The same holds for a
   photo a poster sent from one device and takes back on another: only the device that stored a file may remove it.
6. **The warning.** Before a photo is posted, the composer says: "Public. Anyone with the channel link can see this
   photo, and copies they save stay". An edit changes the words only and keeps the photo.

## What a stranger with the link can do

See and save every photo not yet removed, and keep it after it is taken back. They cannot add, change or remove one
(writes need the publish capability, and the reference is signed). A poster can publish an unwanted picture until the
owner takes the post back or removes the poster.

## Where authority went

Nowhere new. A Beacon that keeps a file can withhold or keep it, and sees readers' network addresses and times, as for
posts. Reading a poster's photo asks the poster's Beacon, which the follower was already told when following.

## Consequences

- An older app shows the words only, so a photo with no words looks like an empty post.
- An older Beacon keeps 16 MiB a channel and cannot remove one file: a photo taken back stays stored, though no app
  shows it. Beacons need the update.
- The owner's Beacon uses more of its free allowance as readers fetch photos; held Beacons keep their ADR-0356 steps.
- Not built: photos in discussion previews or channel lists beyond the word "Photo", captions per photo, files other
  than photos.
