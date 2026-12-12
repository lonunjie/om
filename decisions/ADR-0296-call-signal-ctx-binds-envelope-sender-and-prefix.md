# ADR-0296 — A one-to-one call signal's AEAD context binds the envelope sender and K10 prefix (delegated; wire)

- **Status:** Accepted for engineering. Amends ADR-0218 rule 2 (additive pointer there). Changes the W2 call-signal
  wire before any release: one-to-one calls are built but off by a build setting and are in no release declaration
  ([`SNAPSHOT.md`](../SNAPSHOT.md)), so no deployed client needs the old context. The specialist-review release
  obligation that ADR-0218 records for its rules 2 to 4 is unchanged by this ADR. No security claim: the beta keeps
  saying "not independently audited; no security claims".
- **Date:** 2026-12-12
- **Decided by:** crypto review agent, from finding F1-3 of the AI crypto review done at the owner's direction
  ([`2026-12-12-ai-crypto-review-area-1-one-to-one.md`](../docs/reports/2026-12-12-ai-crypto-review-area-1-one-to-one.md)),
  under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them
  yourself. Decide well.").
- **Scope:** `calls` (ADR-0217), the AEAD associated data of a `CallSignal` sealed in an established one-to-one
  session. The CallSignal body, its kinds (including the group kinds 7 and 8 frozen under ADR-0293, which travel over
  Room MLS and are untouched) and every vector of `call-signal-vectors.json.gz` are unchanged.
- **Builds on:** ADR-0218 rule 2, ADR-0132 rule 2,
  [`ONE_TO_ONE_SESSION_MANAGEMENT.md`](../docs/architecture/crypto/ONE_TO_ONE_SESSION_MANAGEMENT.md) (K10 prefix),
  ADR-0137 section 3.

## Context

An ordinary one-to-one envelope is `[sender, prefix-or-null, header, ciphertext]`, and its ratchet `ctx` is
`OM-CBOR [sender, prefix-or-null]`, so both outer fields are authenticated. ADR-0218 rule 2 made a call signal's ctx
the bare label `OM-CALL-SIGNAL-CTX-v1`, which separates call signals from messages but drops the sender and the
prefix from the associated data. The session AD still binds both identity keys and the session is chosen by the
sender key, so the review found no exploit; but on the call path a changed or stripped prefix was not detected,
unlike on the message path.

## Decision

1. The ratchet `ctx` of a sealed one-to-one `CallSignal` is
   `OM-CBOR [ "OM-CALL-SIGNAL-CTX-v2" (text), sender (the envelope's first element, bstr of 33 bytes), prefix (the
   envelope's second element: the K10 InitHeader or null) ]`.
2. It always differs from the ordinary message ctx (an array of three elements starting with a text string versus an
   array of two starting with a byte string), so a call signal still cannot open as a message or the reverse.
3. The receiver tries the call ctx only where it did before (an existing, selected session, after the ordinary
   decrypt fails without mutating the ratchet). It builds the ctx from the envelope fields it received.
4. The label-only v1 ctx is withdrawn and not accepted. The registry entry for `OM-CALL-SIGNAL-CTX-v1` is replaced by
   `OM-CALL-SIGNAL-CTX-v2`.

## Consequences

- An attacker who strips or swaps the K10 prefix on a call signal now fails AEAD authentication, as on the message
  path. Test: `crypto::store::call_signal_ctx_tests` in `crates/om-core/src/crypto/store.rs`.
- Builds of `main` from before this change cannot exchange call signals with builds after it. No release carried
  calls.
- No new primitive, key or field. The sealed-delivery wrapper (ADR-0142) is unchanged.
