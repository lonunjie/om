# OM Agent Instructions

> **STOP. Read the design before you plan, write or change anything here (operator rule, 2026-11-03).** The design and the
> constitution are complete and were audited several times; your job is to implement them, not to improve or extend them.
> 1. Run `python3 tools/design_gate.py needs <the paths you will touch>`. **Read your own area in full** (every document and
>    ADR of each domain whose behaviour your change alters) and **neighbouring areas by summary**
>    (`docs/design-digests/<domain>.md`, ADR-0370; the five rules are in "Design gate" point 1).
>    Exception for the constitution only (operator acceptance, 2026-11-19): run it with `--brief`, read [`CONSTITUTION_DIGEST.md`](docs/constitution/CONSTITUTION_DIGEST.md) first and use `python3 tools/constitution.py find <topic>` for detail; read an original constitution document in full only when a digest rule is cited as ambiguous, when the digest and an original seem to disagree (the original wins; report the digest error), or when the task edits constitutional text.
> 2. Do not invent product, architecture, naming, UI patterns, tiers, defaults or spending. If the design is silent or looks
>    wrong, write the question in a report and stop. Invent only when it is critical or clearly improves the system, say so
>    plainly, and get the operator's yes first. An ADR "by delegation" never amends audited text.
>    A choice that follows from constitution P-09 (easy for people, without giving up security or efficiency; ADR-0379) is not a
>    question: make it, and say so. A weaker security rule never follows from it.
> 3. Say which design documents you read, and which you did not, in every plan and report.
> Details: "Design gate" below. Last audit of drift: [`docs/reports/2026-11-03-return-to-the-audited-design.md`](docs/reports/2026-11-03-return-to-the-audited-design.md).

## Where OM is now, and how to suggest work (operator, 2026-12-18)

OM is in its **Construction** phase: internals first, **no public releases** until they are solid for most people and
the remaining work is UI and UX polish. When the first real release ships, every built feature ships on. Read
[`ROADMAP.md`](ROADMAP.md) before suggesting or planning work: it holds the phases, what is still missing for an everyday
person, the constitution points that never change, and the rules for realistic suggestions (fit the phase, no
mature-product machinery before there are users, no features held for evidence only users can produce, small jobs and
targeted tests, the full check batched before a real release). Decision record: ADR-0340.

### Dev-stage rule (operator, 2026-12-19; ADR-0347)

Maturity gates are **not release blockers** during construction, finishing and the first real releases: independent or
human audits and reviews, second independent implementations, foreign-importer evidence, real-user, real-device and
real-network runs, participant studies, live drills, continuous-fuzzing infrastructure. They belong to the **stability
phase**, when there are users and the product is final enough to be worth auditing. They stay in the gate ledger under
`stability_criteria`; do not raise them as reasons to hold a built feature back, and do not plan reviewers or second
implementations before then. What still comes before a first real release is what this repository can do itself (its
tests, CI vector replay, build guards, our own fuzz budget, the batched full check). The constitution does not move:
consent before anything leaves a device, off by default for anything that reveals something to others, and the beta line
"not independently audited; no security claims" until an independent audit in the stability phase. Plugins and bridges
come by user request after launch; their foundations stay so nothing is re-architected.

OM is SeedLife's open-source, operatorless, end-to-end-encrypted messenger. This repository is the **single source of
truth** for its design: documents, decisions, machine ledgers, specs and verification evidence. It is public on GitHub at
[github.com/lonunjie/om](https://github.com/lonunjie/om). Write everything as if a stranger will read it, because they will.

**Engineering is authorized for all twelve scopes: `core_kernel` (ADR-0169), `provider_reference` (ADR-0171), `reference_client_ui` (ADR-0172), `groups` (ADR-0177), `calls` (ADR-0217), `expressive_media` (ADR-0250), `portability` (ADR-0256), `local_delivery` (ADR-0257), `services_bots` (ADR-0258), `plugins` (ADR-0259) and `bridges` (ADR-0260) and `communities_publications` (ADR-0261).** Authorization is not release, and the later scopes carry their gate evidence as release obligations (see each ADR). Product code for that scope follows
[`docs/process/ENGINEER_START_HERE.md`](docs/process/ENGINEER_START_HERE.md). The six scopes authorized on 2026-11-23 start with their evidence harness (the wire is already frozen for communities_publications), behind capability flags that stay off in every release until their gate evidence is in. [`machine/repository_contract.json`](machine/repository_contract.json) is the authority.

**Current phase:** architecture remains pre-engineering and is amended through ADR-0166. Two parallel 2026-09-29 OpenAI lines were consolidated by ADR-0166: the independent-review line (a different-vendor review of Anthropic-authored ADR-0154–0156, giving ADR-0157 critical-prefix convergence, the DeviceHistorySnapshot/GroupHistoryBundle split and scheduled-send late binding; ADR-0158 `LanDeliveryProfile-v1`; ADR-0159 UI/UX integration; ADR-0160 V-008 wire freeze) and the Run 2–7 audit line, renumbered as ADR-0161 (terminal DeviceID revocation, mutable-record convergence, GroupHistoryBundle isolation), ADR-0162 (Omnibar/visual/theme hardening on the ADR-0159 shell), ADR-0163 (implementation-readiness and crash/retry transaction contract), ADR-0164 (dangerous algorithms and failure paths) and ADR-0165 (protocol evolution and engineering-agent guardrails). `design_open=0`; every engineering scope remains unauthorized. OpenAI-authored ADR-0157–0165 need a non-OpenAI independent reviewer; Anthropic-authored ADR-0166 needs a non-Anthropic one; the consolidated `core_kernel` brief still needs its independence review. [`verification/CLAUDE_OPUS_5_5_HANDOFF.md`](verification/CLAUDE_OPUS_5_5_HANDOFF.md) is the stable compatibility entry point. For the future engineering boundary start at [`docs/process/ENGINEER_START_HERE.md`](docs/process/ENGINEER_START_HERE.md) and [`docs/process/IMPLEMENTATION_READINESS_AND_TRANSACTION_CONTRACT.md`](docs/process/IMPLEMENTATION_READINESS_AND_TRANSACTION_CONTRACT.md). Do not bounce the repository between agents one criterion at a time.

## Part 1: Working in this repository

### Where things live

| Path | Purpose |
|---|---|
| [`SNAPSHOT.md`](SNAPSHOT.md) | current checkpoint state; update it with every checkpoint |
| `docs/constitution/`, `docs/overview/`, `docs/architecture/<domain>/`, `docs/process/`, `docs/threat-model/` | canonical design prose; basenames are unique, so refer to a doc as `` `NAME.md` `` and `tools/om_docs.py fmt` turns it into a link |
| `docs/reviews/`, `docs/checkpoints/`, `docs/research/`, `docs/reports/` | dated records: reviews, checkpoint records, references, working reports |
| `decisions/` | ADRs; every ADR is listed in [`decisions/INDEX.md`](decisions/INDEX.md) |
| `spec/` | normative schemas (`spec/protocol/`, `spec/client/`); frozen CDDL/registries go here too |
| `machine/` | machine truth (contract, file registry, ledgers, traceability, threats) |
| `verification/` | evidence: `tla/`, `bounded/`, `cbor/`, `prototypes/<gate>/`, `vectors/`, `results/` |
| `crates/` | engineering (`core_kernel`): Rust workspace `om-codec`, `om-core`, `om-wasm`; `packages/om-core-wasm` is its TypeScript binding. Status: [`2026-10-28-core-kernel-m1-status.md`](docs/reports/2026-10-28-core-kernel-m1-status.md) |
| `infra/`, `packages/om-home-wire`, `packages/om-provider-http` | engineering (`provider_reference`): the reference Home on Cloudflare (`infra/cloudflare-home`), its Home API wire layer and the Core transport adapter. Status and deploy plan: [`2026-10-28-relay-status.md`](docs/reports/2026-10-28-relay-status.md) |
| `docs/ux-design/` | **UI work starts at [`AGENT_UX_BRIEF.md`](docs/ux-design/AGENT_UX_BRIEF.md)**: the short digest of page, flow, motion, copy and device decisions, with the definition of done for any screen |
| `tools/` | [`validate_architecture.py`](tools/validate_architecture.py), [`om_docs.py`](tools/om_docs.py), [`om_drop.py`](tools/om_drop.py), [`build_manifest.py`](tools/build_manifest.py), [`layout.json`](tools/layout.json) |
| `design-drops/` | **gitignored** drop zone for design zips going out to, or coming in from, other agents |

A new file must be added to [`machine/file_registry.json`](machine/file_registry.json), or the validator fails. New doc folders need a line in the table
in [`docs/README.md`](docs/README.md).

### Checks (run before every commit)

```sh
make verify      # validator + docs check + phase-1 evidence + TLC
make check       # fast subset: validator + docs link check
make web-e2e     # browser suite, on GitHub by default (commit and push first)
```

The browser suite runs on GitHub ([`browser-tests.yml`](.github/workflows/browser-tests.yml), about 20 parallel
machines) by default (operator, 2026-12-22). It also runs every night on changed `main`, with the Android emulator and iOS
Simulator checks ([`nightly.yml`](.github/workflows/nightly.yml), ADR-0116). Use `make web-e2e-local` only when GitHub cannot be used, or to rerun one spec
while debugging.

**The operator is OM's only user (2026-12-28).** Move fast: no backwards compatibility, no migration paths or transition
periods for older builds, addresses or stored data.

**Build and test on GitHub, not on a local machine (operator, 2026-12-28).** Most of this project's work is moving to the
cloud; GitHub's runners do in parallel what takes one computer far longer. Locally, run only what is quick and targeted
(the tests of what you changed, typecheck, lint, the validator). For everything else, commit, push a branch and dispatch:
`gh workflow run verify.yml --ref <branch>` (full checks and release kit), `make web-e2e` (browser suite),
`gh workflow run android.yml --ref <branch>` (Android). Do not start a full `pnpm test`, a full wasm build or `make verify`
locally when GitHub can run it. For coding agents this is enforced: a wasm compile and a full test run are refused unless `CI` or
`OM_LOCAL_BUILD=1` is set ([`tools/web/`](tools/web/local-build-guard.mjs)). Release signing stays on the local machine that holds the agents' vault.

### Design gate (read the design before you build; operator rule, 2026-11-03)

The design is practically complete, so the usual way to go wrong is not a missing design but building from memory of it.
On 2026-11-03 a delivery plan was written from the tiers document alone and missed that the Discovery Fabric makes the
invite carry the inviter's introduction service. That cost a day of rework. The rules that stop it:

1. **Code in `crates/`, `infra/`, `packages/`, `apps/`, `spec/cddl/`, `deploy/` is design-bound.** Before you plan or change it, run
   `python3 tools/design_gate.py needs <paths>`; it prints the domains of those paths (the map is
   [`machine/architecture_map.json`](machine/architecture_map.json), `code_paths` over `domains` and `full`). How much to read
   (ADR-0370):
   1. **Own area in full:** every document and ADR of the domains whose behaviour the change alters.
   2. **Neighbouring areas by summary:** `docs/design-digests/<domain>.md`. When a summary line touches your change, read its
      source section. If a summary and an original disagree, the original wins; report the error.
   3. **Always in full, never by summary:** crypto, identity and device control, frozen wire objects, and anything that changes
      what a Beacon or another person can learn. The tool enforces this from the map (`full`).
   4. A change without a behaviour change (formatting, tests, copy) may use summaries for every area. The tool can only see
      this for test, fixture and copy files; elsewhere it still asks for the `full` domains.
   5. The trailer says which: `Design-Read: groups, crypto_1to1 (summary)`. Never claim more than was read.

   Every summary line ends with its source; `python3 tools/design_digest.py check` (in `make check`) fails when a source
   changes, until you compare the summary with it and run `design_digest.py seen <domain>`.

   A domain without a summary is read in full. Read them; a grep is not reading. (For the constitution, the digest-first rule
   in the box above applies.) Then also read any ADR that amends them ([`decisions/INDEX.md`](decisions/INDEX.md), newest first).
2. **Every code commit carries two trailers**, enforced by the `commit-msg` hook (`make hooks` installs it once per clone;
   `--no-verify` is a violation of this rule):
   `Design-Read: <domain ids>` and `Design-Departures: none | <ADR/waiver/requirement ids>`. A departure is anything that
   ships or is planned differently from a normative doc; it must cite the ADR or waiver that accepts it. If none exists,
   stop and ask the operator, do not ship the difference quietly. The trailers are an audit trail; the operator reviews them.
3. **Plans and reports about design-bound work start with "Design sources read" and say which relevant documents were not
   read.** Not having read something is acceptable if stated; claiming a design without having read it is not.
4. **When code and design disagree, the design wins until an ADR says otherwise.** Do not invent product architecture
   (new tiers, paid plans, spending, a default service, a directory) to fill a gap; record the gap in a report and ask.
5. **SeedLife's own accounts are not a product dependency.** Nothing may be designed or sized so that OM relies on money or
   settings on SeedLife's Cloudflare account; each person owns their own Home ([`CLOUDFLARE_REFERENCE_DEPLOYMENT.md`](docs/architecture/providers/CLOUDFLARE_REFERENCE_DEPLOYMENT.md),
   ADR-0043). The default Home is a labelled beta convenience (ADR-0183).
6. **No ADR changes audited design.** An "accepted by operator delegation" ADR cannot amend audited text in design-bound areas. If the
   text looks wrong or incomplete, write the question in a report and stop. What ships differently is a deviation (see the
   D1 to D12 table in [`docs/reports/2026-10-28-relay-status.md`](docs/reports/2026-10-28-relay-status.md)) citing the passage it departs from. The 2026-11-03 audit of what
   drifted is [`docs/reports/2026-11-03-return-to-the-audited-design.md`](docs/reports/2026-11-03-return-to-the-audited-design.md).

### Design drops (zip <-> repository)

External design agents (for example the ChatGPT design agent) work on zips; this repository is canonical.

```sh
python3 tools/om_drop.py export                   # HEAD -> design-drops/om-design-<stamp>-<sha>.zip
python3 tools/om_drop.py import design-drops/X.zip # merge a returned drop into the current branch
```

- `export` packages a committed ref (never uncommitted work). It adds `OM_EXPORT.json` (the base commit) and a
  `MANIFEST.json`, and validates the result before zipping.
- `import` applies the drop on a branch cut from the drop's base, commits it, tags it `checkpoint/<stamp>`, and
  **merges** it into the current branch, so concurrent repository work is kept and real conflicts are surfaced. It
  accepts both this layout and the legacy flat layout (drops up to 2026-09-24 02:29), mapped by [`tools/layout.json`](tools/layout.json).
  It then runs `om_docs.py fmt` and the validator.

**If you are an agent editing an exported drop:** edit files in place, keeping this layout. Do not create `history/`
or nest zips; git is the history. Leave `OM_EXPORT.json` unchanged. Record the checkpoint in [`SNAPSHOT.md`](SNAPSHOT.md),
[`CHANGELOG.md`](CHANGELOG.md) and a new `docs/checkpoints/CHECKPOINT_YYYYMMDD_HHMM.md`. Register new files, run
`python3 tools/validate_architecture.py` and `python3 tools/om_docs.py check`, then zip the folder as
`om-design-YYYYMMDD-HHMM-PHT.zip`.

### Workspace rules (lonunjie control plane)

This repository lives at `~/dig/lonunjie/om`, inside the SeedLife control plane (`~/dig/lonunjie`, repo `lonunjie/hq`).
When working there, read `../AGENTS.md` first for org-wide rules and registry.

- **Push cadence: auto-push.** Push to `origin` after each verified commit. Never force-push without explicit approval.
- **Memory:** there is no repo-local `memory/`. The shared store is `../memory/`; OM facts go in `../memory/topics/om-*.md`.
- **Reports:** dated writeups go in `docs/reports/YYYY-MM-DD-<slug>.md`, and move to `docs/reports/completed/` once
  executed (see [`docs/reports/README.md`](docs/reports/README.md)).
- **Artifacts stay local:** no hosted artifacts, gists or pastebins unless the operator asks for a shareable link.
- **Secrets:** never commit secrets or credentials.
- CLI tools before GUI tools; small single-purpose tools; shared logic in `tools/omlib/`.

## Part 2: Architecture rules

The architecture rules (mission, absolute rules, core interfaces, change discipline, every dated hardening, resolution and
protocol-evolution rule) are in [`AGENT_ARCHITECTURE_RULES.md`](docs/process/AGENT_ARCHITECTURE_RULES.md). **Read it before touching
`spec/`, `decisions/`, `machine/`, `crates/`, `infra/`, `packages/`, `apps/` (design-bound code: see "Design gate" above), or anything about protocol, cryptography,
security, delivery, discovery, groups or the design.** Docs-only and release-notes work does not need it, but these always apply:

- Provider names never become wire-protocol semantics; Cloudflare is a reference implementation, never a dependency.
- Never silently downgrade security; crypto upgrades are automatic and invisible; no user-facing cipher choice.
- Normal users must not need infrastructure or crypto vocabulary: could someone who cannot configure Wi-Fi still use this correctly and securely?
- Every architecture addition must answer: **Where did authority go?**
- Run `python3 tools/validate_architecture.py` before accepting a checkpoint.

### 2026-09-22 shared UI constraints

- Official PWA/iOS/Android/desktop product screens belong in shared `om-ui`; do not create independent product/security semantics in platform shells.
- Platform adapters expose capabilities/system surfaces, not messaging/security business logic.
- UI components send typed intents to Core and render returned state; never mutate cryptographic/control/provider state directly.
- Motion must be semantic, interruptible where interactive, and reduced-motion compatible; never delay core actions for animation.
- Themes are declarative data-only; no arbitrary CSS/HTML/script/WASM/native code or remote tracking assets.
- Themes cannot suppress/spoof critical security UI, focus, accessibility or external-link destination semantics.
- Accessibility regressions in shared primitives are release-blocking.
- Default UI prioritizes ergonomics/functionality and low visual noise; advanced capabilities use progressive disclosure.
- **Settings follow one progressive-disclosure design (operator, 2026-12-21).** Never add a row to the Settings list for a new feature. Every setting is registered once with a page and a tier (0 no setting, 1 page top, 2 the page's "More" fold, 3 Advanced, 4 raw editor only), starts one tier deeper than you think, and moves up only on evidence. Pages are one level deep; no global Basic/Advanced switch. Spec: [`docs/handoff/2026-12-21-settings-progressive-disclosure.md`](docs/handoff/2026-12-21-settings-progressive-disclosure.md); decision ADR-UIUX-0019; register every setting in `apps/web/src/core/settingsRegistry.ts` (a test fails otherwise).
