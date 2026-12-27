# State for the next agent, 2026-12-27

OM is in its construction phase ([`ROADMAP.md`](../../ROADMAP.md)). **Do not release or sign** unless the operator asks.
Start from [`AGENTS.md`](../../AGENTS.md); the long list of screen and flow items is the
[orchestrator checklist](2026-12-22-orchestrator-checklist.md).

## Released

Web 0.4.1 and Beacon (relay) 0.6.0, from `c4aa4728` ([public log](../../deploy/release-log/public-log.jsonl)).

## On main, not released

- Ask your other device to put a file back (`e0fef2a`).
- Your own devices no longer ring each other (`466e75b`, ADR-0408).
- A chat read on one of your devices is read on the others (`825a8be`).
- Keyboard focus stays after a switch, a list or Forward (`65dc6e5`).
- Beacon settings and setup pages say "Beacon" (`f1faae3`); invitee screens still never do.
- A group message that arrives after the Room moved on is read (`bad8ec7`, ADR-0121 rule 4).

## Tests

Desktop Chrome, Firefox and WebKit, and the phone sizes of Chrome and WebKit, run on GitHub
([`browser-tests.yml`](../../.github/workflows/browser-tests.yml)). Flaky on `825a8be` to `f1faae3`, passing on retry or
in another run: WebKit group and starred messages that do not arrive in time (`groups-live-rooms`,
`groups-live-moderation`, `starred`), Firefox `page.goto` timeouts (driver), one Chromium screenshot protocol error.
The late-epoch loss fixed in `bad8ec7` could be behind some of the WebKit ones; this is inferred, not shown.

Browsers cannot be downloaded in the cloud workspace, so browser runs and screenshots come from GitHub only. Local Node
22 fails a few unit tests that pass on Node 24. A full Core build fills the disk unless `CARGO_INCREMENTAL=0` and
`CARGO_PROFILE_DEV_DEBUG=0`.

## Open

| Item | Waits on |
|---|---|
| Getting back files other people sent you, on a second device | the operator's yes to an option in [the design note](../reports/2026-12-27-files-others-sent-on-a-second-device.md); it needs a new read capability, and a frozen object has no field for it ([ADR-0407](../../decisions/ADR-0407-a-file-asked-for-again-from-your-own-device.md)) |
| Calls with more than 4 people | a Realtime scope ID (ADR-0381) |
| WebKit delivery flakes above | someone to trace one from a failed run's recording |
| Kept past-epoch secrets make the group store bigger in very large Rooms (profile 4, off by default); not measured | a measurement before larger Rooms are turned on |
| Two-phone and two-device LAN tests, calls on real phones | the operator's devices |

## Next steps

1. Look at the latest `browser-tests` and `verify` runs on main.
2. Take open rows from the checklist that need no operator decision and no real phone.
