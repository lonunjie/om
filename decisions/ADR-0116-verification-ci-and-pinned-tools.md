# ADR-0116 — Verification runs in CI with pinned tools

- **Status:** Accepted
- **Date:** 2026-09-24
- **Decided by:** operator ("put a JDK and pinned TLC in verification CI")

## Decision

`.github/workflows/verify.yml` runs, on every push and pull request, the same checks as `make verify`: the
architecture validator, the docs link check, all executable evidence ([`verification/run_phase1.py`](../verification/run_phase1.py)) and TLC on every
TLA+ model. TLC runs through `tools/tlc.sh`, which refuses any `tla2tools.jar` whose SHA-1 differs from the pin in
[`verification/TLAPLUS_TOOL_PIN.md`](../verification/TLAPLUS_TOOL_PIN.md). Toolchains are pinned where CI installs them (JDK major version, Rust toolchain
file, Node major version). Evidence that CI regenerates must match the committed results, or CI fails, so recorded
evidence cannot silently drift from what the tools produce.

## Amendment (2026-09-25)

Decided by operator ("restrict CI"). CI no longer runs on every push and pull request: each run takes about 20 minutes
against the free plan's 2,000 private-repo Actions minutes per month, and one day of design commits consumed about 600.
The workflow now runs only on `checkpoint/*` tag pushes and on manual dispatch. Local `make verify` is the per-commit
check; the pinned tools, the checks run and the evidence-drift rule are unchanged.

## Amendment (2026-12-22)

Decided by the agent under the operator's delegation ("decide what's worth for the full check ... amend adr if needed").

**Decision.** The workflow also runs twice a day on `main`, skipping a commit it has already checked, as well as on `checkpoint/*` tags and manual dispatch. It
runs the targets of `make verify` on three machines. A failure is fixed or recorded the next working session; it does not
block commits. While working, run the targeted checks for what changed; running all of `make verify` locally after every
commit is no longer asked.

**Why.**
- The 2026-09-25 limit was private-repository minutes. The repository has been public since 2026-10-29, and standard
  runners are free for public repositories.
- "Local `make verify` is the per-commit check" did not hold. It takes hours on the shared build host, and on 2026-12-22
  it found a lint error, committed evidence that no longer matched its producer, and a CI workflow that could not run at
  all. Two runs a day bound that drift to about half a day.
- Not on every push, and not more often than twice a day: `main` gets 13 to 38 commits a day and a run takes about 50 minutes, so most runs would be
  superseded or report the same fault many times.
- It asks nothing of the person and gates nothing, so it fits the construction phase (ADR-0340). The batched full check
  before the first real release is unchanged.


## Amendment (2026-12-30)

Decided by operator ("We want almost all checks to be automated is possible").

**Decision.** The browser suite, the Android emulator check and the iOS Simulator check, until now started by hand, also run
once a night on `main` when it has changed ([`nightly.yml`](../.github/workflows/nightly.yml)), on standard runners, with no
secrets. The same run sends the Android build to Firebase Test Lab (real phones, free daily quota) with keyless sign-in
accepted only from `main`, once the operator has set it up. Each can still be started by hand on any branch. A failure is fixed or recorded the next working session and blocks
no commit. No release or store upload is automated by this.
