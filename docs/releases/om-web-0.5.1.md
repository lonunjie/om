# OM web 0.5.1 (beta)

OM is in beta. It has not been independently audited, and we make no security claims.

It goes with the Android app 0.5.1. The delivery service (relay) stays at 0.7.0, so there is no Beacon update for this release.

## Before you update

- **No going back** to an older version after this update.
- **Communities:** everyone in a community needs 0.5.1 before it has more than one admin.
- **Large files sent directly:** both people need 0.5.1.

## What changed since 0.5.0

- **Calls** ring while OM is open and fill the screen, with a self view, a timer and labelled buttons.
- **Photos** you receive show as a tile; tap to see it. Nothing is fetched before the tap.
- **Large files** can go straight to the other person in pieces (ADR-0465).
- **File places:** your own phones and computers can keep files, and pass sealed pieces straight between each other (ADR-0464, ADR-0466).
- **Communities** can have more than one admin (ADR-0467).
- **Bots:** chat with one one-to-one from its link (ADR-0468). Whoever runs it reads what you write. The bot program also comes as a folder (ADR-0469).
- **Wide screens:** one search box, a rounded message box, narrower pages, and device notices you can answer.
- **Beacon updates** show one working screen until the Beacon answers.
- **Privacy policy** under Settings, Help and about.
- **Android** installs much smaller: the engine files are stored compressed.

## Limits

- Calls ring only while OM is open, and may not in the background. No switch from audio to video or speaker button yet.
- The new call screen, direct files and file places were tried in automated tests, not by hand on real phones.
