# ADR-0469 — The bot program as a folder that runs on its own (delegated; packaging)

- **Status:** Accepted by operator delegation (the operator asked for it on 2027-01-01). The choices below are by the
  agent and the operator may change them. No release is made by it.
- **Date:** 2027-01-01
- **Class:** packaging. No change to Core, the wire or the bot's behaviour.
- **Amends:** [ADR-0448](ADR-0448-both-release-modules-carry-bots-in-groups.md), "Not in a release": "the bot program is
  built from this repository" now also covers a folder that the repository's workflow builds.
- **Builds on:** ADR-0445 rule 12.
- **Design sources read:** as [ADR-0468](ADR-0468-a-one-to-one-chat-with-a-bot.md), and the summary of
  `provider_deployment_supply_chain`.

## Context

Running a bot needed a copy of the repository, Rust and pnpm.

## Decision

1. `node apps/bot/pack.mjs` builds one folder, `om-bot-<version>`: the program, Core's groups module, the licence and the
   notices of what is inside, a short run guide and a `SHA256SUMS`. Running it needs Node 24 and nothing else.
2. It always rebuilds both from the checkout with the pinned tools. The `bot` workflow builds the module a second time
   from an empty target directory and fails if any file differs, then runs the folder from outside the repository.
3. The workflow keeps the folder as a workflow artifact named `om-bot-unsigned`. Nothing is signed, tagged, published to
   npm or attached to a GitHub release. Doing any of those needs the operator's go-ahead and, for a release, the release
   trust chain.

## Limits

- A workflow artifact expires and needs a GitHub account to download. It is no way to hand the program to the public.
- `SHA256SUMS` shows damage in transit, not who made the files.
- The second build runs on the same machine at the same path; it does not show that another machine gets the same bytes.
- No update check: whoever runs a bot replaces the folder themselves. The bot's keys are kept outside it.

## Where did authority go?

Nowhere.
