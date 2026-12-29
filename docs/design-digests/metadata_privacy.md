# Design summary: metadata_privacy

<!-- sources: 7c9ccf8e93829433f26d827d42506a514e105949559cc16d6f85518e329fe9ac -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> This area is read in full by the code that changes what a Beacon or another person learns. These lines are what neighbouring work must not break.

## Claims
- Metadata privacy is per surface and per path: never a "private metadata" badge, and content E2EE never implies that timing, size, IP, membership or push use is hidden. [METADATA_THREAT_MODEL §1; METADATA_THREAT_MODEL §18; ADR-0098]
- Say the effect plainly. When one operator runs contact page, intro service and mailbox, say it can connect them; never assume co-located roles do not collude. [METADATA_THREAT_MODEL §18; METADATA_THREAT_MODEL §20; ADR-0130]
- No claim against a global observer, provider collusion, endpoint compromise or what participants legitimately know. [METADATA_THREAT_MODEL §19]

## Identifiers on the wire
- AccountID, ConversationID, SpaceID, ServiceID, BridgeID are never network addresses or given to a relay or BlobStore: scoped opaque capabilities only, different per provider. [METADATA_THREAT_MODEL §4; METADATA_THREAT_MODEL §20]
- Relays never see raw MLS or session messages: a fresh randomized wrapper per destination; MLS `group_id` is random and unrelated to ConversationID. [METADATA_THREAT_MODEL §5; ADR-0128]
- Private room and space rosters and roles go only to members, end to end; nothing private is published in a directory. [METADATA_THREAT_MODEL §6; SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Space privacy and distribution]
- Following a Publication creates no roster shown to the publisher or others. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Subscriber privacy and discovery]
- Key material providers get no account-wide state in bundles; keys 3 and 4 are retired and rejected. [ADR-0140 §Decision]
- Established 1:1 deposits are sealed (no sender, ConversationID or ratchet header visible). [METADATA_THREAT_MODEL §20]

## Blobs, size and timing
- Encrypt before upload; filename, caption, type and conversation identity are never given to a blob provider. Size is visible unless padded, so do not imply otherwise. [METADATA_THREAT_MODEL §7; STORAGE_AND_BLOB_ARCHITECTURE §Blob model]
- Moving a blob copies the same ciphertext; a zero-budget policy never causes billable use. [STORAGE_AND_BLOB_ARCHITECTURE §Provider migration; STORAGE_AND_BLOB_ARCHITECTURE §Required tests]
- No silent cover traffic; padding is bounded; heavier protections are policy choices with stated cost. [METADATA_THREAT_MODEL §8; METADATA_THREAT_MODEL §20]

## Things that reveal something start off or stay direct
- Typing: off by default per direction, only on an already open direct channel, never through a Beacon or a group, nothing stored. [ADR-0204]
- Profile photo: optional, small, re-encoded without EXIF, sent only to contacts inside 1:1 sessions and kept in step between own devices and in the sealed backup (restored only into the same account), never published or in invites. [ADR-0357 §Decision; ADR-0357 §Amendment 2026-12-23: own devices, backups and a contact's new device (decision 6)]
- Push carries no text or identifier and one token is never shared across profiles toward different parties. [METADATA_THREAT_MODEL §9]
- Direct calls can show the peer your IP; say so. [METADATA_THREAT_MODEL §15; METADATA_THREAT_MODEL §18]

## Services, bridges, discovery
- A trigger message is already a disclosure to the service; plaintext read means no egress without `plaintext_egress`; a person's own agent connection is excepted. [ADR-0124 §Decision; ADR-0129; ADR-0421 §Decision]
- Invocation sends only the selection: no ConversationID, roster, history or capabilities by default. [METADATA_THREAT_MODEL §12]
- Bridge fingerprints are keyed per Room; no bridge-to-bridge relay or retroactive export by default. [ADR-0124 §Decision; METADATA_THREAT_MODEL §13]
- Directory records carry no AccountID or account state; the IntroGate never needs one. [METADATA_THREAT_MODEL §10]
- Abuse control may link within one provider or surface, never across them. [METADATA_THREAT_MODEL §11]

## When you add a wire field, route or provider call
- Ask what each actor can now observe, deny, change or correlate, and update the MetadataExposureDescriptor and observer matrix with it. [PRIVACY_GOVERNANCE_AUTHORITY §Design review question; METADATA_THREAT_MODEL §17]
- Authority stays scoped, replaceable and non-composable. [PRIVACY_GOVERNANCE_AUTHORITY §Core authority rule]
- A Home sees only the recovery record's size bucket (one of four) and write times, never the contact count. [ADR-0199 §Decision]
- Never claim the veto board hides a poster's class, or proves there is no objection, against a hostile Home; never log request digests, capabilities or class. [ADR-0234 §Ruling]
