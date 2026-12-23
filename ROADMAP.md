# OM roadmap

How OM gets from where it is to a messenger people actually use. Decided by the operator on 2026-12-18 and recorded in
[ADR-0340](decisions/ADR-0340-construction-phase-every-built-feature-on.md). Every agent working in this repository reads this before
suggesting work. Phases move on evidence, not on dates.

## Where OM is now: Construction (since 2026-12-18)

We are still building the internals. Like a house under construction, we do not invite guests yet.

- **No public releases.** 0.2.0 stays the published beta. 0.2.1 was frozen and is not released; no 0.2.2 is prepared.
  Version numbers in the repository are internal labels.
- Every built feature is on in production and release builds (`apps/web/src/core/canary.ts`), so the first real release
  needs no switch-flipping. Features that are built but not yet packaged for a release build are listed in ADR-0340
  decision 7.
- Maturity evidence (phone measurements, a second browser engine, real-device runs) is gathered after the first real
  release, from real users. It is not a reason to keep a feature out.
- **Dev-stage rule ([ADR-0347](decisions/ADR-0347-dev-stage-maturity-gates-belong-to-the-stability-phase.md)).** Independent or
  human audits and reviews, second independent implementations, foreign importers, participant studies, live drills and
  continuous fuzzing are stability-phase work, not blockers for construction or the first real releases. They stay in the
  gate ledger as `stability_criteria`. An audit of a product nobody uses, and that is not final, is wasted money.
- The full pre-release check (`make verify` with TLC, web tests, format checkers, fuzz) runs once, before the first real
  release. Day to day, run the targeted tests for what you changed.

## The phases

1. **Construction (now).** Internals: delivery, devices, recovery, Rooms, calls, setup. No public release.
2. **Finishing.** Internals are solid for most people; the work left is UI and UX polish. The first real public release
   happens here ("invite guests"), with every built feature on. Feedback comes through GitHub issues and discussions
   (Settings > Help and feedback).
3. **Growth.** Scale and reach: bigger Rooms, staying inside the Cloudflare free tier per person, phone apps in the
   stores, invites, name@domain discovery at scale.
4. **Stability.** Stable, Beta and Dev channels; a Labs page and flags-style settings; an independent security audit; a
   regular release rhythm; the full per-feature maturity gates before a feature reaches the stable channel. The gates'
   `stability_criteria` (independent reviews, second implementations, foreign importers, real devices and users) are due
   here (ADR-0347).

## Leaving Construction: what an everyday person needs

"Solid for most people" means a person who cannot configure Wi-Fi can set OM up, talk to people and not lose anything.
Status as the repository shows it on 2026-12-18. ✓ built, ◐ built but never tried by real people on real phones, ✗ missing.

| Need | Status |
|---|---|
| Messages arrive reliably, in order, while the other person is offline | ◐ built (Home spool, retries, route failover); a message written a week without signal is sealed afresh when it goes out, so the Home neither refuses it nor keeps it for less than a full week (2026-12-19); a Room message still queued when another member's change moves the Room's keys is encrypted again under the new keys as the same message (2026-12-19); each device renews its Room routes at half their 30-day life, and members help a device back after a long absence (ADR-0346, 2026-12-19); a device away four weeks or more sends its fresh route to its contacts in the Room over the 1:1 chat and is back in (ADR-0351, 2026-12-19); 1:1 chats no longer stop at day 90: each device renews its routes and delivery keys at half their life and sends the renewal again until the contact has it (ADR-0350, 2026-12-19); when both phones were off for months and every key ended, a fresh invite or an address look-up between the same two people brings back the same chat with its history (ADR-0352, 2026-12-19); no real multi-day use yet |
| Setup with nothing to install: a guided free Cloudflare delivery service per person (ADR-0186, ADR-0304) | ◐ built; no non-technical person has finished it yet. Walked from the code on 2026-12-19 ([sticking points](docs/handoff/2026-12-19-guided-cloudflare-setup-sticking-points.md)): a reloaded tab reopens on the setup step, an address pasted without https:// or a pasted setup page is handled, a just-finished deployment gets "wait a minute and check again", a missing setup value says where to set it. Settings (adding or moving to another delivery service) has the same fixes since 2026-12-19. No GitHub or GitLab account: ADR-0349 chose a Cloudflare sign-in from the app (the OAuth installer the design already names) over claim deployments and pasted tokens; the operator registered OM's public Cloudflare client on 2026-12-19 (private for now); first run and Settings offer "Sign in to Cloudflare" with the account-wide wording, the return, the account choice and the progress and failure lines, and the release script publishes the signed relay release at `/relay-release/` on the web origin. Not tried on a real account yet: the first private test needs the next web release from emeth, and whether Cloudflare's API accepts requests from a web page is unchecked. Still open: the published deploy template is older than the repository's (operator release step), and a setup value from another device passes the check |
| Simple sign-up, invite links, name@domain to find people | ✓ built (name@domain on by operator decision, ADR-0290) |
| A second device: link, stay in sync, remove a lost one | ✓ built |
| Recovery when a device is lost (recovery key, recovery wait) | ✓ built |
| Backups that never leak (password-sealed history file) | ✓ built |
| Group chats (Rooms) | ✓ built, on (ADR-0335); larger Rooms on profile 4 on (ADR-0340) |
| Calls, one-to-one and group | ◐ built, on (ADR-0340); never run on real phones or a second browser engine |
| Alerts while the app is closed | ◐ built; never tried on real phones |
| Stickers and reactions | ◐ built, packaged in both release modules and on (ADR-0341), listed in the beta declaration (ADR-0347); the fuzz budget runs in the batched pre-release check; two-implementation pack vectors are stability-phase work |
| History import and export (your chats as a file, plain or passphrase-protected; open an archive read-only; repack an old archive to the newest format) | ✓ built, packaged in both release modules, on and listed in the beta declaration (ADR-0342, ADR-0347); archive encryption reviewed by AI (ADR-0344); repack added (ADR-0348); a second independent implementation and foreign importers are stability-phase work |
| Same-Wi-Fi delivery (messages, files, typing hints and key fetch with a nearby contact, each contact off until the person turns it on) | ◐ built, packaged in both release modules and on in release builds (ADR-0343); still owed: a run on two real devices over real Wi-Fi (operator) |
| Phone apps people can install from a store | ◐ the web app installs as a PWA. Android host prepared (ADR-0355, 2026-12-21): a thin WebView app that packages the signed web bundle, built unsigned in GitHub Actions and signed on the operator's machine; never built on a phone yet, no notifications while closed, no store account. iOS uses the Home Screen PWA ([native apps note](docs/handoff/2026-12-21-native-apps.md)) |
| Report a problem without OM sending anything itself | ✓ prefilled GitHub issue (version and browser only) |
| A short in-app Help page "What OM is made of" (the app, your Beacon, your keys) in plain words, so nobody has to guess what the pieces are (operator, 2026-12-21) | ✓ built: Settings > Help and about, a row that opens in place, with the beta line (ADR-UIUX-0019, 2026-12-21). Beside it, under More, Support OM: invite someone, an editable public post with a link to OM's site, other ways to help, and a donation row that stays hidden until the operator sets a link |
| Invited person chats first on the inviter's Beacon, then finishes setup in one sign-in (ADR-0354) | ◐ built end to end (relay guest passes, join screen, bar after 1 hour, sending waits after 24 hours, finish moves everything); never tried by a real person. The owner's Guests list, "Already using OM on another device?", the first-reply timing of the bar and the closing of everything a guest made after 30 days are built (2026-12-22) |

When every row is ✓ or a ◐ that the operator accepts for the first release, OM moves to Finishing.

### After the first real release

Not needed for an everyday person to set OM up and talk to people, so they do not block Finishing
([ADR-0345](decisions/ADR-0345-plugins-and-bridges-after-the-first-real-release.md)). They come **by user request after launch**
(operator, 2026-12-19): we have no users yet. The platform keeps their foundations (Core's policy engine and bridge control,
the frozen wire, the scope contracts), so adding them later needs no re-architecture.

| Scope | Status |
|---|---|
| Plugins | ✗ not packageable yet (checked 2026-12-19): Core's policy engine and the settings screen are built, but nothing runs plugin code. Missing: the web plugin runtime on a separate site, the device vault signer, and a way to install a plugin from a link. Open question for the operator: which site serves plugin frames (ADR-0266 rule 10 needs a different registrable domain; the design does not say whose) |
| Bridges | ✗ not packageable yet (checked 2026-12-19): Core's bridge control, the Room views and a Matrix test adapter are built, but no bridge endpoint exists for a person to run (build plan slice 6) |

## Planned next (operator, 2026-12-21; none of this is built)

Focus is frictionless Cloudflare Beacons first; other providers later. These are plans, not commitments to a date.

- **Built 2026-12-21: free-usage tracker ([ADR-0356](decisions/ADR-0356-free-use-ring-batched-counter-on-every-owned-beacon.md)).** Every Beacon with owner admission counts its own Worker and storage requests for the UTC day, in batches (about one meter call per 16 requests; never a Cloudflare token), and holds work back in steps: photos and files from 90%, new messages from 97%, keeping the rest for reading what has arrived. Settings > Your Beacon shows a ring, "Today: 12% of your free use"; a tap opens the figures and when it starts again. A quiet notice from 80%, another when photos and files wait, a plain one when new messages wait. Only the device with the owner's setup secret reads it. Not built: a paid option at 100% (needs the operator's call: it would be a new spending setting), and a real-browser check of the ring. Stored data and rows written are counted since 2026-12-22.
- **Built 2026-12-22: Beacon updates ([ADR-0358](decisions/ADR-0358-update-your-beacon-from-the-app-with-the-setup-sign-in.md)).** Settings > Your Beacon shows "Update your Beacon" when a newer signed relay release exists: one tap and the setup sign-in, on the free plan, with no stored Cloudflare credential. "Repair your Beacon" does the same for one that has stopped answering. Releases are on Sigstore's public log and [`deploy/monitor/`](deploy/monitor/README.md) is ready for outside monitors; two independent ones are still needed. It appears once relay 0.5.0 or later is signed and published. Not yet tried on a real Cloudflare account. Later: updates without the tap, which need two transparency monitors and the operator's decision on a stored one-Worker token.
- **Built 2026-12-22: one alerts area ([ADR-0359](decisions/ADR-0359-one-alerts-area-at-the-top-of-the-chat-list.md)).** The top of the chat list shows one alert at a time from one registry: free-use steps, a ready Beacon update and the guest setup bar.
- **Built 2026-12-22: message requests and undo ([ADR-0360](decisions/ADR-0360-message-requests-by-how-they-reached-you-undo-and-fewer-cards.md)).** Public-address requests have their own page, Accept and Block can be undone for 10 seconds, and an ignored request can be shown again.
- **Built 2026-12-22: invites add by themselves ([ADR-0361](decisions/ADR-0361-own-invites-add-their-first-user-and-the-undo-shows-its-time.md)).** No second yes for your own invite (a switch on each), a visible undo countdown that survives leaving OM, and Block before the other side has connected.
- **Hosted Beacon option.** A provider-neutral hosting slot, so a person who does not want their own Cloudflare account can choose a hosted Beacon from any provider that meets the same wire.
- **Groups past 512 devices.** Fan-out through one Beacon the admin chooses, up to 2,000 devices ([ADR-0332](decisions/ADR-0332-home-fan-out-for-larger-rooms.md)); designed, not built.
- **Public groups (operator, 2026-12-23; needs its own design first).** Anyone can read and join, thousands of people, no end-to-end encryption because the content is public, and the screen says so. Direction to examine: a signed public log like a channel's, but with many writers admitted by the group's admins; older pages served as static files, which Cloudflare serves without counting requests, and only the newest page through the Beacon. Open points: who may upload static files without a stored Cloudflare key, spam, moderation and takedown, what readers reveal. SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION asks for a reviewed security, abuse and metadata design before any open public group.
- **Group or channel, private or public: four things, named the same way everywhere (operator, 2026-12-23).** A group is where members talk; a channel is where a few post and others read. Private group: built. Private announcements: built as a group where only admins send, so members see each other and the group size limit holds. Public channel: being built (ADR-0365). Public group: the entry above; it is not a channel, even if both keep signed public pages underneath.
- **Private channels (idea, needs its own design).** A channel's pages, encrypted. The owner gives each follower the key over their one-to-one chat; followers do not see each other, and the Beacon cannot read the posts. Taking a follower out means a new key to all the others, one small message each. A follower can still pass on what they read.
- **Encrypted groups of thousands (ideas, need their own reviewed design).** Limits today: 512 devices, 2,000 with fan-out, and 512 people by the frozen group object. Past that ADR-0314 decision 6 names two ways:
  - *Many small groups under one roof.* Members sit in ordinary MLS groups of about 200, each on a volunteer's Beacon. A core group makes one shared message key and hands it to each small group; a message is encrypted and signed once. A removal costs one ordinary change in one small group and one key message to each group. It needs no new cipher, but the key hand-over is a new protocol, forward secrecy is only as fine as the key changes, and it depends on enough core devices being online.
  - *Partial MLS* ([draft-ietf-mls-partial](https://datatracker.ietf.org/doc/draft-ietf-mls-partial/)): members hold only their own path of the tree. An unfinished draft; look again when it is final and in OpenMLS.
  - With thousands of members, encryption keeps out the Beacon and the network, not a member who copies what is said. The screen has to say so.
- **Native apps.** Android first, then iOS. Android host prepared (ADR-0355); next jobs in the [native apps note](docs/handoff/2026-12-21-native-apps.md).
- **Second invite origin and app choice** (ADR-0130): an invite landing that offers the native app and a second independent web origin.
- **Opt-in first-run measurement** of button wording, off by default, consent before anything leaves the device.
- **Built 2026-12-21: guest closure notice and typed moved answer (R-266, PC-D06).** An ended guest's mailbox keeps working for 30 days, says when it closes on every drain (the guest's app shows "Finish setting up by <day>"), answers deposits `moved` once the guest released its place after moving (the sender keeps the message for the contact's next route), and then closes with `revoked`. Binding: [`home-api.md`](spec/protocol/home-api.md) 3.4 rule 7, ADR-0354 amendment. Not covered: a browser e2e of the notice, and closing a guest's key pools, descriptors and introduction services.
- **Translations made easy and crowd-sourced (later, not now).** Move all UI text out of the `copy/en.ts` functions into a standard message format (ICU MessageFormat in JSON, with plurals and placeholders), keyed so a translator never touches code. Host it on Hosted Weblate (free libre plan), synced to the repo by pull requests, open to anyone, with trusted reviewers approving each language. First languages: Spanish and Chinese (Simplified), then other large ones (Hindi, Arabic with right-to-left layout, Portuguese, French). Safeguards, because a bad translation could mislead people:
  - AI first drafts are allowed but marked for review.
  - Security and consent strings (keys, recovery, warnings, what your Beacon can see, guest disclosure) need two independent native-speaker approvals from trusted reviewers; trust is earned by a track record of accepted translations.
  - An automated AI back-translation compares each sensitive string's meaning with the English and blocks mismatches; machine checks reject any translation that adds or changes a link, number, placeholder or code.
  - An unreviewed sensitive string shows in English, never in an unchecked translation.
  - Operators approve the release diff using the back-translations; people can report a bad translation from the app.
  - An in-app "Improve this translation" link opens the string in Weblate. The best wording is chosen by Weblate suggestions and votes plus per-language reviewers, so no usage data is needed.
  - Anyone may request a new language. It stays hidden behind "Show languages in progress" until most strings are translated and all sensitive strings are reviewed.
- **Built 2026-12-21: profile photo, never required ([ADR-0357](decisions/ADR-0357-optional-profile-photo-sent-only-to-contacts-in-session.md)).** Guest join stays name only. After the guest's first sent message, one gentle in-chat card ("Add a photo so <inviter> knows it's you", big Add photo, small Not now; it does not return for a week after Not now). On a person's own setup, the name screen has an optional tappable photo circle; Settings > Profile has the same circle. The photo is made small on the device (256 pixels, under 32 KiB, metadata dropped) and sent only to contacts inside their end-to-end encrypted chats; no photo stays initials. Not built: the photo on the person's other devices, in backups and exports, and a real-browser check of the picker and the card.
- **Screen-reader pass** over the new screens (landing, join, loader, guest bar, Guests list, alerts ask) with a real screen reader.
- **Two-phone test of the guest journey** on om.lonunjie.org after release: one phone invites, another opens the link.

## What never changes, in any phase

- **Nothing leaves a device without the person's consent.** A crash or usage report, when built, is off by default and
  asks each time, or sends automatically only after the person turns on "always send".
- Settings that reveal something start off (link previews, for example).
- The line "not independently audited; no security claims" stays until a reviewer independent of the authors audits OM.
- Release root keys live only in the operator's personal vault. Signing and publishing are the operator's steps.
- No user-facing cipher choice; crypto upgrades are automatic (see [`AGENT_ARCHITECTURE_RULES.md`](docs/process/AGENT_ARCHITECTURE_RULES.md)).

## Rules for agents suggesting work

The operator asked for these after suggestions that ignored where OM is. Judge every suggestion against the phase and
the real world.

- **Fit the phase.** Do not propose mature-product machinery before there are users: Labs pages, release channels,
  staged rollouts, per-feature release evidence, phone measurements as blockers. That belongs to Stability.
- **Do not hold a feature for evidence only users can produce.** If it is built and works, it ships on with the next real
  release; the evidence comes after.
- **Do not apply mature-product gates now.** No independent audit, human review, second implementation or foreign
  importer is planned or required before the stability phase (ADR-0347). Do not keep re-raising them.
- **Do not ship half-baked public releases.** Building and testing continues; releasing waits for Finishing.
- **Prefer the path to a usable product.** 99.99% of people cannot install or configure software. A choice that needs a
  terminal, a server or a settings page to work is wrong for most users.
- **Be realistic about people and money.** One operator, an AI budget per week, no staff. Small jobs, one item each,
  targeted tests; batch the full check before a real release. Do not plan around reviewers, testers or users who do
  not exist yet.
- **Ask when the design is silent**, as AGENTS.md says; the design and constitution still win over this page.
