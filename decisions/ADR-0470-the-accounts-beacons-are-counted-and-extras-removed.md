# ADR-0470 — The account's Beacons are counted, and extra ones removed, from Settings (operator request)

- **Status:** Accepted: the operator asked for it on 2027-01-02 ("how do I find out how many Beacons I have and delete the extras"). No security claim.
- **Date:** 2027-01-02
- **Amends:** [ADR-0377](ADR-0377-one-beacon-per-person-and-nothing-left-behind.md) and [ADR-0454](ADR-0454-delete-every-beacon-and-start-new.md): until now a Beacon could be deleted only during setup or with a deleted profile.
- **Design sources read:** the `ux_accessibility_personalization` and `client_endpoint_distribution` documents and ADRs in full; `discovery_first_contact` and `relay_reachability` by summary.

## Context

OM showed a person only the Beacon it uses. Extra ones, left from earlier setups, were visible only in Cloudflare's dashboard.

## Decision

1. Settings > Your Beacon, on its second screen (tier 2), has "Beacons in your account", one closed row until it is opened. It is offered to the person's own Beacon, not to a
   guest, and only where the main Beacon's address is one that setup makes.
2. After the Cloudflare sign-in it says how many Beacons (Workers named `om-relay*`) the account has, with when each was last changed. A
   sign-in with several accounts asks which one. Other Workers are neither counted nor shown.
3. A Beacon whose address this profile uses (the main one, a backup, or one it is still moving away from) is marked and **never offered for
   removal**. If an address in use cannot be matched to a Worker (another domain), nothing else in the list is offered either.
4. Every other one can be removed, one at a time, after its own confirm. It names what is destroyed (undelivered messages, guests'
   mailboxes, channel pages, the recovery record) and says that OM cannot tell who else uses it: another device, profile or guest may.
5. A removal counts only when the account's list no longer names the Beacon; an unknown outcome says so.
6. The permission is kept in memory only while the list is open, and handed back on "Done" or on leaving the page.

## Limits

- OM holds no setup value for the extra Beacons, so it cannot ask them who uses them.
- A storage bucket made for a removed Beacon's files (ADR-0425) stays in the account, as it does for every other way of deleting a Beacon.
  The person is told its name before confirming and after removal. OM does not delete it: the list's sign-in asks for no storage
  permission, and OM will not ask for more to tidy up (2027-01-02).
- A page closed outright cannot hand the permission back; it then lapses by itself.

## Where did authority go?

Nowhere. The person's own Cloudflare sign-in could already delete these; OM does it for them after naming what is lost.
