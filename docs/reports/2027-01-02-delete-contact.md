# Delete a contact — 2027-01-02

Branch `work/om-delete-contact`, not merged, not released. Decision and limits: [ADR-0476](../../decisions/ADR-0476-delete-a-contact.md).

- **Built:** Core intent `DeleteContact`, the button and confirm in contact details, the message-request return, the carry to linked
  devices. No wire or cryptographic change.
- **One choice beyond the approved behaviour:** a blocked contact must be unblocked before it can be deleted.
- **Kept on the device:** a hidden stub (keys, addresses, account id, their chosen name). Without it their next message could not be read.
- **Worth knowing:** the old chat stops receiving after some months, because a removed contact gets no key renewals.
- **Tests:** `crates/om-core/tests/delete_contact.rs`, `DeleteContactRow.test.tsx`, one browser test in `apps/web/e2e/relay.spec.ts`.
  Their results are those of the GitHub `verify` and `web-e2e` runs on the branch.
- **Not tried:** on a phone, or against a live Beacon. Spanish and Chinese text for the new lines is not written; English shows instead.
