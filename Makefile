# OM design repository tasks. `make help` lists them.
PY ?= python3
# The repo pins its Rust toolchain in rust-toolchain.toml; Homebrew's cargo ignores it, so prefer rustup's shims.
ifneq ($(wildcard /opt/homebrew/opt/rustup/bin),)
export PATH := /opt/homebrew/opt/rustup/bin:$(PATH)
endif

.PHONY: help constitution design-digest tests hooks design-gate core-check core-wasm core-guard web-guard web-check web-release-check web-e2e web-e2e-local check verify verify-drop validate docs docs-check file-registry evidence evidence-drop tlc export import reuse registries manifest bundle preflight preflight-drop preflight-full

help: ## list targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

check: validate docs-check file-registry evolution design-gate constitution design-digest web-guard core-guard ## fast checks: validator + docs links + current file registry + protocol-evolution policy

verify-drop: preflight-drop evidence-drop check manifest ## fresh design-drop checks; no Git history or heavyweight toolchain required

verify: preflight-full evidence tlc check core-check core-wasm web-check web-release-check manifest registries ## full Git-repo verification including Rust/TLC and history immutability

preflight: ## report verification-tool availability without changing evidence
	$(PY) tools/verify_preflight.py --profile report

preflight-drop: ## require the portable tools used by verify-drop
	$(PY) tools/verify_preflight.py --profile drop

preflight-full: ## require Git history + Rust/Java/bootstrap tools used by full verify
	$(PY) tools/verify_preflight.py --profile full

design-gate: ## every code path maps to a design domain (machine/architecture_map.json code_paths)
	$(PY) tools/design_gate.py selfcheck
	$(PY) tools/design_gate.py audit

constitution: ## constitution digest: sources resolve, ids unique, within word budget, machine/constitution_index.json and adr_index.json current
	$(PY) tools/constitution.py check

design-digest: ## design summaries: sources resolve, within word limit, unchanged since last looked at (ADR-0370)
	$(PY) tools/design_digest.py check

tests: ## unit tests for tools (tests/)
	$(PY) -m unittest discover -s tests -v

hooks: ## install the design-gate commit-msg hook for this clone (shared by its worktrees; global hooks keep running)
	@if [ "$$(git config --local core.hooksPath)" = tools/hooks ]; then git config --local --unset core.hooksPath; fi
	install -m 755 tools/hooks/commit-msg "$$(git rev-parse --git-common-dir)/hooks/commit-msg"

core-guard: ## Rust Core guard: no test-only provider reachable from production, no stray unsafe (no toolchain needed)
	$(PY) tools/core_guard.py

core-check: ## core_kernel: cargo fmt + clippy (native and wasm32) + tests (replays the W0 corpus and V-001 vectors), plus the scoped engineering reducers
	cargo fmt --all --check
	cargo clippy --workspace --all-targets -- -D warnings
	cargo clippy -p om-wasm --target wasm32-unknown-unknown -- -D warnings
	cargo test --workspace
	# The scoped engineering reducers are off by default (ADR-0268), so check and test them explicitly.
	cargo clippy -p om-core -p om-wasm --all-targets --features om-wasm/scope-engines -- -D warnings
	cargo test -p om-core -p om-wasm --features om-wasm/scope-engines
	# The bot code exactly as both release modules carry it (ADR-0448), without the engineering scopes.
	cargo test -p om-core --features services --test groups_bot --test groups_bot_paused
	cargo test -p om-core --features services,groups-openmls --test groups_bot --test groups_bot_paused
	# A new safety code with two main devices: gated, refused by a production build (ADR-0459).
	cargo clippy -p om-core --all-targets --features recovery-replace-quorum -- -D warnings
	cargo test -p om-core --features recovery-replace-quorum --lib controller_
	cargo test -p om-core --features recovery-replace-quorum --test recovery_replace_quorum --test device_link --test recovery_replace

core-wasm: ## core_kernel: build packages/om-core-wasm/dist/om_wasm.wasm (release, wasm32-unknown-unknown) and re-run the marker guard
	pnpm --filter @om/core-wasm build:wasm
	$(PY) tools/core_guard.py

web-guard: ## web workspace guard: no remote subresources, inline scripts, or harness import in app code (no Node needed)
	$(PY) tools/web_guard.py

web-e2e: ## browser suite on GitHub, the default (pushed commit, 20 machines); waits for the result
	sh tools/e2e_cloud.sh

web-e2e-local: ## the same suite on this machine, when GitHub cannot be used (Playwright cache; no downloads)
	pnpm e2e

web-check: ## web workspace: typecheck, lint, tests, production build (needs pnpm install)
	pnpm install --frozen-lockfile && pnpm web:check

web-release-check: ## deploy kit: refuse-unsigned + dev release build + verify.mjs + tamper detection (needs pnpm install)
	pnpm exec vitest run apps/web/build/release.test.ts apps/web/build/delegation.test.ts apps/web/build/pq-cosign.test.ts
	node --test deploy/ledger/lib.test.mjs deploy/require-checks.test.mjs

validate: ## architecture contract validator
	$(PY) tools/validate_architecture.py

docs: ## linkify doc mentions and repair moved links
	$(PY) tools/om_docs.py fmt

docs-check: ## fail if docs need formatting or a link is broken
	$(PY) tools/om_docs.py check

file-registry: ## fail if machine/file_registry.json has missing/stale files or license drift
	$(PY) tools/om_registry.py check

evolution: ## protocol evolution/change-control guardrails
	$(PY) tools/validate_protocol_evolution.py

evidence: ## run all executable phase-1 evidence, including the Rust-dependent aggregate
	$(PY) verification/run_phase1.py --profile full

evidence-drop: ## run portable phase-1 evidence that is safe in a fresh exported ZIP
	$(PY) verification/run_phase1.py --profile drop

tlc: ## model-check every config in verification/tla/models*.json with the pinned TLC
	$(PY) tools/run_tlc.py

manifest: ## check continuity normative-doc manifest against this working tree (Git not required)
	$(PY) tools/continuity_bundle.py check-manifest

export: ## package HEAD as design-drops/om-design-<stamp>-<sha>.zip
	$(PY) tools/om_drop.py export

import: ## merge a design drop: make import ZIP=design-drops/<file>.zip
	@test -n "$(ZIP)" || { echo "usage: make import ZIP=design-drops/<file>.zip"; exit 2; }
	$(PY) tools/om_drop.py import "$(ZIP)"

registries: ## assigned ids/registry values are never removed or reused; requires Git history
	$(PY) tools/continuity_bundle.py check-registries

bundle: ## build + verify a Protocol Continuity Bundle for HEAD; requires Git history
	$(PY) tools/continuity_bundle.py build && $(PY) tools/continuity_bundle.py verify $$(ls -t design-drops/om-continuity-bundle-*.tar.gz | head -1)

reuse: ## license compliance (REUSE); needs `uv tool install reuse`
	reuse lint
