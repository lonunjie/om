# AI crypto review of OM: summary

AI crypto review · 2026-12-12 · summary of areas 1 to 9

**This was an AI review, done at the owner's direction (2026-12-12) in place of a human review.** One Claude session,
which did not write the code under review, read the design and code of each area from a fresh context and looked for
ways to break it. It is not an independent audit. The beta wording "not independently audited; no security claims"
is unchanged by it. No release was built or signed and no key was read or used. Each area report says which design
documents were read and which were not.

## Flaws found and fixed

| Area | Id | Severity | What an attacker could do | Fix |
|---|---|---|---|---|
| 6 groups | F6-1 | High | A group admin could add a hidden reader that survived the admin's own removal, or make a removal that removed nobody, because receivers did not compare a Commit's MLS adds and removes with the change it claimed | c788c3f |
| 1 one-to-one | F1-1 | Medium | Another account could claim a contact's identity key and pass as them | area 1 report |
| 3 device linking | F3-1 | Medium | Anyone who saw the link code for five minutes could read the history copied to the new device | ADR-0302 |
| 9 newer scopes | F9-1 | Medium (not in releases) | A Publication signing key removed instead of revoked kept posting | 224aa83 |
| 1 one-to-one | F1-2, F1-3 | Low | A full store of skipped message keys stopped a session; a call signal was not bound to its sender | area 1 report, ADR-0296 |
| 2 session reset | F2-1, F2-2 | Low | The restored security floor skipped relationships still being set up; a late duplicate made the sender drop a working session | area 2 report |
| 3 device linking | F3-2 | Low | A quarantined control device could sign a link notice | b0d4825 |

The device-linking fix (ADR-0302) is not in the frozen 0.2.0 build; both devices need a build with it.

## Open recommendations, most useful first

1. **Post-quantum groups, second pass (N6-1).** When the later ADR-0306 stages land, check that a joiner refuses a
   lower profile, that the migration record only moves forward and is checked, and that the 256-device cap holds on
   receipt.
2. **Release signing, for the January renewal (F8-1).** Make the renewed delegation the post-quantum epoch
   (`pqRequired`), then require it in the next client build.
3. **Recovery when every device is lost (F4-1).** The waiting time counts only while contacts have OM open on the
   web, so it can take weeks; count time between sessions as ADR-0154 allows, with a final check for objections.
4. **A fresh request key per address ticket (N7-1),** so a stolen device cannot open past contact requests.
5. **Before services and bridges ship:** bind a Room's service installation to its first control state (N9-1), and
   strip invisible and line-separator characters from bridge display text (N9-3).
6. **Smaller items:** the floor check against the incoming session's profile (F2-3), telling the sender about a
   refusal below the floor (F2-4), the link holder's ability to drop queued history items (F3-3), backups of
   disappearing messages once those are built (F4-2), rejecting an all-zero X25519 result in the hybrid KEM (N5-1).

## Accepted limits, as designed

Outer HPKE does not authenticate the sender (N5-2); the first address lookup trusts the domain and directory until key
transparency exists (N7-2); a hostile web origin can replace the service worker (N8-1); group-call participants can
spoof each other's media (ADR-0293).

## Area reports

[`2026-12-12-ai-crypto-review-area-1-one-to-one.md`](2026-12-12-ai-crypto-review-area-1-one-to-one.md),
[`2026-12-12-ai-crypto-review-area-2-session-reset-and-floor.md`](2026-12-12-ai-crypto-review-area-2-session-reset-and-floor.md),
[`2026-12-12-ai-crypto-review-area-3-device-linking.md`](2026-12-12-ai-crypto-review-area-3-device-linking.md),
[`2026-12-12-ai-crypto-review-area-4-backup-and-recovery.md`](2026-12-12-ai-crypto-review-area-4-backup-and-recovery.md),
[`2026-12-12-ai-crypto-review-area-5-sealed-delivery.md`](2026-12-12-ai-crypto-review-area-5-sealed-delivery.md),
[`2026-12-12-ai-crypto-review-area-6-groups.md`](2026-12-12-ai-crypto-review-area-6-groups.md),
[`2026-12-12-ai-crypto-review-area-7-address-discovery.md`](2026-12-12-ai-crypto-review-area-7-address-discovery.md),
[`2026-12-12-ai-crypto-review-area-8-release-signing.md`](2026-12-12-ai-crypto-review-area-8-release-signing.md),
[`2026-12-12-ai-crypto-review-area-9-newer-scope-decoders.md`](2026-12-12-ai-crypto-review-area-9-newer-scope-decoders.md).
