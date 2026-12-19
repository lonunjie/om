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
   regular release rhythm; the full per-feature maturity gates before a feature reaches the stable channel.

## Leaving Construction: what an everyday person needs

"Solid for most people" means a person who cannot configure Wi-Fi can set OM up, talk to people and not lose anything.
Status as the repository shows it on 2026-12-18. ✓ built, ◐ built but never tried by real people on real phones, ✗ missing.

| Need | Status |
|---|---|
| Messages arrive reliably, in order, while the other person is offline | ◐ built (Home spool, retries, route failover); a message written a week without signal is sealed afresh when it goes out, so the Home neither refuses it nor keeps it for less than a full week (2026-12-19); a Room message still queued when another member's change moves the Room's keys is encrypted again under the new keys as the same message (2026-12-19); each device renews its Room routes at half their 30-day life, and members help a device back after a long absence (ADR-0346, 2026-12-19; a device away about four weeks or more still cannot get back, open); no real multi-day use yet |
| Setup with nothing to install: a guided free Cloudflare delivery service per person (ADR-0186, ADR-0304) | ◐ built; no non-technical person has finished it yet |
| Simple sign-up, invite links, name@domain to find people | ✓ built (name@domain on by operator decision, ADR-0290) |
| A second device: link, stay in sync, remove a lost one | ✓ built |
| Recovery when a device is lost (recovery key, recovery wait) | ✓ built |
| Backups that never leak (password-sealed history file) | ✓ built |
| Group chats (Rooms) | ✓ built, on (ADR-0335); larger Rooms on profile 4 on (ADR-0340) |
| Calls, one-to-one and group | ◐ built, on (ADR-0340); never run on real phones or a second browser engine |
| Alerts while the app is closed | ◐ built; never tried on real phones |
| Stickers and reactions | ◐ built, packaged in both release modules and on (ADR-0341); V-012 parser evidence (fuzz budget, two-implementation pack vectors) still due before the first real release |
| History import and export (your chats as a file, plain or passphrase-protected; open an archive read-only) | ◐ built, packaged in both release modules and on (ADR-0342); archive encryption reviewed by AI (ADR-0344); V-014 still needs a second independent implementation round-tripping the archive before the first real release (foreign importers are not offered) |
| Same-Wi-Fi delivery (messages, files, typing hints and key fetch with a nearby contact, each contact off until the person turns it on) | ◐ built, packaged in both release modules and on in release builds (ADR-0343); still owed: a run on two real devices over real Wi-Fi (operator) |
| Phone apps people can install from a store | ✗ the web app installs as a PWA; no native or store apps |
| Report a problem without OM sending anything itself | ✓ prefilled GitHub issue (version and browser only) |

When every row is ✓ or a ◐ that the operator accepts for the first release, OM moves to Finishing.

### After the first real release

Not needed for an everyday person to set OM up and talk to people, so they do not block Finishing
([ADR-0345](decisions/ADR-0345-plugins-and-bridges-after-the-first-real-release.md)). Engineering continues when it is the most useful
work left.

| Scope | Status |
|---|---|
| Plugins | ✗ not packageable yet (checked 2026-12-19): Core's policy engine and the settings screen are built, but nothing runs plugin code. Missing: the web plugin runtime on a separate site, the device vault signer, and a way to install a plugin from a link. Open question for the operator: which site serves plugin frames (ADR-0266 rule 10 needs a different registrable domain; the design does not say whose) |
| Bridges | ✗ not packageable yet (checked 2026-12-19): Core's bridge control, the Room views and a Matrix test adapter are built, but no bridge endpoint exists for a person to run (build plan slice 6) |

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
- **Do not ship half-baked public releases.** Building and testing continues; releasing waits for Finishing.
- **Prefer the path to a usable product.** 99.99% of people cannot install or configure software. A choice that needs a
  terminal, a server or a settings page to work is wrong for most users.
- **Be realistic about people and money.** One operator, an AI budget per week, no staff. Small jobs, one item each,
  targeted tests; batch the full check before a real release. Do not plan around reviewers, testers or users who do
  not exist yet.
- **Ask when the design is silent**, as AGENTS.md says; the design and constitution still win over this page.
