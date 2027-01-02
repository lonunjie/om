# The self-hosted Beacon: install and forget (2027-01-02)

Branch `work/om-beacon-server`. Decision: [ADR-0477](../../decisions/ADR-0477-a-self-hosted-beacon-that-installs-with-one-command-and-updates-itself.md), which lists the design sources read and not read. Nothing is signed, released or published.

## Done

- **Local build guard** (first commit, mergeable alone): a wasm compile and a full test run are refused to coding agents outside CI (`tools/web/`). Release builds pass a clean environment and the reproducibility check is exempt.
- **One-command install** for Debian 12+ and Ubuntu 22.04+, x86-64 and ARM64: [`infra/sqlite-home/README.md`](../../infra/sqlite-home/README.md).
- **Signed automatic updates** with a seven-day wait, start-up check, backup and rollback; OS security updates; daily backups, three kept.
- **Google Cloud VM guide** with costs: [`CLOUD.md`](../../infra/sqlite-home/CLOUD.md) (not tried; about US$3.60 a month for the IPv4 address).

- **`om-beacon check`**: one command that says whether the Beacon works and what to fix.
- **AI-agent setup**: a short prompt in the README and [`AGENT_SETUP.md`](../../infra/sqlite-home/AGENT_SETUP.md). The prompt links `main` until a Beacon release tag exists.
- **Guided Google Cloud setup** (`infra/sqlite-home/gcp.sh`), tested against a stand-in for `gcloud` only.
- **Pull requests from forks reach no secrets**: only the `beacon` workflow runs on pull requests (read-only token), and `tools/web/workflow-secrets.test.ts` holds that. The repository has auto-merge off. Not checked: GitHub's "require approval for fork workflows" setting and branch protection of `main`.

## Gaps against the conformance suite and the design

Closed here: unprivileged and sandboxed service that can reach only this machine, TLS by default, release integrity and update with rollback refusal (PC-I01 in OM's own chain, PC-I03), backups, database waits while one is taken.

Still open:

| Gap | Effect |
|---|---|
| No machine-level disk ceiling beyond the Home's usage meter; no per-address rate limit at the proxy | a busy or hostile peer with a capability can use quota up to the Home's limits |
| PC-B03/B04 (eviction and closure), PC-D (sponsorship), PC-E (migration) | not run for either Home; a hosted T1 Beacon is not ready |
| No independent transparency monitor, no SecurityAdvisory handling | see ADR-0477 "Departure" |
| The updater runs as root | its input is only signed releases |
| Caddy comes from the distribution | its security fixes arrive as the distribution provides them (on Ubuntu it is a community package) |

## Waiting for the operator

1. **Automatic updates without monitors** (ADR-0477 rule 4) depart from ADR-0129 rule 12. Confirm, or make them off by default (one line).
2. **Where releases are published.** The installer and updater expect the assets of a GitHub release named `beacon-stable`.
3. **First release:** `release/pin-node.mjs`, then `release/build.mjs --sign-from-vault --append-digest-log` on the signing machine. Then try an install on a real server with a real domain; Caddy's certificate step is the one part no check covers.

## Checks

See the branch's `verify` and `beacon` runs on GitHub. Locally: `infra/sqlite-home` and `tools/web` tests, typecheck and lint of the touched project, `make check`.
