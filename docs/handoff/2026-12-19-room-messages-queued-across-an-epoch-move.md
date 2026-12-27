# Room messages queued offline, across an epoch move, 2026-12-19

Follow-up to [`2026-12-19-queued-messages-sealed-afresh.md`](2026-12-19-queued-messages-sealed-afresh.md), which fixed queued 1:1 messages and left Room (group) frames
unchecked. Roadmap row: "Messages arrive reliably, in order, while the other person is offline".

Design sources read: ADR-0121 (whole: authorization epoch, past-epoch window), ADR-0173 (whole: rule 3 allows re-sending
an event under the winning branch with the same EventID), ADR-0189 section 1.3 (per-Room routes), the carriage outbox and
sealing code (`crates/om-core/src/groups/carriage.rs`, `carry.rs`), the send and receive paths of `groups/flow.rs`, the
OpenMLS and fake engines' `decrypt_application`, and the host driver (`packages/om-core-wasm/src/groups-driver.ts`).
Not read in full: the documents `design_gate.py needs` lists for `crates/om-core` (crypto, discovery, identity, metadata,
relay, time), and [`GROUP_CHAT_ARCHITECTURE.md`](../architecture/groups/GROUP_CHAT_ARCHITECTURE.md) and [`GROUP_COMMIT_AND_STATE_CONVERGENCE.md`](../architecture/groups/GROUP_COMMIT_AND_STATE_CONVERGENCE.md) beyond the sections cited there. No wire
object, label or vector changes; one additive stored field (`groupCarriage.appResend`, omitted when empty).

## What was checked

- **The week-old seal: not a problem for Rooms.** The Core outbox keeps each frame unsealed (`OutItem.wire`); the host seals
  it with `group_frame_send` at the moment it deposits (`drainOutbox`), so every wrapper gets a full week from the deposit
  (capped by the route's own key expiry). Nothing resends old wrapper bytes. Application frames have no age limit in the
  outbox (only queued route updates expire).
- **The epoch move: a real loss.** An application frame is MLS-encrypted when it is written, at the Room's epoch then.
  Receivers open only the current epoch (both engines keep no past-epoch window yet; ADR-0121 rule 4 asks for 2). A phone
  that wrote a Room message offline, while another member changed a setting, added or removed someone or refreshed keys,
  polls first when it comes back (the driver polls before it drains), merges the Commit, and then sent the old-epoch
  ciphertext: every receiver refused it as `wrong_epoch`, silently, and the sender showed it as sent.

## Done

- `groups/flow.rs`: a sent message's plaintext event and epoch are kept in `groupCarriage.appResend` while any of its frames
  is queued (keyed by a SHA-256 of the ciphertext). `group_outbox_rekey` runs after every group step (`Core::group_step`):
  a queued frame whose Room has moved to another merged epoch is encrypted again at that epoch, once for all its
  destinations, as the same event (same EventID and clock), so receivers deduplicate (ADR-0173 rule 3). A Room it can no
  longer encrypt to (left, or an own Commit pending) is left alone and retried after the next step.
- `group_app_current` (used by `Core::group_frame_send`): a host that read the outbox before the re-encryption and passes
  the older ciphertext gets the current one sealed, so the race loses nothing.
- The kept plaintext is forgotten when the frames leave (`carry_outbox_done`, and every rekey pass).
- Tests in `crates/om-core/tests/groups_carriage_2b.rs`: `a_room_message_written_offline_arrives_after_the_epoch_moved` and
  `a_host_that_read_the_outbox_before_the_epoch_moved_still_sends_the_current_frame`, each failing with its half of the fix
  removed (fake engine; the first also with stock OpenMLS). Also run: `groups_carriage_2b` (both engines), `groups_carriage`,
  `groups_flow`, `groups_loopback`, `groups_core`, `groups`, `groups_openmls`; clippy clean.

## Residual and still open

- A re-encrypted edit or LWW write is ordered by its new epoch at receivers while the sender's own log keeps the old one
  (registers are epoch-major, ADR-0121 rule 3); ADR-0173 accepts the same for re-sends after a fork. Call signals are not
  re-encrypted (they rekey per epoch anyway).
- If the sender lost the post capability at the new epoch, receivers refuse the re-sent message, as they would have refused
  the old one; the sender is not told. A small follow-up could check the capability before re-encrypting and say so.
- ~~The past-epoch window (ADR-0121 rule 4, default 2) is still not implemented in either engine.~~ Built 2026-12-27: both
  engines keep the group's `past_epoch_window` epochs, and a message in flight while a Commit lands is read, authorized
  as at the epoch it was sent in. Call keys and support messages stay current-epoch only (ADR-0293 F1), and nothing is
  heard from a device that has since left the Room (ADR-0198 rule 4) or been revoked or quarantined, so a message a
  removed member sent just before the removal is still lost.
- **Found, not fixed: Room routes are never renewed before they end.** A per-Room route lasts 30 days (`ROUTE_TTL_S`) and
  is replaced only after a removal (ADR-0189 1.3) or when route debt finds no valid route. A quiet Room with no removal for
  30 days would leave senders with `route_stale` routes ("queue and refresh"), and the design does not say who refreshes or
  when. This needs a design answer (renew before expiry, for example at two thirds of the lifetime, and send
  `route_update` to the roster) before it is built; it is the next delivery item worth an agent's time here.
