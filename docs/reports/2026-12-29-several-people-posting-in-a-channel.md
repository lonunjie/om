# Several people posting in a channel: the choice to make first (2026-12-29)

**Ask:** "Keep building." (operator, 2026-12-29), for the row "More than one person posting in a channel. Wire format
allows 64. The first version left it out (ADR-0365)".

**Finding:** nothing was built. The frozen channel objects can list several signing keys, so they need no change. What is
missing is how a second person's post gets to the owner's Beacon, and the design does not say. Every way needs a new
private message or a new Beacon rule, so it is the operator's choice.

## Design sources read

Read in full: [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md),
[`space-publication.cddl`](../../spec/cddl/space-publication.cddl), Core's `publication.rs`, ADR-0087, 0122, 0128, 0160, 0265,
0273, 0365 and 0439. Read in part: the constitution digest, the channel summary lines, `channel.rs`, the app's channel
code and the Beacon's write route. Not read: the other documents the design gate lists for channel code (crypto, identity,
metadata, UX and the rest). Whoever builds reads them first.

## How it is today

- A channel has its own account on one device. It is the only one that signs the channel's state and posts
  (ADR-0365 decisions 2 and 8).
- Only the Beacon's owner can write channel pages: owner admission plus a per-channel publish capability (decision 5).
  Someone else cannot upload, even with a key the channel lists.

## Options

**1. Through the owner's device (recommended).** The owner names a contact who may post. That person writes in OM, the text
goes to the owner privately, and the owner's OM posts it with the channel's existing key.

- Readers and the Beacon learn nothing new. No Beacon update and no change to published channel objects. Readers on older
  builds see the posts as usual.
- Posts wait until the owner's OM is open. The other person asks the same way to edit or take back a post.
- Needs a new private message between the two (permission to post, and the submitted post).
- Size: about one full job.

**2. Straight to the owner's Beacon.** The other person gets their own signing key and uploads their posts.

- Posts appear while the owner is away.
- Needs a new Beacon rule that lets someone who is not the owner write to the owner's storage, limited to their own log,
  and a way to take that away. Beacons need an update.
- The Beacon learns each writer's network address and posting times. Readers can tell that there are several writers and
  which posts share one, without names.
- Still needs a private message to hand over the permission. Core and the app assume one current key, so both change, and
  builds from before that would miss new posts from all but the newest key.
- Size: several jobs.

**3. Leave it for later.** A channel keeps one writer.

In options 1 and 2 only the owner manages the channel: the other person cannot rename it, delete it or add people.

## Where did authority go?

Option 1: the owner's device still signs everything; a named contact may have text posted until the owner removes them.
Option 2: a named contact holds a posting key and write access to one log on the owner's Beacon until the owner revokes
both.
