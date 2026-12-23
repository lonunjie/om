# Recovery status and linking after a recovery: code review — Claude Opus 5.6, 2026-12-24

- **Reviewer:** Claude Opus 5.6 (`claude-opus-5-6`), ADR-0167 operator review model. Not vendor-independent, and **not a specialist sign-off**.
- **Disclosure:** this session wrote none of the reviewed changes. It wrote the fix for F-1 below, which nobody else has reviewed yet.
- **Tree:** `6c2cbf36..f2f0d6a0`.
- **Scope:** the changes in `crates`, `infra/cloudflare-home`, `apps/web/src/core`, `packages/om-ui/src/recovery` and `packages/om-ui/src/devices`, with ADR-0374, ADR-0375 and the 2026-12-24 amendments of ADR-0225 and ADR-0234. No gate is passed or changed by this record.
- **Brief:** look for a device that trusts a recovery it should not, "on" without a verified record, record writes that loop, leak timing or drop contacts wrongly, and states that strand a person. Break, do not confirm.

## Design read

In full: the documents and ADRs the design gate lists for `crypto_1to1`, `identity_control_recovery` and `metadata_privacy`; ADR-0167, 0199, 0374 and 0375; the two amendments; the constitution digest; the summaries of `discovery_first_contact`, `relay_reachability` and `time_ordering_events`.

Not read: the listed documents of `client_endpoint_distribution`, `constitution_governance` (other than the digest), `groups` and `ux_accessibility_personalization`, except those shared with the areas above; the summary of `provider_deployment_supply_chain`; ADR-0190, 0195, 0202, 0203, 0207, 0226, 0229 and 0372. The group and interface parts were therefore checked against ADR-0374 and ADR-0375 only.

## Findings

| ID | Severity | Finding | Resolution |
|---|---|---|---|
| F-1 | Medium | A Home's "too large" answer to a write for an **earlier** account state marked the **current** state as too large. A main device that only reads the record then stopped reading and said so until the account changed again, although another device had saved the record (`recovery_put_refused` in `recovery_writer.rs`) | Fixed. The test failed before the fix with `TooLarge` |
| F-2 | Medium | A dead end that linking after a recovery makes reachable. After a co-signed recovery, a person can add a second main device before replacing the safety code. The first device then says that recovery needs a new safety code, and `ReplaceRecoveryKey` answers `AuthorizeWithDevice` ([`recovery_rotate.rs`](../../crates/om-core/src/flows/recovery_rotate.rs), line 60). The app says to approve on another device, but no such approval is built for this change. The way out, removing the second main device first, is not named | Fixed the same day: a second main device is refused until the code is replaced, and the app says so first (ADR-0374, amendment). An account that already has two is a known limit there |
| F-3 | Medium | The "too large" state of ADR-0375 section 3 is not reached from a Home's answer in the web app: the provider turns `payload_too_large` into `invalid` ([`provider.ts`](../../packages/om-provider-http/src/provider.ts), line 249). The person sees "needs attention" and a "Try again" that cannot work, and the same bytes go out daily. Matters only for a Home with a limit below the format's own. From reading; the Core tests inject the answer directly | Fixed the same day: the answer to a record write is now `too_large`. A provider test failed before the fix |
| F-4 | Low | When a **refresh** is refused as too large, a verified record of the current state still exists, but the status turns to "too large" and refreshing stops until the account changes. With no change, the Home drops the record 400 days after its last write. A probe showed one write in more than 400 days | Fixed the same day: the saved record keeps the status, and refreshing goes on (ADR-0375, amendment). The test failed before the fix with `TooLarge` |
| F-5 | Low | When the last acknowledged record names a state outside the device's own chain, "Try again" answers as done and sends nothing: the early return in `maintain_recovery_record` comes before both the resend and the read. A probe with an injected state confirmed it; the next account change did not clear it either | Fixed the same day: the device reads the record once a day or when asked, and settles by what it verifies (ADR-0375, second amendment). Four tests failed before the fix |
| F-6 | Low | Linking is also refused for more than four recoveries in the chain, and for a chain that no longer starts at the first state. The person then reads that the account came back "with your safety code alone", which can be untrue (`recoveredAlone`) | Fixed the same day: these cases have their own answer and words (ADR-0374, second amendment). The new test covers a chain without its first state; more than four recoveries was not run |

## Tried without finding a fault

- **Trust in a recovery.** Evidence left out, altered or repeated, evidence for another chain, and a recovery by the code alone: the new device credits zero seconds, the policy floor of 24 hours is enforced when the policy is read, the account must match the one offered, and every evidence entry must name a link of this chain.
- **"On".** The reading device needs a record that its kit opens, with the kit's epoch and a lineage that verifies against its own chain up to the current state. An older record from the Home is not evidence. A Home can replay an older refresh of the **same** state; that hides newer contacts and not the account.
- **Loops and timing.** Reads are at most hourly and stop on evidence; refused writes go daily or when asked, and never twice at once. A message alone changes the record only above 256 contacts, at most daily.
- **Replacing the code with two main devices** is refused before anything changes, so it leaves no device with an outdated kit.

## Re-executed

| Command | Outcome |
|---|---|
| `cargo test -p om-core --test device_link --test device_link_after_recovery --test device_link_bad_dossier --test recovery_writer` | pass with the fix (31 in `device_link`, with the new test); three temporary probes for F-2, F-4 and F-5 ran in the same files and were removed |
| `cargo test -p om-core --features groups-openmls --test groups_carriage_2b` | 113 pass |
| `vitest run` on `recovery.test.tsx` and `devices.test.tsx` | 32 pass |
| `vitest run test/recovery.unit.test.ts` in the Cloudflare Home | 37 pass |

## Limits

The fixes for F-2 to F-6 were made after this review and have not been reviewed.

The author and the reviewer are models of one family and may share blind spots. No browser, real Home or real network was used. The changes for typed drafts in `apps/web/src/core` were read, not run.
