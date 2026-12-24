# ADR-0377 — One Beacon per person, and nothing left behind (operator decision)

- **Status:** Accepted by the operator (Majal, 2026-12-24). All five decisions are built. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-24
- **Decided by:** operator (one shared Beacon, cleanup on delete); the mechanism follows the design documents below.
- **Amends:** [ADR-0376](ADR-0376-setup-names-cloudflare-and-explains-the-beacon.md) "You already use OM" points 2 to 5; [ADR-0192](ADR-0192-device-link-ceremony-transcript-mac-and-notice-signer.md) (one optional field in the link request); [ADR-0354](ADR-0354-invite-first-join-on-the-inviters-beacon-and-one-button-setup.md) (the guest registry also keeps device admissions); [ADR-0294](ADR-0294-delete-this-identity-engineering.md) (what deleting a profile offers).
- **Design sources read:** the `metadata_privacy`, `crypto_1to1`, `identity_control_recovery`, `constitution_governance`, `client_endpoint_distribution` and `ux_accessibility_personalization` documents and ADRs in full; `discovery_first_contact`, `relay_reachability`, `provider_deployment_supply_chain` and `time_ordering_events` by summary; [`home-api.md`](../spec/protocol/home-api.md) section 3; the [owner admission report](../docs/reports/2026-11-03-owner-admission-and-devices.md).

## Context

A second device needed its own Cloudflare sign-in and got its own Beacon in the same account. People ended up with several Beacons, and deleting a profile left the Beacon, its data and its queues behind.

The reason was the admission secret. Whoever holds it can create anything on the Beacon, account-private sync excludes provider credentials, and nothing else let a second device in. The owner admission report already named the answer: a scoped admission, given inside the approved link ceremony.

## Decision

### 1. Linked devices share one Beacon

1. **No secret travels.** The new device makes its own 32-byte admission secret and keeps it. Its sealed link request carries only the hash (request key 9, optional). The comparison code covers the exact request bytes, so the hash the person approves is the hash the new device sent. The Beacon's main secret never leaves the device that made it, and is neither shown, synced nor sent.
2. **The approving device admits it.** After the person approves, Core first asks the Beacon to admit that hash, and signs the new device into the account only when the Beacon has said yes. A refusal changes nothing in the account. If the link then fails, the admission is taken back. A device id the account knows or knew is refused before the Beacon is asked, because the link would fail.
3. **A device admission is per device and removable.** It does the owner's everyday acts: create queues, key pools, descriptors and introduction services; store blobs; register push, recovery records and inboxes; write the owner's channel pages; open calls; make guest passes; read usage and the release. It may **not** admit, list or remove devices, list or remove guests, or read or change the media spending setting. Those, and replacing the Beacon, stay with the main secret or the Cloudflare account.
4. **Removing the device ends it.** Core remembers which hash belongs to which device. When the account's authenticated state says a device is gone, whichever device removed it, the device holding the main secret has the Beacon end the admission and retries until that is confirmed. From then on nothing new can be created with it, its unused guest passes are void, and its queues take no more deposits. They stay readable for the 30-day floor (R-266) and then close. A removed admission is not admitted again.
5. **The new device needs no Cloudflare sign-in.** It reads the Beacon's address from the link the person scanned or pasted, and checks that the Beacon offers `om.devices.v1`.
6. **An older Beacon** (0.5.0 and before) does not offer the feature. Nothing is guessed: the new device says that the Beacon must be updated from the other device first (ADR-0358), and can still set up its own as before. Linking a device that already has its own Beacon works as it did.
7. The wire operations are in [`home-api.md`](../spec/protocol/home-api.md) section 3.7. The registry reuses the guest registry's object, so the update needs no new storage class.

### 2. Setup never makes a second Beacon by itself

When the sign-in finds a Beacon this device did not make, the page offers:

- **Add this device:** decision 1.
- **I lost my other device:** recovery on the **same** Beacon. Its program is uploaded again under the same name with a new main secret, which ends the old one; stored data stays, because the recovery record may be on it. Once recovery completes, admissions of devices that are no longer in the account are ended.
- **Start over on this Beacon:** deletes it and everything on it, after a separate confirmation that names what is lost: undelivered messages, guests' mailboxes, channel pages and the recovery record.
- **Someone else uses this Cloudflare account** (small): the only path that makes a second Beacon.

As built: recovery and "start over" are confirmed before a second Cloudflare sign-in, which may be to another account. The choice is therefore kept with the account and the Beacon it was made for. If the sign-in is for another account or Beacon, nothing is changed: the page names both and asks again. With several Beacons in the account, each button says what happens to that one ("Delete om-relay-2 and start over").

### 3. Deleting a profile leaves nothing behind

1. The account closes first (ADR-0294). Its channels' pages are deleted and its queues retired while the credentials still exist.
2. If no other linked device, profile on this device, or guest uses the Beacon, the person is offered **Remove my Beacon too**. This needs a Cloudflare sign-in and deletes the Worker and its stored data. It waits until the closing notices have been handed over or the person chooses not to wait.
3. If guests use it, the page says how many and that they lose their mailbox. It never removes silently. A guest whose place ended still counts until the mailbox closes, 30 days later (R-266); the Beacon's list gives only the latest day a place could end, so a guest who left early may count for longer than needed. A Beacon that answers "not found" may only have stopped hosting guests, so that is "unknown". A device that cannot tell who uses it says so instead of claiming nobody does.
4. If declined, refused or failed, the page names what is left and how to remove it in Cloudflare. A removal with an unknown outcome is checked before it is reported as done.

As built: the closing notices go first, then the channels, the other devices' admissions and the mailboxes, and only then this device's copy. If a channel or an admission would stay, the page says so and asks before the keys that could still remove it are wiped; a reload returns to it. The Beacon is called removed only when the account's list no longer names it. The offer is made only on the device that holds the main secret, when no other profile there uses the Beacon. A device admission carries no account, so with another profile on the device OM cannot tell whose an admission is: it leaves them and says so. A channel made on another device can be deleted only there, and copies that followers hold stay; the page says both before the confirm. A linked device that closed because its sibling did keeps its own copy until its person clears it.

### 4. An invited person who already uses OM

The join path asks first, before anything is created: "Already use OM on another device?" Someone who has already made a new OM may choose **Use my existing OM instead**. That closes the new account through decision 3, so the inviter is told, and then links this device. The page says first that chats begun in the new OM do not move. Two accounts are never merged.

As built: the question stands above the name on the join page. Choosing the existing OM makes nothing and takes no guest place; the other device's link names the Beacon, and the invitation waits until this device is linked. Afterwards the choice is on the guest's Devices page, beside "Finish setting up", and where the sign-in finds a Beacon the person already has. The guest place is then given back as "left", not "moved". It is offered while the person is still a guest and has no other profile on the device; someone who finished setting up deletes the profile and chooses "I already use OM". Core tells only people whose secure connection is finished, so for any closing the page says beforehand when somebody can't be told, and again afterwards.

### 5. A backup in the same Cloudflare account is not a backup

One account problem would stop both. The setup says so and creates nothing there; it asks for another account. Existing backups of that kind keep working and are labelled.

## Limits stated plainly

- **Removing the device that holds the main secret does not end that secret.** Only the Cloudflare account can replace it (decision 2, "I lost my other device"). Until then a thief holding that unlocked device could still create things on the Beacon. It cannot read messages or speak for the account.
- Only the device holding the main secret can admit devices. Another device is told to use that one.
- An approving device that runs an app from before this decision does not know the hash. It links the device without admitting it, so the new device is in the account but cannot use the Beacon until it is removed and linked again. OM on the approving device has to be updated first.
- An admission can only be ended while the device holding the main secret is online. Until then a removed device can still use space on the Beacon; the account itself has already refused it.
- The Beacon learns how many devices it admitted and which queues each made. It learns no name, account or device identifier. Separate Beacons showed Cloudflare the same grouping in one account.
- One Beacon is one point of failure for all devices. A backup in another account (decision 5) is the answer, not a second Beacon beside it.

## Alternatives rejected

- **Hand over the main secret:** it could not be ended for one device.
- **A Cloudflare sign-in as proof of being the same person:** it would make a provider account an identity authority.
- **The approving device makes the secret and sends it:** a secret would travel for no gain.
- **Add hashes to `OM_ADMISSION`:** every link and removal would need a Cloudflare sign-in and an upload.

## Consequences

The relay becomes 0.6.0. An owner updates the Beacon once before another device can share it. Tests cover a new device making queues with no sign-in, a removed device's admission failing, acts a device admission may not do, the main secret's absence from the request and from anything sent, and an older relay.

## Where did authority go?

Account authority did not move: a device joins only by the approved ceremony, and the account's signed state decides who is a device. The Beacon still has none. Control of the Beacon stays with the main secret and the Cloudflare account; a linked device gets the smaller, removable part it needs to use it.
