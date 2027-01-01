# ADR-0465 — A large file sent straight to the other person, in pieces

- **Status:** Accepted by operator delegation (2027-01-01)
- **Date:** 2027-01-01
- **Scope:** `core_kernel`, `reference_client_ui`. No wire, crypto or Home API change.
- **Builds on:** ADR-0035, ADR-0150, ADR-0194, ADR-0343, ADR-0422 and its 2026-12-30 amendment. Closes what that amendment
  left open: the sending screen.

## Problem

Without a store, a file over 16 MiB could not be sent, although the receiving screen already downloads pieces offered
straight from the sender's device.

## Decision

1. **When.** A file too big for one object (over 16 MiB) that no store will take, because there is none or it has no room
   for such a file, is offered in pieces straight to the other person, in a one-to-one chat, only
   where the host has a direct channel and, where it has the same-Wi-Fi choice (ADR-0343), that choice is on for this
   contact. Otherwise the refusal is as before; if only the choice is off and may be turned on, the app says so. Who learns
   a network address does not change, and nothing is turned on by itself.
2. **Limit.** Each piece is one of the 16 live direct offers, so a file is at most 16 pieces (256 MiB less 256 bytes). The
   limit of live offers is not raised, so what Core holds sealed for them stays at 16 objects of 16 MiB at most. Core now
   holds the limit when a message is sent as well as when an object is prepared, and refuses the whole message (`quota`).
   The app checks the room before it seals anything.
3. **What the person is told.** Keep the app open on both phones, on the same Wi-Fi, until it arrives. A file shows the
   state of its least advanced piece, so it reads as received only when every piece was. "Take it back" takes all of them.
4. **Not kept.** As for any direct offer, a restart of the sender's app stops serving. "Send again" is not offered for a
   file in pieces; the person picks it again.

Not chosen: counting one large file as one offer with 32 pieces. That would let Core hold 512 MiB sealed on a phone. A
higher limit needs Core to seal each piece only when it is asked for.

## Where did authority go?

Nowhere. The other device sees sealed pieces, their sizes and times, over the channel the person already allowed.
