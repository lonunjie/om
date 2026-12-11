# ADR-0285 — Authenticated session reset and re-send for 1:1 sessions (delegated; additive)

- **Status:** Delegated design decision (additive). Independent review remains required, including a human cryptographer before any security claim.
- **Date:** 2026-12-11
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.")
- **Scope:** the wire object and the Core rules that [ADR-0120](ADR-0120-one-to-one-session-manager-rules.md) K4, K3, K11 and P1 require but never specified. Adds one W1 object type (`SessionReset`, type 68), one domain-separation label, one Core-local in-session kind and Core behaviour. No W0 object, label or frozen corpus changes, and no audited text is amended.
- **Source:** ADR-0120; [`ONE_TO_ONE_SESSION_MANAGEMENT.md`](../docs/architecture/crypto/ONE_TO_ONE_SESSION_MANAGEMENT.md) sections 5 to 7; the V-003 model ([`verification/prototypes/v003-sessions/sessions.py`](../verification/prototypes/v003-sessions/sessions.py), `_recv_reset` and `RetryOnReset`); [`docs/reports/2026-12-11-crypto-agility-and-pq-readiness.md`](../docs/reports/2026-12-11-crypto-agility-and-pq-readiness.md) section 10.

## Context

ADR-0120 makes four promises that all rest on one missing piece:

- **K4:** on an authenticated reset that names a logical message, re-encrypt it on a fresh session, with bounded retries and then a visible delivery failure.
- **K3:** a receiver that refuses a session below the downgrade floor sends an authenticated reject naming the message, and the sender treats it as a reset.
- **K11:** a restored device answers a prekey message addressed to an old prekey with an authenticated reset.
- **P1:** a device that lost sessions does not broadcast; an undecryptable message triggers the reset and the re-send.

No object carries that reset. W0 has none, and Core only has an unused `SessionReset` notice code. Today a 1:1 envelope that opens at the delivery layer but fails at the session layer is counted as an integrity failure and dropped (`process_inner`, `Inner::Rejected`). Two more gaps sit next to it:

1. A contact device that lost its session and starts a new one is refused while the old session is still held (`SessionConflict`), so its messages are dropped too.
2. After first contact, neither side keeps a capability to fetch the other's first device's key bundle (`primary_fetch_cap` is never written), so nobody can start a fresh session with that device.

The cases that reach this path today are rare but real: an initial message that arrives after the receiver deleted the signed prekey it names (a sender offline for weeks), a session state that a crash or a platform restore rolled back, and, later, a restore that keeps relationships (ADR-0184 keeps only history today). The constitution asks for designs that survive failure and fail visibly (C-20, C-69). Silent loss of a message is neither.

## Decision

### 1. Who does what

The device that could not decrypt is the **reporter**. The device that sent the envelope is the **sender**. As in the V-003 model, the reporter only reports, and the sender re-sends on a fresh session that the sender starts. The reset hands the sender what it needs to start that session, so neither side has to hold a fetch capability from first contact.

### 2. When the reporter sends a reset

The reporter sends a reset for an inner envelope only when all of these hold:

- the sealed-delivery wrapper opened under a delivery key of this relationship, and passed the replay and expiry checks;
- the relationship is active and its relink is current;
- the envelope names a sender identity key that K12 binds to an **active** device of the contact's account, or of the reporter's own account (self-sync), in the head the reporter holds; a revoked device gets nothing (K9), and an unknown device is held as today (K12), not reset;
- the session layer failed with one of: no session; an unknown signed prekey or a consumed or unknown one-time prekey (the K11 case); a failed decryption; a new initiation that conflicts with the session the reporter holds (a contact that lost its state); or a session below the floor (section 6).

A malformed envelope, a replayed last-resort initiation (ADR-0131 ledger) or a binding failure is not reset. Opening the wrapper does not authenticate the sender (sealed delivery never does), but only the contact's devices hold this relationship's delivery key and route, so only they can make the reporter send a reset. A reset is never sent for unauthenticated junk from anyone else, and it cannot be used to make the reporter fetch keys or spend one-time prekeys.

The reporter records the failure in the same transaction as the replay record (K2): the SHA-256 of the inner envelope, the sending device, the reason and the wrapper's expiry. The wrapper is then acknowledged as handled, not counted as an integrity failure. A copy of the same envelope that arrives again is recognised by its hash and adds nothing.

### 3. The `SessionReset` object (type 68, W1)

```
SessionReset = {              ; body of a SignedEnvelope, label OM-SESSION-RESET-SIG-v1, role device
  0: 68, 1: 1,
  2: device-id,               ; reporter (the signer)
  3: device-id,               ; sender: the device that is asked to re-send
  4: conversation-id,         ; the relationship's ConversationID
  5: bstr .size 16,           ; reset_id, random
  6: [1*8 bstr .size 32],     ; SHA-256 of each inner envelope that could not be decrypted
  7: session-reset-reason,    ; 1 no_session, 2 unknown_prekey, 3 undecryptable, 4 below_floor
  ? 8: { 0: bstr .size 32,    ; a capability to fetch the reporter's key bundle
         ? 1: tstr }          ; the service that holds it
  ? 9: uint,                  ; the reporter's one_to_one floor (reason 4 only)
  ? 23: extensions,
}
```

It travels as the whole inner plaintext of an ordinary sealed-delivery wrapper to the sender's route for this relationship, in place of a session envelope, like the RecoveryNotice (ADR-0190 3.1). It needs no session, so a broken session cannot stop it. It is signed with the reporter's device credential key (Ed25519 plus ML-DSA-65), and the sender verifies it against the credential its pinned head commits to. It carries no time field: the wrapper's expiry and the replay record bound its life, and `reset_id` deduplicates copies.

`max_bytes` is 4092 and the list holds at most 8 hashes, so a reset always fits the 4096-byte delivery bucket, the same bucket as an initial session message.

The fetch capability is created once per relationship, granted at the reporter's own Home (`GrantKeyFetch`) and reused by later resets. It is confidential to the sender because only the sender can open the wrapper.

### 4. What the sender does

The sender drops a reset unless the signature verifies, field 2 is an active device in its held head (K9, K12), field 3 is the sender's own device, field 4 is this relationship, and `reset_id` is new. Then, for each named hash:

- It finds the copy it sent to the reporter with that hash. Every outgoing copy records the hash of its inner envelope and the session it went out on.
- If the copy belongs to a message whose bytes are still kept (section 5), is not deleted, has been re-sent fewer than 2 times to this device, and the device is still eligible (K5), it is re-sent.
- If the copy belongs to a message that cannot be re-sent, the sender marks that message as not delivered (`Rejected`, reason `unavailable`) unless it was already delivered or the reporter is one of the sender's own devices. This is K4's visible failure.
- A hash that matches no message is not a message (a control payload such as a relay update). It is counted, not shown.

When a re-sent copy went out on the sender's current session with that device, that session is broken for the reporter, so the sender drops it, stores the capability from field 8, fetches the reporter's bundle and starts a fresh session. The copies wait for it, never dropped. When the copy went out on an older session, the current session still works and the copy is re-sent on it at once.

After the re-sends, the sender sends a **reset answer** to the reporter on the session that carries the re-sent copies (or on the current session when nothing is re-sent): a Core-local in-session kind 19, `{0: 19, 1: reset_id, 2: re-sent count, 3: lost count}`. An older client ignores the unknown kind.

### 5. How long the sender keeps message bytes

The canonical bytes of every outgoing `ConversationEvent` (messages, and the hidden edits, deletes, reactions and lane events that travel like messages) are kept with the message for 14 days after it is sent. That covers the 7-day wrapper lifetime twice: the copy can wait 7 days at a relay, and the reset can wait 7 days on the way back. The bytes are dropped earlier when the message is deleted. The same text is already in the local history, so keeping the bytes exposes nothing new.

### 6. The downgrade floor (K3)

Every relationship records, per contact device, the highest 1:1 `security_generation` of any session accepted with it. The floor for a device is the maximum of that record and the contact head's `minimum_crypto_profile` one_to_one generation (ADR-0161). The record only rises. An initiation below the floor is refused before any secret work and answered with a reset, reason 4, carrying the floor in field 9. A sender that has no profile at or above that floor marks the named messages not delivered (`Rejected`, reason `unsupported`). It never retries lower. The record is not secret: when a restore that keeps relationships exists, the record is restored with them and merged by maximum (ADR-0120 rule 2). Today only one 1:1 profile exists, so the check never refuses an honest peer; it is there so that the second profile cannot be downgraded.

### 7. Replacing a session

A valid initiation from a device to which the receiver has an unanswered reset replaces the session the receiver holds with that device. Without such a reset the receiver keeps refusing it (`SessionConflict`), as today, so a contact cannot replace a working session at will. The initiation is checked exactly like a first initiation: prekeys, one-time-key consumption, the replay ledger and the floor. Crossed initiations keep the K4 lowest-ephemeral-key rule.

### 8. Limits against abuse

- **Amplification is at most one.** The reporter sends at most one reset for each newly recorded failure; a reset names every failure from that device that is still waiting, up to 8.
- **Bounded re-sends.** A copy is re-sent at most 2 times. A replayed or repeated reset adds nothing.
- **Bounded fresh sessions.** The sender starts a fresh session only when it actually re-sends a copy that went out on its current session. A contact that resets on purpose costs its own one-time prekeys and gets back only messages it was already sent.
- **No new recipients.** Only copies originally addressed to the reporting device are re-sent, after the K5 eligibility check, so a reset never reaches a device added after the send.
- **No downgrade.** A reset never lowers a profile, and the floor only rises.
- **Bounded state.** The reporter keeps at most 32 waiting failures per relationship (the oldest is then counted as lost) and the sender remembers the last 64 `reset_id`s.

### 9. Metadata

Every reset and answer is an ordinary deposit on the relationship's existing route, sealed and padded like any message, at the same time as other traffic. Relays see one more deposit of the size of an initial message. There is no broadcast (P1). The reporter's own Home learns that a fetch capability was granted once for the relationship, as it did at first contact, and later sees one bundle fetch. Nothing new reaches any provider.

### 10. What the person sees

- The reporter shows one line in the conversation: "A message from this contact couldn't be decrypted, so OM asked for it again." It goes away when the answer arrives, and the re-sent messages appear in their normal place.
- If the sender answers that a message is lost, or no answer arrives before the failure's wrapper expiry plus 7 days, the line becomes "A message from this contact couldn't be decrypted and couldn't be sent again."
- The sender sees nothing unless a message cannot be re-sent; that message then shows as not delivered.

## Alternatives considered

- *Send the reset inside the existing session:* rejected. The session is exactly what failed, so a reset on it is unreliable in the states where it is needed.
- *The reporter starts the fresh session itself:* rejected. The reporter often holds no capability to fetch the sender's bundle (the first-contact capability is not kept), and a reporter that has lost state should not spend the sender's one-time prekeys on a guess.
- *Let any new initiation replace a working session:* rejected. A contact could then replace a healthy session at will. Replacement is accepted only as the answer to a reset.
- *Broadcast a reset to every contact after a restore:* rejected by P1 (traffic and contact-graph exposure).
- *Keep every message forever for re-send:* rejected; 14 days covers the delivery windows and keeps storage bounded.

## Consequences

- K3, K4, K11 and P1 of ADR-0120 have a wire object and Core rules. The V-003 `RetryOnReset` behaviour is now the product behaviour.
- An older client that receives a `SessionReset` cannot read it and counts one integrity failure. Clients update quickly during the beta, so this is accepted and not gated.
- Requirements for review: the reset adds an authenticated, session-independent message that can make a contact re-send recent messages. The human cryptographer review of ADR-0120 covers it too.
