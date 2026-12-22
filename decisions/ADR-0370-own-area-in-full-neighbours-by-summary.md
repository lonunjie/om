# ADR-0370 — Design gate: own area in full, neighbouring areas by summary

- **Status:** Accepted by operator delegation (2026-12-23). A standing rule about how agents read; it amends no audited design text.
- **Date:** 2026-12-23
- **Decided by:** the agent, under the operator's delegation of this decision.

## Context

A job read 76,000 to 120,000 tokens of design before its first edit, much of it for areas it did not change, and `groups` was not listed for group code at all. Small later fixes suffer most from the full list, so the rule is lasting, not only for the construction phase.

## Decision

1. **Own area in full:** every document and ADR of the domains whose behaviour the change alters.
2. **Neighbouring areas by summary:** `docs/design-digests/<domain>.md`. When a summary line touches the change, read its source section. If a summary and an original disagree, the original wins; report the error.
3. **Always in full, never by summary:** crypto, identity and device control, frozen wire objects, and anything that changes what a Beacon or another person can learn. The tool enforces this from the map.
4. A change without a behaviour change (formatting, tests, copy) may use summaries for every area.
5. The trailer says which: `Design-Read: groups, crypto_1to1 (summary)`. Never claim more than was read.

## How the tool holds it

- A rule in [`machine/architecture_map.json`](../machine/architecture_map.json) may name `full` domains beside `domains`. Group code, channel code and backup code have their own rules, so their own area is listed and read in full.
- A Core source file is not one area. The catch-all rule for `crates/**` is marked `fallback`: it demands crypto, identity and device control, and metadata privacy in full. A `placed` rule names one file and what that file must be read in full for, by what it holds: keys, sessions, MLS or signatures; account, device or recovery state; what is sent to a Beacon or another person; groups; channels; event time and ordering. It replaces the fallback for that file. A file nobody placed keeps all three, and so does a change that also touches one. Frozen wire definitions (`spec/cddl`, `om-codec`) keep everything. Rule 1 stands: an area whose behaviour a change alters is read in full whatever the tool prints.
- `commit-msg` refuses `(summary)` for a `full` domain, and for a domain that has no summary. Old trailers stay valid.
- The audit counts a demand for a commit only if the map in that commit's own tree already made it, so a new rule does not fail older commits, on any branch.
- A `full` mark does not apply to test, fixture and copy files. The tool cannot tell a formatting change in other files from a change of behaviour, so there it still asks for the `full` domains.
- Summaries are derived and non-normative. `tools/design_digest.py check` requires a source on every line, a size limit, and a fresh look whenever a source changes.

## Consequences

A job reads less for areas it does not change. The trailers remain an attestation: rule 1 for a domain the map does not mark `full` rests on the agent. A summary can be wrong, which is why the original wins and the always-full areas never use one.
