# AI crypto review, area 3: device linking

AI crypto review · 2026-12-12 · area 3 of 9

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit. The beta wording "not independently audited; no security claims" is unchanged by it.

## Design sources read

### Read in full

- [AGENTS.md](../../AGENTS.md)
- The six domains the design gate names for `flows/ceremony.rs` (crypto_1to1, including [`MULTI_DEVICE_SYNC.md`](../architecture/crypto/MULTI_DEVICE_SYNC.md);
  discovery_first_contact, identity_control_recovery, metadata_privacy, relay_reachability, time_ordering_events): all
  their documents, read in full for area 1 the same day ([area 1 report](2026-12-12-ai-crypto-review-area-1-one-to-one.md)).
- ADR-0192 (ceremony key schedule, comparison code, approval binding, replay and expiry rules, notice signer role).

### Required sources not read in full

ADR-0193 (owed notices), ADR-0195 and ADR-0226 (approval continuation form) and the other domain ADRs the design gate
lists. Their rules were taken from the code comments and the documents above. The one fix below only makes the code do
what ADR-0192 section 7 already says.

## Code reviewed

`crates/om-core/src/flows/ceremony.rs`: link encoding and decoding, the key schedule and envelope sealing, offer and
request, the existing device's inbound path (`on_link_request`, `on_link_intro`), reject and approve (`approve_inner`,
roster entries, history chunks), the new device's inbound path (`on_join_inbound`, `on_approval`, the continuation
manifest and chunks, `verify_and_adopt`, `adopt_roster`, `on_history_chunk`, `merge_history`), the sibling path
(`on_enrolled`, `stage_enrollment`, `notice_ok`), expiry, polling targets and `scrub_terminal_links` in `state.rs`.

## Findings

| ID | Severity | Status | Summary |
|---|---|---|---|
| F3-1 | Medium | Fixed (ADR-0302) | Anyone who sees the link (the QR code on screen, or the typed link) can, for five minutes, read everything the existing device sends the new one: the older chats, the contact list with its delivery routes, and the account's device list |
| F3-2 | Low | Fixed | A device accepted a link notice signed by a control device that is quarantined in the state the notice names |
| F3-3 | Note | Open | Whoever holds the link can also acknowledge (remove) items from the new device's response queue, so they can make a history transfer arrive incomplete |
| F3-4 | Note | Accepted | The new device's request carries no proof that it holds the keys it names |

### F3-1 (medium): a person who sees the link can read the copied history

**What happens.** The link holds the one-time secret `S`, the request queue's deposit capability `A_cap` and the
response queue's receive capability `B_recv`. Every ceremony key (`K_req`, `K_resp`, `K_code`, `K_bind`) is derived
from those link values alone (ADR-0192 section 3). The existing device seals the approval, every roster entry
(`roster_entries`: each conversation's peer account, credentials and delivery routes) and every history chunk
(`history_chunks`: the newest messages of every chat, as plain archive bodies) under `K_resp` and puts them in the
response queue. `B_recv` is the capability that reads that queue.

**Attack.** Someone who sees the QR code (a camera across the room, a screen share or recording during the five
minutes, a shoulder surfer) or the typed link has `S`, `B_recv` and the Home address. They poll the response queue
with `B_recv` and open every message with `K_resp`. They read the person's older chats, their contact list and the
routes to each contact, without touching either device. Nothing on either device shows it: the codes match, because
the attacker never sent a request. The one-request-per-offer rule and the code comparison stop an attacker from
linking a device, but not from reading.

**Why it matters.** [`MULTI_DEVICE_SYNC.md`](../architecture/crypto/MULTI_DEVICE_SYNC.md) says the snapshot is encrypted *for the new device* after explicit account
authorization. Today it is encrypted for anyone who saw the link. The QR code is shown in the open by design, so the
link is the weakest secret in the ceremony.

**Affected code and design.** `flows/ceremony.rs` `approve_inner`, `roster_entries`, `history_chunks`, `adopt_roster`,
`on_history_chunk`; ADR-0192 sections 3 and 4.

**Fix (done, ADR-0302).** The new device's
request adds fresh one-time public keys: an X25519 key and an ML-KEM-768 encapsulation key. The existing device, when
it approves, draws its own X25519 key, encapsulates to the ML-KEM key, and puts both in the approval. Every response
message after the approval (roster entries, history chunks, continuation chunks) is sealed under a key derived from
`K_resp`, the X25519 shared secret and the ML-KEM shared secret together, bound to the ceremony and the request digest.
The request keys are covered by the comparison code (the code is a MAC over the exact request bytes), so a substitution
shows as a code mismatch. A person who only saw the link then has neither shared secret. Both devices need the new
version; a new link version tells the new device which form to expect, and the older form is refused with the existing
"make a new link" copy, as ADR-0192 did for version 1.

As built (ADR-0302), no new link version was needed: the new keys are request fields 7 and 8, and the approver's X25519
key and ML-KEM ciphertext ride in the approval envelope's `enc` field, which was random filler of exactly that size.
A newer existing device drops a request without the keys; a newer new device refuses an approval sealed under the
link's keys alone. Test `someone_who_only_saw_the_link_cannot_read_what_follows_the_approval` derives every key from
the link, as an onlooker would, and shows that no response message opens, while the link still completes.

### F3-2 (low, fixed): a quarantined control device could sign a link notice

**What happened.** ADR-0192 section 7 says a receiver accepts a link notice only if the signer is an active control
device of the named state *and is not quarantined there*. A quarantined device stays in the state's `control` set.
`verify_and_adopt` (on the new device) checked the quarantine, but `stage_enrollment` (on every other device) checked
only `control`, and `notice_ok` checked neither.

**Attack.** A control device that the account quarantined (for example because it was reported lost) can still sign a
notice for an enrollment another device performed. The enrollment itself is still authorized only by a verified
successor state, so this cannot add a device. It lets a device the account no longer trusts author the text other
devices show about a new device.

**Fix.** `notice_ok` now requires the signer to be in the named state's `control` set and not in its `quarantined` set,
so both callers check the same rule. Test: `a_notice_signed_by_a_quarantined_control_device_is_refused` (fails without
the fix).

### F3-3 (note): the link holder can remove response items

`B_recv` reads and acknowledges. Someone with the link can remove history chunks or roster entries before the new
device fetches them, so the transfer ends as incomplete (the app already says so) or a conversation is not handed over.
This is a denial of service only, bounded by the five-minute ceremony. The F3-1 fix does not change it. A separate
read-only capability for the response queue would remove it; not proposed now.

### F3-4 (note, accepted): no proof of possession in the request

The request names a signing key and an identity key without signing anything with them. The request is authenticated
by `K_req` (anyone with the link) and by the person's code comparison over its exact bytes, and the approval binds its
digest. A request with someone else's public keys gains nothing: the device that sent it cannot use them. Accepted as
designed.

## What was checked and found sound

- **Expiry.** The new device refuses a link at or before its clock's now and more than 360 seconds ahead. Both sides
  drop ceremony messages at or after the recorded expiry; envelopes never outlive it.
- **One offer, one device.** Only the first well-formed request moves an offer to awaiting approval; later requests
  and messages of the wrong type for the state are dropped. A new offer expires unapproved earlier ones.
- **Approval binding.** The binding covers the request digest, the approver, the successor's hash, the notice digest
  and both counts, and the new device compares it in constant time (`lc::tag_eq`) before adopting anything. The new
  device also requires that the head lists its own credential rebuilt from its own keys, that the approver is an active,
  unquarantined control device with a listed credential, and that the notice verifies. The continuation form checks the
  manifest tag, the bounds, every index once, and the assembled digest, then runs the same full verification.
- **Approval on the existing device.** All or nothing (the profile is restored on any failure); only an active,
  unquarantined control device approves; a known DeviceID is refused; the successor is checked as a `link_messaging`
  transition before anything goes out.
- **Roster.** Each handed-over conversation needs an introduction from the approving device that verifies against the
  new head, the peer's head is pinned and verified as at first contact, and the new device makes its own routes and keys.
- **Cleanup.** At every terminal state the secret, the link, both capabilities, the code and the request keys are
  zeroized and dropped.
