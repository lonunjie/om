# ADR-0437 — Group photo, sent inside the group

- **Status:** Accepted. The operator chose it (Majal, 2026-12-29, "Yes, the first way") from "sent inside the group: shrunk
  and encrypted like profile photos; no server storage, but someone's device has to pass it to new members". The smaller
  choices below are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md)
  P-09 (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently
  audited; no security claims".
- **Date:** 2026-12-29
- **Class:** additive. The frozen group wire is unchanged. One new Core-local application payload inside the group (kind 28).
- **Builds on:** [`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md),
  [`ADR-0176`](ADR-0176-v004-groups-wire-freeze.md) (`group-profile` field 1, `avatar_ref`),
  [`ADR-0357`](ADR-0357-optional-profile-photo-sent-only-to-contacts-in-session.md) (the small picture),
  [`ADR-0369`](ADR-0369-group-controls-people-expect.md) (what the reference names and where the photo lives was left open).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`,
  `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`;
  `discovery_first_contact`, `relay_reachability` and `time_ordering_events` by their summaries. Of the constitution only
  [`PRIVACY_GOVERNANCE_AUTHORITY.md`](../docs/constitution/PRIVACY_GOVERNANCE_AUTHORITY.md); not its digest or other documents.

## Decision

1. **Reference.** `avatar_ref` is `om:photo:sha256:` followed by the SHA-256 of the picture's bytes. It changes by
   `control.profile.set`, under `room.manage_profile`, like the name. Removing the photo clears it.
2. **The picture.** The same small picture as a profile photo (ADR-0357 decision 2): made on the device, at most 32 KiB,
   WebP, JPEG or PNG, checked again by Core.
3. **Carriage.** The bytes travel as an application payload inside the group's encryption,
   `{0: 28, 1: 1, 2: media_type, 3: bytes}`. Nothing is published or stored on a server.
4. **Who sends.** The device that changed the photo, once its Commit is accepted, to the group's devices. The device that
   let someone in, to the newcomer's devices. A queued copy is encrypted again if the epoch moves.
5. **Receiving.** A device keeps a picture only when its hash is the one the group's state names. So the sender has no
   power: only the committed profile chooses the photo. A device holds at most three per group and forgets them with it.
6. **On screen.** The group list, the chat's header, the group's details and its profile, with initials when there is no
   picture. It is chosen where the name and description are, and the change shows in "Recent changes".
7. **Not included.** Photos for Spaces or communities, a photo before joining by a link, and history export.

## Where did authority go?

To the group's own profile, changed by whoever may change the name. The Beacon sees one more sealed message for each
destination, of a size that shows it is larger than a short text, and nothing about what it is.

## Consequences

- An older build drops kind 28 and shows initials, with no notice. A change of name by an older build keeps the
  reference. A release note must say that everyone needs the update to see group photos.
- There is no way to ask for a missed picture. A device that was away longer than the delivery lifetime, or was let in
  by a device that does not hold the picture or runs an older build, shows initials until the photo changes.
