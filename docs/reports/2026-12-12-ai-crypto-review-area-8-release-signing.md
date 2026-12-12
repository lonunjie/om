# AI crypto review, area 8: release signing and delegation

AI crypto review · 2026-12-12 · area 8 of 9

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit. The beta wording "not independently audited; no security claims" is unchanged by it. Nothing was
signed, built or released, and no key was read or used.

## Design sources read

- Read in full: ADR-0182; [`SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md`](../architecture/providers/SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md) "PWA executable-origin limitation";
  [`CLIENTHOST_UPDATE_LIFECYCLE.md`](../architecture/client/CLIENTHOST_UPDATE_LIFECYCLE.md) sections 5 and 9 (the hostile-origin paragraph).
- Not read in full: ADR-0149, [`KEY-CEREMONY.md`](../../deploy/KEY-CEREMONY.md), [`KEY-CEREMONY-PQ.md`](../../deploy/KEY-CEREMONY-PQ.md) and the rest of the two documents above. Their
  rules were taken from ADR-0182 and the code comments.

## Code reviewed

- `apps/web/src/update/` in full: `delegation.ts` (root threshold, Ledger and raw frames, expiry, version floor, the
  ADR-0182 PQ rule), `pq.ts`, `pq-root.ts`, `release-key.ts`, `signature.ts`, `verify.ts`, `floor.ts`, `manifest.ts`.
- [`apps/web/build/verify-release.mjs`](../../apps/web/build/verify-release.mjs): the delegation, PQ and manifest verifiers (the independent node:crypto mirror).
- [`apps/web/release-delegation.json`](../../apps/web/release-delegation.json) (the live delegation), `src/sw/register.ts`, `src/sw/sw.ts` (install and
  activation), and `src/core/loadCore.ts` (how the Core modules are checked against compiled-in digests).

## Findings

No flaw in the verification code. Both verifiers fail closed and agree: 2 distinct pinned roots over the pinned
framing (a signature cannot choose its own frame), no key pinned twice, own-property lookups only, expiry, a
delegation version floor and a bundle version floor that only rise, a PQ entry that is present must verify, and the
PQ floor is persisted only after the whole chain and the staged files verified.

- **F8-1 (low, process): the post-quantum co-signature is present but not yet required.** The live delegation
  (version 1) carries a valid ML-DSA-65 signature from the pinned PQ root, but no `pqRequired` marker, and the build
  flag `PQ_REQUIRED_BY_BUILD` is false. So every client still accepts an Ed25519-only chain: someone able to forge the
  Ed25519 roots (the quantum case ADR-0182 is for) can strip the PQ signature. This is the transition ADR-0182 section
  6 plans; nothing is wrong yet. Recommended: make the January renewal delegation (version 2, due by 2027-01-19) the
  PQ epoch by setting `pqRequired: true` (`root-ceremony.mjs draft` then carries it forward), and flip
  `PQ_REQUIRED_BY_BUILD` and `PINNED_PQ_REQUIRED` together in the first client release after it. For the January
  renewal; no reminder is needed before then.
- **N8-1 (note, accepted in the design): the web origin is still the root of execution.** A host that serves a new
  `sw.js` gets it installed by the browser, and it takes over once every tab is closed; release signatures cannot stop
  that, because the new worker does its own checking. [`SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md`](../architecture/providers/SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md) says so and forbids
  claiming otherwise. What release signing does give: files tampered with anywhere the honest worker fetches them are
  refused, and the transparency and provenance record shows what was published. Native shells or signed web bundles
  would close the gap; nothing to change now.
- **N8-2 (note): the online release key can roll a client back by one signed step.** A manifest signed by the
  online key may carry a rollback marker from exactly the client's current version to an older one. A thief of that
  key could use it to put clients on an older, weaker bundle; but the same thief can sign any new bundle anyway, so
  this adds no power. The delegation floor, which only the roots move, is unaffected.

## Summary

The signing chain is sound as built. One step is left to finish what ADR-0182 started: declare the PQ epoch at the
January renewal, then require it in the build.
