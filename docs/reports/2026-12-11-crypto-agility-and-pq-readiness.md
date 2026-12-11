# Design sources read

Crypto agility and post-quantum readiness · 2026-12-11

This report checks which algorithms OM uses today, how ready the code is to change them, and what the December 2026
news means for OM. It ends with a ranked plan and the decisions that are the operator's to make. It changes no design.

### Read in full

- [CONSTITUTION_DIGEST.md](../constitution/CONSTITUTION_DIGEST.md) (the digest, not the full constitution)
- [CRYPTOGRAPHY_AND_AGILITY.md](../architecture/crypto/CRYPTOGRAPHY_AND_AGILITY.md)
- [PRODUCTION_CRYPTO_INTEGRATION_GATE.md](../architecture/crypto/PRODUCTION_CRYPTO_INTEGRATION_GATE.md)
- [ASYNC_KEY_MATERIAL.md](../architecture/crypto/ASYNC_KEY_MATERIAL.md)
- [ONE_TO_ONE_SESSION_MANAGEMENT.md](../architecture/crypto/ONE_TO_ONE_SESSION_MANAGEMENT.md)
- [MULTI_DEVICE_SYNC.md](../architecture/crypto/MULTI_DEVICE_SYNC.md)
- [CANONICAL_ENCODING.md](../architecture/crypto/CANONICAL_ENCODING.md)
- ADR-0011, ADR-0063, ADR-0065, ADR-0067, ADR-0072, ADR-0073, ADR-0107, ADR-0118, ADR-0119, ADR-0120, ADR-0126,
  ADR-0131, ADR-0140, ADR-0165, ADR-0182
- [spec/registries/om-crypto-profiles.json](../../spec/registries/om-crypto-profiles.json)
- [SECURITY.md](../../SECURITY.md), [AGENTS.md](../../AGENTS.md), [SNAPSHOT.md](../../SNAPSHOT.md)
- The V-019 prototype README and its result file
  ([v019-hybrid-pq-migration-latest.json](../../verification/results/v019-hybrid-pq-migration-latest.json))

### Read in part

- ADR-0175 (V-019 as an OM-level migration) and ADR-0186 (heads only)
- [KEY-CEREMONY-PQ.md](../../deploy/KEY-CEREMONY-PQ.md) (head) and [SUPPORT_MATRIX_AND_FAQ.md](../process/SUPPORT_MATRIX_AND_FAQ.md)
  (sections 1 to 5)
- Code: [`crates/om-core/Cargo.toml`](../../crates/om-core/Cargo.toml), `crypto/{mod,pqxdh,ratchet,kdf,session,sig,hpke,backup,binding,lan_signal,recovery_approval}.rs`,
  `groups/{openmls,binding,endpoint}.rs`, `control.rs` (`model_of`), `apps/web/src/update/{pq-root,release-key,floor,signature}.ts`,
  [`apps/web/release-delegation.json`](../../apps/web/release-delegation.json)

### Not read

- The full constitution (only its digest).
- [GROUP_CHAT_ARCHITECTURE.md](../architecture/groups/GROUP_CHAT_ARCHITECTURE.md) and the group ADRs other than ADR-0107
  and ADR-0175. The group findings below rest on ADR-0107, the V-019 record and the group code.
- [PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md](../process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md). ADR-0165's summary in
  CRYPTOGRAPHY_AND_AGILITY was read; the process document was not.
- The other design-gate domains for `crates/` (discovery, identity, metadata privacy, delivery, events). Nothing here
  changes code in those areas.

## 1. Summary

- **One-to-one chats are already hybrid post-quantum** for their key exchange (X25519 + ML-KEM-768), and every durable
  signature OM makes for a device or an account is a pair (Ed25519 **and** ML-DSA-65, both must verify). Nothing in OM
  relies on a lattice algorithm alone.
- **Groups (Rooms) are classical** (X25519 and Ed25519 in MLS), as ADR-0107 says and the README now says. Rooms are built
  but not released, so no shipped conversation depends on this yet.
- **The December news strengthens the case for what OM already does** (hybrids, more than one family of mathematics,
  profiles that can be replaced). It does not call for an emergency change to the one-to-one design.
- **The weakest point for agility is the code, not the design.** The design specifies profile selection, per-peer floors
  and invisible migration (ADR-0011, ADR-0120, ADR-0165). The code has exactly one profile, written as the constant
  `PROFILE_V1` in 161 places, and none of the selection or floor machinery exists yet. With one profile that is safe
  (anything else is refused), but the first profile change will need that machinery.
- **The group post-quantum suites have moved a long way since September.** The IETF draft is with the IESG, its code
  points are requested, and OpenMLS has a merged plan to adopt them. The ADR-0107 triggers are close but not all met.

## 2. What OM uses today

| Area | What it uses | Post-quantum status |
|---|---|---|
| First contact and new 1:1 sessions | PQXDH revision 3: X25519 + ML-KEM-768, SHA-256 (ADR-0118, ADR-0131) | Hybrid key exchange. Initiator authentication rests on X25519 only (see section 4) |
| Ongoing 1:1 messages | Double Ratchet, AES-256-GCM-SIV (RFC 8452), HKDF-SHA256 nonces (ADR-0131) | Root key is seeded by the hybrid handshake. Healing after a compromise is classical until OM-Crypto-v2 (SPQR, ADR-0118) |
| Message requests and sealed delivery | HPKE `draft-ietf-hpke-pq-05`, KEM MLKEM768-X25519 (0x647a), HKDF-SHA256, ChaCha20-Poly1305, base mode | Hybrid |
| Device and account signatures (ACS, credentials, prekey bundles, commit bindings, recovery) | Ed25519 **and** ML-DSA-65 (FIPS 204), both must verify | Hybrid (an attacker must break both) |
| Groups (Rooms, built, not released) | OpenMLS 0.9.0, suite 0x0001 `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` | Classical. OM-level commit bindings are signed with the device's hybrid key |
| Backup file (OMB-1) | Argon2id (host) + HKDF-SHA256 + XChaCha20-Poly1305 | Symmetric and password-based: not affected by quantum attacks at these sizes |
| Device linking ceremony | HKDF + XChaCha20-Poly1305 over ceremony keys | Symmetric |
| Nearby (LAN) signalling | AES-256-GCM-SIV from a rendezvous seed | Symmetric |
| Web release trust | Delegation: 2-of-3 Ed25519 roots **plus** one ML-DSA-65 root (ADR-0182, signature already attached). Manifests: one online Ed25519 release key | Delegation hybrid; `pqRequired` epoch not set; online key classical |

Libraries: libcrux-ml-kem and libcrux-ml-dsa 0.0.10, x25519-dalek and ed25519-dalek 3.0, RustCrypto AEADs, HKDF and
SHA-2/3, OpenMLS 0.9.0; on the web, `@noble/post-quantum` 0.7.1 for the release check.

## 3. What happened in late 2026, and how sure it is

### Confirmed

- **Frontier-AI cryptanalysis is now an official reason to move faster.** On 2026-12-02 the NSA published "Immediate
  Actions to Push Toward Post-Quantum", and a joint ONCD, NSA and CISA statement said AI-driven discoveries affect "some
  cryptographic systems currently in use" while there is "no immediate and widespread threat". **No algorithm was
  named.** ([The Register](https://www.theregister.com/security/2026/12/02/nsa-pushes-post-quantum-cryptography-but-quantum-computers-not-the-cause/5314095),
  [OODA Loop](https://oodaloop.com/analysis/disruptive-technology/ai-not-quantum-computers-set-the-post-quantum-clock/))
- **NIST** said on 2026-12-03 that it will "aggressively accelerate" the transition, remains confident in its PQC
  standards (FIPS 203, 204, 205) and will publish a revised deprecation timeline. The current IR 8547 dates are 2030
  (deprecate) and 2035 (disallow) for quantum-vulnerable algorithms. One secondary source says IR 8547 became final in
  October; I could not confirm that on NIST's own site.
- **Browsers:** Chrome (Dec 3) and Edge (Dec 4) will distrust certificate-authority keys that use ECDSA P-256 from
  2027-03-15. That is about the web PKI, not about OM's protocol, but it shows how quickly a curve can be retired.
- **Lattice research.** Papers published 2026-11-30 and 2026-12-01 describe a quasi-polynomial **quantum** attack on
  structured module lattices over power-of-two cyclotomic rings. Analysts agree it is not a practical attack on ML-KEM
  or ML-DSA (estimated cost above 2^1000 even for the smallest parameter sets), but it is a real long-term warning about
  structured lattices. The advice from Trail of Bits and others is the same as OM's design: keep migrating, prefer hybrids
  that combine different mathematics, keep algorithms replaceable, and do not make rash changes.
  ([Trail of Bits](https://blog.trailofbits.com/2026/12/01/answering-your-questions-about-anthropics-lattice-cryptography-results/),
  [The Hacker News](https://thehackernews.com/2026/12/anthropics-ai-discovers-new-attack-on.html))
- **Standards that OM depends on:**
  - FIPS 203 / 204 / 205 final since 2024-08-13. FIPS 206 (FN-DSA) and HQC are still drafts.
  - RFC 10024 (X25519MLKEM768 for TLS) published 2026-08.
  - `draft-ietf-hpke-pq-05` (2026-07-06) is still the latest version; it is a working-group draft, not in last call,
    and expires 2027-01-07. ([datatracker](https://datatracker.ietf.org/doc/draft-ietf-hpke-pq/))
  - `draft-ietf-mls-pq-ciphersuites`: -07 (2026-11-01) and now -08 are with the IESG (AD Evaluation since
    2026-11-15). It requests code points 0x0010 to 0x0017 and 0x0020 to 0x0022; IANA has not assigned them. The IETF 126
    MLS minutes record three known implementations. OpenMLS has a merged plan (issue #2348, PR #2354) to switch from its
    provisional code points to the draft's in 0.10.0. ([draft](https://datatracker.ietf.org/doc/html/draft-ietf-mls-pq-ciphersuites-07),
    [OpenMLS #2348](https://github.com/openmls/openmls/issues/2348), [IETF 126 minutes](https://ietfminutes.org/minutes/ietf126/mls.html))

### Not confirmed

- **That X25519 or Ed25519 are weakened.** A widely read inference (Filippo Valsorda) is that the unnamed systems may be
  256-bit elliptic curves, which would include X25519 and Ed25519. Firefox now prefers P-384 when no hybrid is available
  and OpenSSH has changed its default key type to P-384 in commits (not yet in a release). None of this is an official
  statement; treat it as a plausible risk, not a fact.
- **That RSA-2048 is broken.** The FT reports it is not.
- **A "Cloudflare breach" tied to this news.** That story is a hoax.

### What this means for OM

OM's design bet (CRYPTOGRAPHY_AND_AGILITY, "PQ-first, hybrid-secure default") is the one the news rewards: every
public-key operation in the one-to-one path combines a curve with a lattice algorithm, so a break of either family
alone does not break confidentiality or durable authentication. The places where OM rests on **curves alone** are now
the ones to watch, because they are exactly what the unconfirmed curve inference would hit. Section 4 lists them.

## 4. Where OM rests on one family alone

Ranked by what an attacker would gain.

1. **Groups (MLS), confidentiality and member authentication.** Suite 0x0001 is X25519 + Ed25519. A curve break would
   expose group traffic recorded today and would let an attacker forge in-group messages. Rooms are not released, so no
   real user is exposed yet. ADR-0107 already forbids any PQ claim for groups.
2. **PQXDH initiator authentication.** As CRYPTOGRAPHY_AND_AGILITY says, PQXDH revision 3 authenticates the initiator
   only through the X25519 DH with the initiator's identity key. If X25519 is broken, an attacker could start a new
   session that appears to come from someone else. (The responder's bundle is dual-signed, so the reverse is protected.)
   The design already flags this as needing "its own PQ-aware authentication/migration plan"; an ad-hoc fix is
   forbidden (PRODUCTION_CRYPTO_INTEGRATION_GATE section 2).
3. **Healing after a device compromise (1:1).** The ratchet's new DH steps are X25519 only. Confidentiality against
   harvest-now-decrypt-later still holds, because every root-key step (`kdf_rk` in `crypto/kdf.rs`) chains from the
   hybrid handshake. What a curve break would cost is the ability to *recover* secrecy after a device's keys were
   stolen. This is the OM-Crypto-v2 (SPQR) item in ADR-0118.
4. **Web release manifests.** The online release key `om-release-2026-10-28` is Ed25519 only, and the `pqRequired`
   epoch is not set, so a client still accepts an Ed25519-only delegation. ADR-0182 states this residual risk and says
   the epoch and the build floor "should follow the PQ-pinned release quickly". The delegation itself expires
   **2027-01-26**. (ADR-0182 also notes that an origin compromise that replaces `sw.js` bypasses the manifest, so no
   "signed updates" claim is made; that limits how much this item matters today.)
5. **The deploy ledger and relay release** use Ed25519 tooling. Short-lived and operator-only; lowest priority.

**Where OM rests on lattices alone: nowhere.** Every use of ML-KEM or ML-DSA is paired with a curve. That is the right
answer to the lattice papers, and it should stay a rule for future profiles (see item 5 of the plan).

## 5. How ready the code is to change algorithms

The design is complete here. The code is behind it:

| Design rule | Code today |
|---|---|
| Profiles are negotiated, never single primitives (ADR-0011) | One profile. `PROFILE_V1 = 1` is a constant used in 161 places; anything else is refused. Safe, but not agile |
| Deterministic selection: intersection, policy, floor, highest generation, deprecated last, smallest id as tie-break (ADR-0165) | Not built |
| `security_generation` per conversation type (ADR-0126) | Only implicit: `control.rs::model_of` hardcodes generation 1 for profile 1 |
| Per-peer 1:1 floor kept in backups; floor after restore is the maximum of the record and ACS `minimum_crypto_profile`; authenticated reject (ADR-0120) | Not built (the ACS floor exists and only rises; the per-peer floor does not) |
| Group floor on `security_generation.group` | The registry has no group entry for any profile, so a group floor cannot be written down |
| Group migration to a hybrid suite (ADR-0107 rule 2) | V-019 prototype only, on provisional OpenMLS code points (0x004F), with open items G-V19-1 to G-V19-8 |
| Required tests: negotiation vectors, downgrade rejection, cross-version migration, restore from an older profile (CRYPTOGRAPHY_AND_AGILITY) | Downgrade rejection exists for the ACS floor and for V-019. The rest needs a second profile to exist |

None of this is a defect today, because a client that knows only profile 1 cannot be downgraded from it. It becomes the
critical path the moment OM-Crypto-v2 or a group PQ profile is defined.

## 6. Group post-quantum: how close the ADR-0107 triggers are

| Trigger (all required) | State on 2026-12-11 |
|---|---|
| IETF-published or WG-last-call-stable suite with assigned code points | Past working-group last call and with the IESG; code points requested, **not yet assigned** |
| At least 2 independent interoperable implementations passing the suite's vectors | Three implementations known (IETF 126); interoperability against the draft's code points not yet shown. OpenMLS adopts them in 0.10.0 |
| OM review of bandwidth and commit size | **Not done.** First estimate below |
| A reviewed, new, immutable CryptoProfile entry | Not done |

Two facts make this easier than it looked in September:

- Suites 0x0010 and 0x0020 use HPKE KEM **0x647a, the same hybrid KEM OM already uses** for message requests and sealed
  delivery. One hybrid KEM across the product is simpler to review.
- The draft's suites with post-quantum signatures (0x0020 to 0x0022) use ML-DSA **alone**, not a pair. OM's own rule is
  that durable signatures are pairs. OM already signs every commit binding with the device's Ed25519 + ML-DSA-65 key, so
  a suite like 0x0010 (hybrid KEM, Ed25519 in MLS) plus OM's hybrid commit binding keeps "never one family alone" for
  group *control*. Per-message sender authentication inside MLS would still be Ed25519. Choosing between 0x0010 and
  0x0020 is a design question (section 9).

**First bandwidth estimate (calculated, not measured).** Sizes in bytes, from the public key, ciphertext and signature
sizes of each algorithm, for a balanced tree with no blank nodes (best case) and a tree where every other member must be
encrypted to separately (worst case). They exclude OM's credential, which already carries a composite device signature
of about 3.4 KB per member in v1, so the real relative growth is smaller than these numbers suggest.

| Suite | KeyPackage | Commit, 8 members | Commit, 64 | Commit, 1000 (best / worst) | Tree for a joiner, 1000 members |
|---|---|---|---|---|---|
| 0x0001 X25519 / Ed25519 (today) | ~0.3 K | ~0.7 K | ~1.0 K | 1.5 K / 81 K | ~240 K |
| 0x0010 MLKEM768X25519 / Ed25519 | ~2.7 K | ~8.7 K | ~16 K | 25 K / 1.2 M | ~2.6 M |
| 0x0020 MLKEM768X25519 / ML-DSA-44 | ~8.7 K | ~15 K | ~22 K | 32 K / 1.2 M | ~6.2 M |

What it shows: small and medium groups (up to a few hundred) are fine on mobile networks; very large groups need the
tree to be fetched once rather than sent in every Welcome, and commits from a blank-heavy tree get large. The trigger-3
review should measure this with the real library and OM's credential, and decide a size limit for PQ groups.

**Measured the same day:** [2026-12-11-pq-group-bandwidth-review.md](2026-12-11-pq-group-bandwidth-review.md) has the
real sizes with OM's credential (larger than the estimate above, which leaves the credential out) and a proposed limit of
256 members for the first post-quantum group profile.

## 7. Ranked plan

Each item names who acts. "Agent" means work an agent can do without a new decision; "operator" means a decision only
the operator can make.

1. **Release signing: set the PQ epoch before the delegation renewal (operator, due by 2027-01-26).** The renewal must
   happen anyway; ADR-0182 already designs both steps. Sign the renewal with `--pq-required` and, in the following
   client release, flip `PQ_REQUIRED_BY_BUILD` and `PINNED_PQ_REQUIRED`. This closes item 4 of section 4 for every
   client that updates, with no wire change. A PQ co-signature on each manifest from the online key is a separate,
   smaller question (section 9).
2. **Build the profile machinery in the core (agent).** A profile table generated from or checked against
   [`spec/registries/om-crypto-profiles.json`](../../spec/registries/om-crypto-profiles.json), `security_generation(profile, conversation type)`, the ADR-0165 selection
   function and the floor check, with negotiation and downgrade vectors. Then the per-peer 1:1 floor and authenticated
   reject of ADR-0120. This is design that is already written and audited; it changes no behaviour while only profile 1
   exists, and it is what makes every later change "invisible migration" rather than a flag day.
3. **Group PQ: do the trigger-3 bandwidth review now and prepare the profile entry (agent, then operator).** Measure
   KeyPackage, Commit and Welcome sizes with OpenMLS on the draft suites and OM's real credential; update V-019 to the
   draft's code points once OpenMLS 0.10.0 ships; draft the new immutable CryptoProfile
   entry with a `security_generation.group` value. Adoption itself waits for the code points and interop, as ADR-0107
   requires.
4. **OM-Crypto-v2 for one-to-one (operator to start, then a reviewed design).** Clean-room SPQR for post-quantum healing
   (ADR-0118), and a reviewed answer to post-quantum initiator authentication. PRODUCTION_CRYPTO_INTEGRATION_GATE
   forbids ad-hoc transcript signatures, so this needs a published construction and independent review, not an OM
   invention.
5. **Keep a second family of mathematics in reserve (operator, recorded as a rule).** No future profile should depend on
   lattices alone. Candidates: SLH-DSA (FIPS 205, hash-based) as a third signature for long-lived roots such as the
   release PQ root; HQC (code-based) once final, as a second KEM option; ML-KEM-1024 / ML-DSA-87 for a future
   "maximum" profile.
6. **Move message-request HPKE to the published RFC when `hpke-pq` is final (agent, later).** ADR-0131 already says a
   later incompatible standard is a new profile, never a silent change. Nothing to do until the RFC exists.
7. **Deploy ledger and relay release tooling (agent, low).** Add the ML-DSA co-signature the web release already has.

## 8. What was changed in this pass

- [`README.md`](../../README.md) rewritten for newcomers, with an accurate section on how OM protects messages and what it does not yet do.
- This report.

No code, profile, ADR or registry entry was changed. Item 2 of the plan is the next code change; it needs the full
design-gate reading for `crates/` first.

## 9. Questions for the operator

**Update, same day.** The operator delegated these decisions ("Handle them yourself. Decide well."). Questions 3 and 5
are decided by [ADR-0281](../../decisions/ADR-0281-first-pq-group-profile-and-equal-generation-replacement.md) (0x0010-class hybrid KEM suite; equal-generation replacement only away from a deprecated or
forbidden profile). Question 4 is decided by [ADR-0282](../../decisions/ADR-0282-om-crypto-v2-timing-and-scope.md) (groups first; v2 ships only after v1's human review).
Questions 1 and 2 are answered in [`2026-12-11-release-delegation-renewal-2027-01.md`](2026-12-11-release-delegation-renewal-2027-01.md) (PQ epoch now, no online PQ co-signature yet); the signing itself is the operator's. Question 6 stays open and blocks nothing. Plan item 2 (profile machinery) is built:
[`crates/om-core/src/crypto/profile.rs`](../../crates/om-core/src/crypto/profile.rs).

1. **Release epoch.** Should the 2027-01 delegation renewal carry `pqRequired: true`, and should the next client
   release set the build floor? (ADR-0182 recommends both "quickly"; the PQ seed's paper backup should exist first.)
2. **Online release key.** Should manifests also carry an ML-DSA-65 signature from the online key, or is a short-lived
   Ed25519 key under a PQ-signed delegation enough while no "signed updates" claim is made?
3. **Group suite.** When the triggers are met, should OM's first PQ group profile be 0x0010 (hybrid KEM, Ed25519 in MLS,
   hybrid OM commit binding) or 0x0020 (hybrid KEM, ML-DSA-44 alone in MLS)? 0x0010 keeps the "two families" rule and
   is smaller; 0x0020 makes in-group sender authentication post-quantum but rests it on one lattice algorithm.
4. **OM-Crypto-v2.** Should work on SPQR and post-quantum initiator authentication start now, given the December
   statements, or wait for a maintained library (ADR-0118 strategy A)?
5. **G-V19-8.** V-019's floor is strictly increasing, so a group cannot move from the provisional hybrid code point
   to the final one at the same `security_generation`. Should a profile replacement always raise the generation, or
   should the registry gain an explicit "successor of" link allowed at equal generation? (Proposed in the V-019 README;
   it decides how the first real group PQ profile is registered.)
6. **Second family.** Should "no profile depends on lattices alone" become an explicit rule, and should SLH-DSA be added
   as a third signer on the release root?

## 10. Plan status at the end of the day

- **Item 1 (release PQ epoch):** prepared; the signing is the operator's, due by 2027-01-19 (the key ends 2027-01-26).
- **Item 2 (profile machinery):** built in [`profile.rs`](../../crates/om-core/src/crypto/profile.rs).
- **Item 2, second half (per-peer 1:1 floor and the authenticated reject of ADR-0120 K3):** built with the session
  reset. [ADR-0285](../../decisions/ADR-0285-authenticated-session-reset-and-resend.md) defines the signed
  `SessionReset` (object type 68), which authenticates by the reporter's device signature and not by the session it
  replaces. `om-core` now records each message it cannot decrypt, asks the sender to re-send it, and lets the sender's
  fresh session replace a lost or rolled-back one only in answer to that request (K4, K11, P1). The per-device floor
  (the highest 1:1 generation accepted from each contact device, and the account head's minimum) refuses a new session
  below it with a reset of reason 4 (K3). The person sees one line while a message is being asked for again, and one
  line if it could not be sent again; nothing is lost without a signal. The floor travels with a conversation to a
  newly linked device, and in the history backup ([ADR-0289](../../decisions/ADR-0289-one-to-one-floor-in-the-history-backup.md):
  body version 3, written only when a floor is above generation 1), so a restore and a new invitation with the same
  contact keep it. A reset of reason 4 gets no answer, which ends what would otherwise be a refuse-and-report loop.
- **Item 3 (group PQ):** the trigger-3 review is done ([`2026-12-11-pq-group-bandwidth-review.md`](2026-12-11-pq-group-bandwidth-review.md)) and the size
  limit is decided ([ADR-0284](../../decisions/ADR-0284-size-limit-for-the-first-pq-group-profile.md), 256 leaves). The migration wire is decided in
  [ADR-0286](../../decisions/ADR-0286-group-migration-record.md): a group moves by an RFC 9420 ReInit carrying a signed
  `GroupMigration` record (object type 69, since type 32 went to `GroupRouteRecord`), the group's profile and floor live
  in a new critical GroupContext extension `om.group_profile`, and today's groups are named as CryptoProfile 2
  `OM-Group-Classical-v1`. Devices that are not ready are set aside in the signed record and re-added later, never used
  to fit a size limit. `om-core` checks the record, the bindings, the profile rule and the set-aside bounds
  ([`migration.rs`](../../crates/om-core/src/groups/migration.rs)); G-V19-4, G-V19-6 and G-V19-7 are closed. Sending a
  migration and the join check wait for the move to OpenMLS 0.10.0 final, and no group moves before the ADR-0107
  triggers hold.
- **Item 7 (deploy ledger and relay release):** section 4 item 5 overstated the gap. The relay release uses the web
  release's chain: the same 2-of-3 root, the same delegation with its ML-DSA-65 co-signature, and
  [`verify-relay.mjs`](../../infra/cloudflare-home/release/verify-relay.mjs) requires that co-signature whenever a PQ root is pinned. The relay digest log
  is verified by the same [`digest-log.mjs`](../../apps/web/build/digest-log.mjs). The Ledger helper signs only the classical root share, because a
  Ledger cannot sign ML-DSA; the PQ root share is signed by [`pq-ceremony.mjs`](../../apps/web/build/pq-ceremony.mjs). Nothing is left to add here beyond
  question 2 (an online-key PQ co-signature), which is decided as not yet.
- **Items 4 to 6:** wait on outside events (published constructions, final RFCs) and need no work now.
