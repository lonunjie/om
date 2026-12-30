# ADR-0444 bot card and link vectors

`python3 verification/prototypes/service-card-wire/gen_vectors.py` writes `vectors.json` (stdlib only). The card is
encoded with the services-wire Python codec and replayed by the Rust codec in
`crates/om-codec/tests/service_card_vectors.rs`; the link vectors are replayed by the Core in
`crates/om-core/tests/groups_bot.rs`. Signatures are structural placeholders: the Core checks real ones, the signer and the device role (`Card::open`). This is
one repository's own evidence, not an independent implementation.
