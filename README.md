# OM

**OM is an open-source messenger with end-to-end encryption, built so that no company, server or project, including the
people who wrote it, can take control of your identity or your conversations.**

You own your account. You choose where your messages wait while the other person is offline, and you can move that
later without losing who you are. OM is meant to feel like any simple messenger: you should not need to know what a
relay, a key or a cipher is to use it safely.

OM is looked after by SeedLife ("Protect life. Seed it.") under the [lonunjie](https://github.com/lonunjie) organization.
The name has several meanings (Open-source, Open, Own, Our, One Messenger) and can be read as **0M: zero total
control**. See [`NAMING.md`](docs/constitution/NAMING.md).

> **OM is a beta: not independently audited; no security claims; may lose data.** It works, and it is still changing.
> No human cryptographer has reviewed it. Please don't use it yet for anything you can't afford to lose or expose.
> Details: [`SECURITY.md`](SECURITY.md).

Where OM is going, phase by phase, is in [`ROADMAP.md`](ROADMAP.md).

## Try it

1. Open **<https://om.lonunjie.org>** in a current browser and install it as an app from the page.
2. Follow the setup. OM asks you to set up your own **delivery service**: a small online mailbox, in your own free
   Cloudflare account, that holds sealed messages until the other person's device picks them up. The page says plainly
   that it uses Cloudflare and walks you through it ([ADR-0186](decisions/ADR-0186-every-person-runs-their-own-relay.md)).
   There is no shared default server.
3. Invite someone with a link and start chatting.

What the beta can do today: one-to-one chats, linking a second device, invite links, attachments, voice notes, location
cards, search on your device, app lock, and a password-sealed backup file of your chat history. What it can't do yet is
listed honestly below.

## Status

| | |
|---|---|
| **In the open beta** (version 0.0.12) | One-to-one chats, device linking, history backup file, attachments, voice notes, location cards, local search, app lock |
| **Built, switched off** until a release turns it on | Rooms (group chats), one-to-one calls, stickers and custom reactions, alerts while the app is closed, replies, reactions, edit and delete, polls, scheduled send, account recovery without your old device |
| **Ready for the next release**, not yet in a published version | Finding people by an address like name@example.org, which they choose to publish on a domain |
| **Built for testing only**, not in any release | Typing indicators (off unless you turn them on, only over a direct local connection), a second delivery service you run on your own machine with SQLite (passes the same provider tests; not yet run on a real server) |
| **Not built** | Group calls, finding people by phone number or by a central username, native phone or desktop apps |
| **Never tried on real phones** | Push alerts, calls, stickers |

The plain-language list, with notes for each row, is [`SUPPORT_MATRIX_AND_FAQ.md`](docs/process/SUPPORT_MATRIX_AND_FAQ.md)
(a draft). The current project checkpoint is [`SNAPSHOT.md`](SNAPSHOT.md), and the evidence behind each claim is indexed
in [`2026-11-22-evidence-index.md`](docs/reports/2026-11-22-evidence-index.md). The waivers that let the beta ship before
every release gate passed are in [ADR-0183](decisions/ADR-0183-open-beta-release-waivers.md).

## How OM protects your messages

This is what the design and the code do. It is not a security claim: none of it has been independently audited.

- **Your identity is not a key.** Your account is a random identifier with its own signed control record. Keys and
  algorithms can be replaced underneath it without you becoming someone else.
- **One-to-one chats** start with a hybrid handshake that combines a classical algorithm (X25519) with a post-quantum one
  (ML-KEM-768, NIST FIPS 203), then continue with a Double Ratchet. This protects against someone who records your
  traffic today and hopes to decrypt it later. Recovery after a stolen device is still classical; a post-quantum ratchet
  is planned for the next crypto profile ([ADR-0118](decisions/ADR-0118-production-crypto-dependency-licensing-and-update-strategy.md)).
- **Device keys carry two signatures**, one classical and one post-quantum (Ed25519 and ML-DSA-65, NIST FIPS 204). Both
  must verify, so breaking one family of mathematics is not enough to impersonate a device.
- **Messages handed to a delivery service are sealed** for the receiving device with the same hybrid construction, so the
  delivery service is not told who sent them.
- **Group chats (Rooms)** use MLS (RFC 9420) with a classical suite in this version. They are not post-quantum yet, and
  OM never says they are. The path to a post-quantum group suite is designed and prototyped
  ([ADR-0107](decisions/ADR-0107-per-conversation-pq-status-and-group-pq-transition.md)).
- **Algorithms can change without asking you.** Devices agree on reviewed bundles called CryptoProfiles, never on loose
  algorithm choices, and an upgrade can never be silently undone
  ([`CRYPTOGRAPHY_AND_AGILITY.md`](docs/architecture/crypto/CRYPTOGRAPHY_AND_AGILITY.md)).
- **Releases are signed** under a root that needs two of three Ed25519 keys plus a post-quantum ML-DSA-65 key, all held
  by one person ([`KEY-CEREMONY-PQ.md`](deploy/KEY-CEREMONY-PQ.md)).

The latest review of OM's post-quantum readiness and crypto agility, including what is still missing, is
[`2026-12-11-crypto-agility-and-pq-readiness.md`](docs/reports/2026-12-11-crypto-agility-and-pq-readiness.md).

## Run your own copy

Anyone can run their own copy of the OM web app on their own address. Start with [`deploy/README.md`](deploy/README.md).
Release folders are signed, and you can check one before you use it with `node verify.mjs --require-signed`.
[`REBUILD-AND-COMPARE.md`](deploy/REBUILD-AND-COMPARE.md) shows how to rebuild the app yourself and compare it with the
published release. The delivery service template is at <https://github.com/lonunjie/om-relay>.

## Build and check the project

You need Rust (the version is pinned in [`rust-toolchain.toml`](rust-toolchain.toml)), Node with pnpm, and Python 3.

```sh
pnpm install --frozen-lockfile
make check     # fast: architecture validator, docs link check, design gate
make verify    # full: adds the Rust and web suites, evidence runs and the formal model checks
make help      # every target
```

The core is written in Rust and compiled to WebAssembly for the web app.

## What is in this repository

This repository holds both the design and the code, and the design is the source of truth.

```text
apps/web/      the web app (PWA) served at om.lonunjie.org
crates/        the Rust core: om-core (protocol, crypto, sessions, groups), om-codec, om-wasm and helpers
packages/      shared TypeScript packages (UI, platform layer, core bindings, provider adapters)
infra/         the reference delivery services: Cloudflare Workers and Durable Objects, and a SQLite one for your own machine
deploy/        signed release tooling, key ceremony runbooks, deploy kits
docs/          the design in plain prose: constitution, overview, architecture by area, process, reviews, reports
decisions/     architecture decision records (ADRs), one per decision, indexed in decisions/INDEX.md
spec/          frozen wire formats (CDDL) and registries; for frozen W0 wire objects these are the canonical bytes
machine/       machine-checked project state: requirements, gates, threats, traceability
verification/  formal models, prototypes, test vectors and recorded results
tools/         validator, docs tooling, design gate
```

## Reading the design

| If you want… | Start with |
|---|---|
| why OM exists and what it refuses to become | [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) |
| the rules everything else must follow, on one page | [`CONSTITUTION_DIGEST.md`](docs/constitution/CONSTITUTION_DIGEST.md) |
| the whole system on one page | [`BLUEPRINT.md`](docs/overview/BLUEPRINT.md), then [`SYSTEM_ARCHITECTURE.md`](docs/overview/SYSTEM_ARCHITECTURE.md) |
| a guided reading order through every part | [`docs/README.md`](docs/README.md) |
| **why** a decision was made | [`decisions/INDEX.md`](decisions/INDEX.md) |
| how threats are handled | [`docs/threat-model/`](docs/threat-model/README.md) and [`machine/threat_register.jsonl`](machine/threat_register.jsonl) |
| what reviewers found and what changed | [`docs/reviews/`](docs/reviews/) and [`docs/checkpoints/`](docs/checkpoints/README.md) |
| the evidence behind verification claims | [`verification/`](verification/README.md) |

## Contributing

Contributions are welcome. Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) first. In short: sign off your commits under
the Developer Certificate of Origin, your contribution keeps the licence of the files it changes, and you keep your
copyright. Changes to the protocol or the design go through an ADR.

If you work in this repository with an AI agent, it must follow [`AGENTS.md`](AGENTS.md), including the design gate:
read the design for the part you change before you change it.

## Security

Please report security problems privately through GitHub's
[private vulnerability report](https://github.com/lonunjie/om/security/advisories/new) form. What is in scope and how
disclosure works are in [`SECURITY.md`](SECURITY.md).

## Licence

OM is open source. The core and shared client libraries are MPL-2.0, the reference network services are
AGPL-3.0-or-later, specifications, schemas and tooling are Apache-2.0, and documentation is CC-BY-SA-4.0. Which licence
applies to which file: [`LICENSE.md`](LICENSE.md) and [`REUSE.toml`](REUSE.toml).

## Thanks

This project is tested with BrowserStack. [browserstack.com](https://www.browserstack.com)
