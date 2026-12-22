# Design summary: content, abuse and evidence

<!-- sources: 2cb26b1f7c528d4e97d43aaf63671edfe5df613c85c55931fcb578e7411d16f6 -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.

## Content
- Text is `RichTextV1`: a tree of blocks, inlines and marks. HTML, CSS, JavaScript and Markdown are never wire formats; pasted input is sanitised locally. [RICH_TEXT_AND_CONTENT_SECURITY §RichTextV1; ADR-0061]
- W0 accepts block types 1 to 3 and inline types 1 to 3; lists and later nodes travel as an extension beside a valid body, or in the body only when every recipient device supports them. [RICH_TEXT_AND_CONTENT_SECURITY §RichTextV1]
- Enforce limits (bytes, blocks, inlines, depth, URL, code, mentions) before allocating or rendering; values are configuration, not identity. [RICH_TEXT_AND_CONTENT_SECURITY §Limits]
- Link schemes are a registry: `https`, `http` with a warning, `om:` validated; never `javascript:` or arbitrary `data:`. Show the real destination; themes cannot change it. [RICH_TEXT_AND_CONTENT_SECURITY §Links]
- Decrypted content stays hostile: validate, then safe decoder or sandbox. No trust in names or MIME type, no auto-extraction, no inline SVG or HTML, limits against decompression and image bombs, safe fallback on a bad preview. [RICH_TEXT_AND_CONTENT_SECURITY §Hostile content boundary; ADR-0062]
- Code blocks are text only; language hints never run or download code. Spoiler is visual, not access control. [RICH_TEXT_AND_CONTENT_SECURITY §Code and quotes; RICH_TEXT_AND_CONTENT_SECURITY §Spoilers]
- Never compress attacker text together with secrets before encryption. [RICH_TEXT_AND_CONTENT_SECURITY §No message compression oracle]
- A link preview fetcher must block private and metadata addresses, revalidate redirects, resist rebinding and bound time and size; Maximum Privacy never auto-fetches. [RICH_TEXT_AND_CONTENT_SECURITY §2026-09-23 LinkPreview]
- A mention carries the AccountID: mention only current members, render others as text, strip on forward. [RICH_TEXT_AND_CONTENT_SECURITY §Mentions]

## Where enforcement lives
- Enforcement belongs to whoever has custody or authority (user, relationship, group or Space governance, provider, catalog). Advice may be shared; no safety service is protocol truth and the OM Project is never a required recipient, banner or reputation holder. [DECENTRALIZED_ABUSE_MODERATION §1; ADR-0099]
- No universal plaintext access, client-side scanning of private chats, global reputation score, proof of personhood or master blocklist. [DECENTRALIZED_ABUSE_MODERATION §15; ADR-0017]
- Hostile clients can ignore UI limits: recipients, relays and providers enforce. Reject cheaply (bounds, ticket, replay, quota) before expensive work. [ABUSE_SAFETY_AND_REPORTING §Enforcement boundary; DECENTRALIZED_ABUSE_MODERATION §22]
- Unknown senders get Message Requests through IntroGate: small, rate limited, no large attachments, no group add without consent, no calls. Creating identities is cheap; unsolicited reach is the scarce thing. [ABUSE_SAFETY_AND_REPORTING §First-contact boundary; DECENTRALIZED_ABUSE_MODERATION §5]
- Local block, mute and hide are private; the blocked person is not told. Blocking cannot stop a new identity and must not claim to. [DECENTRALIZED_ABUSE_MODERATION §3; DECENTRALIZED_ABUSE_MODERATION §4]

## Group and Space moderation
- Capabilities are separate (redact, slow mode, timeout, restrict, remove, ban, admission, topics, pin, install service); no single Admin bit. Actions are signed as the moderator; redaction never pretends the author deleted. [DECENTRALIZED_ABUSE_MODERATION §6]
- Remove ends membership; ban also denies re-admission. Timeouts, bans and restrictions end only by a committed lift, never by a clock. [DECENTRALIZED_ABUSE_MODERATION §Remove vs ban; ADR-0128; ADR-0122]
- Acting against a governance principal needs governance authority or quorum. [DECENTRALIZED_ABUSE_MODERATION §2026-09-24 verification rulings; ADR-0122]
- A `ModerationDecision` is a record for export and appeal; it changes nothing by itself. Effect comes from a committed control transition or `moderation.redact`. Its times carry no authority. [DECENTRALIZED_ABUSE_MODERATION §8; ADR-0128]
- A Space acts in a group only through the group's accepted authority binding and a committed `SpaceDelegatedIntent`; no invisible cascade. [DECENTRALIZED_ABUSE_MODERATION §7]
- No universal appeals court; scopes publish their own appeal route. Captured governance: leave, export, fork. [DECENTRALIZED_ABUSE_MODERATION §9]
- Policy imported from another community becomes new local policy, never its authority. [DECENTRALIZED_ABUSE_MODERATION §16]

## Reports and evidence
- Core response is block plus a user-chosen `EvidencePackage` sent wherever the user wants, or nowhere. It holds only selected content and needed context: no history dump, contacts, backup keys or capabilities. [EVIDENCE_AND_EXTERNAL_REPORTING §1; EVIDENCE_AND_EXTERNAL_REPORTING §2; ADR-0047]
- State what is provable: 1:1 is deniable, so content is reporter-held evidence; MLS group messages carry transferable signatures a third party can verify; a history bundle proves only who shared it. Ordinary messages get no extra AccountID signature. [EVIDENCE_AND_EXTERNAL_REPORTING §3; ADR-0063; ADR-0128]
- Evidence is encrypted to the moderators at the report's epoch; demotion does not claw back, and reporters are told. Appeal holds are capped at `hold_max`, at most 180 days past original expiry. [ADR-0123 §Decision]
- A store or provider may add its own `ReportTarget`; reporting stays an explicit disclosure outside delivery. [EVIDENCE_AND_EXTERNAL_REPORTING §4]

## Advisories, providers, services
- `SafetyAdvisory` is signed advice; each subscriber chooses ignore, warn, hide, approve or block. Providers never resolve AccountID advisories into delivery capabilities. [DECENTRALIZED_ABUSE_MODERATION §13]
- For non-public subjects use a labeler-scoped reference; it prevents enumeration by strangers only, not linking by those who know the id. `OM-SAFETY-REF-v1` stays unused; a DS-HASH label is registered before W3. [DECENTRALIZED_ABUSE_MODERATION §14; ADR-0128]
- A provider may refuse, delist or rate limit in its custody, never change AccountID, governance or history elsewhere. [DECENTRALIZED_ABUSE_MODERATION §17]
- Public surfaces (Publications, directories, catalogs, public blobs) need their own illegal-content process; PR-014 blocks a project-run public surface until it exists. [ABUSE_SAFETY_AND_REPORTING §2026-09-24 public-surface; DECENTRALIZED_ABUSE_MODERATION §19]
- Services and bots get no ambient reach: consent, scoped capabilities, rate and hop limits, revocation. Bridge traffic stays marked as foreign. [DECENTRALIZED_ABUSE_MODERATION §20; DECENTRALIZED_ABUSE_MODERATION §21]

## Not built (as the sources state)
- `BuildEvidencePackage` is unbuilt; "Report" blocks then links to an external form and attaches nothing. [ADR-0295 §Decision]
- Authority and anti-spam behaviour is under verification gate V-016. [DECENTRALIZED_ABUSE_MODERATION §25]
