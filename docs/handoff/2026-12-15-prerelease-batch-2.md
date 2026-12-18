# Second batched pre-release check, 2026-12-15

> **Superseded (2026-12-18, ADR-0340):** OM is in its construction phase and makes no public release until its internals are solid. This release preparation is not to be revived; see [`ROADMAP.md`](../../ROADMAP.md).

Checked `main` at 31ca41a (the last batch passed at 9f84abc; since then 7e24ef1, e83fe3c, bd4166a, d8f954d and
31ca41a landed). Run in a cloud workspace with Node 24, the pinned Rust 1.98.1, TLC 1.7.4, Rust `cddl` 0.10.7 and
Ruby `cddl` 0.12.14.

Design sources read: none in full for this job. The two added tests follow ADR-0331 and ADR-0321 as summarised in
[`2026-12-12-crypto.md`](2026-12-12-crypto.md) and [`2026-12-12-design.md`](2026-12-12-design.md) and the Core code they exercise
(`groups/flow/keys.rs`, `flows/lan_grant.rs`); the gate domains' documents were not read.

## Results

| Check | Result |
|---|---|
| `make check` (validator, docs, registry, evolution, design-gate selfcheck, constitution, guards) | pass, except `design_gate.py audit` (below) |
| `make evidence` (phase 1, full profile) | pass, after a one-time `cargo fetch` in `verification/prototypes/v005-extensions-rust` (its build runs `--offline`) |
| `make tlc` | 93 of 93 configs as expected |
| `make core-check` (fmt, clippy native and wasm32, tests, scope engines) | pass |
| `make core-wasm` and the groups, expressive and scope wasm variants | built |
| `make web-check` (typecheck, lint, tests with every wasm variant, build) | pass: 2,164 tests, 8 skipped |
| `make web-release-check`, run alone | pass: 146 tests and 6 ledger tests, about 7 minutes |
| `make manifest`, `make registries` | pass |
| `group-transport-wire/run.sh` with both CDDL tools | pass (kind-11 frame and `FrameBodyKeyUpdate` vectors included) |
| `v004-group-wire/run.sh` with both CDDL tools | pass (kind-5 binding vectors included; result file updated) |
| Fuzz smoke, libFuzzer, 20 s per target: recovery (8), expressive (7), scope (9) | no finding |

## Added

- `packages/om-core-wasm/src/groups.test.ts`: a key update in a larger Room through two real wasm Cores (ADR-0331).
  With the switch off `update_keys` is refused `large_rooms_off`; with it on, a new Room starts on profile 4, Bob's
  own-leaf update goes as one wire per other device, Alice takes it without a drop, and text crosses both ways after.
- `packages/om-core-wasm/src/lan-async-key-transfer.test.ts`: `needsSession` is false while a session exists, on both
  sides, and for a conversation the profile does not know.
- The three fuzz crates' `Cargo.lock` files refreshed to match the workspace (they were stale).

## Needs a decision

**Design-gate audit fails on 7e24ef1.** That commit changed [`spec/cddl/group.cddl`](../../spec/cddl/group.cddl) and [`spec/cddl/group-transport.cddl`](../../spec/cddl/group-transport.cddl),
which map to `provider_deployment_supply_chain` as well, and its `Design-Read` trailer left that domain out. The commit
is on `main`, so it cannot be amended without a force-push, and `make verify` stays red until the audit has a way to
accept a record made afterwards. Proposed: a `design_gate_late_trailers` entry in [`machine/architecture_map.json`](../../machine/architecture_map.json)
(commit, domains read later, departures, note), which `design_gate.py audit` accepts and still prints by name, so the
operator sees every late record. The change to the audit was not made here: it changes how the gate is enforced, so it
waits for the operator's yes. The ids the commit added are additive and `make registries` passes.

## Still open

- Done 2026-12-18: group-migration vectors for frame kinds 7 and 8 and an in-place record, with their generator and
  CDDL checker (`verification/prototypes/group-migration-wire/run.sh`); and a two-real-wasm-Core run of the
  large-frame path, which found and fixed the 8-body send bound (ADR-0317 amendment).
- LAN: messages now cross an open channel as sealed envelopes (ADR-0336, 2026-12-18); still open: a direct-transfer
  driver in the engineering host so files move over `rest` (`lanDirectChannel`), and a run on two real devices.
- The forwarded-call browser run, and the phone measurements ADR-0332 lists.
