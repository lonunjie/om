# Draft: protocol patent disclosure and royalty-free commitment (PR-002)

- **Status:** DRAFT for counsel review. Not in force. It grants nothing and binds no one until counsel has reviewed it and the operator adopts it by ADR.
- **Date:** 2026-12-12
- **Gate:** PR-002 `rf_patent_text` (claim `external_normative_contributions`). Promised by [`LICENSING_AND_CONTRIBUTION_POLICY.md`](../constitution/LICENSING_AND_CONTRIBUTION_POLICY.md) section 6 and section 10.
- **Until it is in force:** OM does not invite normative protocol contributions ([`CONTRIBUTING.md`](../../CONTRIBUTING.md)). The gate binds only when that changes.

## 1. What counsel is asked to decide

1. Whether to adopt an existing, already reviewed instrument for normative contributions instead of OM-specific text. The candidates, in the order this draft prefers them:
   - the Open Web Foundation Contributor License Agreement 1.0 (patent only) for each contribution, with the OWF Final Specification Agreement 1.0 when a protocol version is frozen;
   - the patent licensing commitment and disclosure model of the W3C Patent Policy, adapted to a project with no membership;
   - the OM-specific text in section 2, only if neither fits.
2. Whether the Apache-2.0 section 3 grant that already covers the Apache-licensed normative artifacts (schemas, registries, vectors) is enough for contributions to those artifacts, or must be supplemented. The licensing policy says it is not treated as a substitute; counsel may confirm or relax that.
3. Whether the defensive-suspension clause in section 2.4 is enforceable and wanted.
4. How a contributor's employer is bound (corporate signature, or a contributor statement that they have authority).

## 2. OM-specific text (fallback)

**2.1 Definitions.** "Specification" means an OM normative document, schema, registry or test-vector set as accepted into the canonical repository. "Contribution" means material a Contributor submits for inclusion in a Specification. "Necessary Claims" means claims of a patent or patent application, in any jurisdiction, that the Contributor or its affiliates own or can license without payment to a third party, and that a Conforming Implementation would necessarily infringe because no non-infringing technical alternative exists to implement the normative part of the Specification that incorporates the Contribution. "Conforming Implementation" means software or hardware that implements the required parts of a Specification and passes its published conformance vectors for the parts it implements.

**2.2 Disclosure.** A Contributor discloses, at the time of the Contribution and whenever they learn of it later, any patent or application they reasonably believe contains Necessary Claims, whether their own or a third party's they know of. Disclosure names the patent or application and the part of the Specification. A Contributor is not required to search.

**2.3 Royalty-free commitment.** For its Necessary Claims, the Contributor grants every implementer a worldwide, non-exclusive, no-charge, royalty-free, irrevocable (except under 2.4) license, or at the implementer's choice an equivalent covenant not to assert, to make, have made, use, sell, offer to sell, import and otherwise distribute Conforming Implementations. The commitment covers the Contribution as accepted and later versions of the Specification to the extent they still incorporate it. It does not cover anything outside the normative requirements, such as optional features the Specification does not require or a particular implementation's own code.

**2.4 Defensive suspension.** The commitment to a party is suspended for any party that asserts a Necessary Claim against the Contributor or against any Conforming Implementation, for that Specification.

**2.5 Withdrawal and survival.** A Contributor may withdraw a Contribution before it is accepted. Once accepted, the commitment survives the Contributor leaving the project and any transfer of the patent; a transfer is made subject to it.

**2.6 No other rights.** Nothing here grants copyright (that comes from the file's license), trademark rights (see the trademark draft), or rights to the Contributor's other patents.

## 3. Process the project would run

- A normative pull request carries the commitment, accepted by the Contributor, alongside the DCO sign-off.
- The patent disclosure list is public and kept next to the Specification it concerns.
- A disclosed third-party patent without an RF commitment blocks the change as an architecture and legal question (licensing policy section 6). The change waits for an alternative or a commitment.

## 4. Mixed-license packaging guidance (also for counsel)

What ships together, and what must travel with it. Check every row against the SBOM of the actual build before a listing.

| Package | Licenses inside | What must go with it |
|---|---|---|
| PWA bundle (`om-web`, with `om-core` as WASM) | MPL-2.0 core and client files, Apache-2.0 schemas and vectors, third-party npm and crate licenses | Each license text and notice; for MPL files, where the source of those files is available (the public repository at the tag of the build) |
| Native shell (Android, iOS, desktop) | The same bundle plus the shell's own code | As above. Keep AGPL code out of any store-distributed client: an app store's terms may add restrictions the AGPL forbids, so only server components are AGPL |
| Reference Home and providers | AGPL-3.0-or-later | Source offer to network users of a modified deployment |
| Normative artifacts | Apache-2.0 | License and NOTICE |

Open questions for counsel: the MPL-2.0 source-availability statement inside a WASM bundle; whether CC-BY-SA-4.0 and Unicode-3.0 data (see [`LICENSES/`](../../LICENSES)) need attribution screens in the app; export-control notices for cryptography.
