# ADR-0438 — Restored history shown above a new chat with the same person

- **Status:** Accepted. The operator approved it (Majal, 2026-12-29, "Yes, build it") after being told it is display only,
  matched by the other person's account, marked as unverified, from the backup file only, and only when that person kept
  the same account. The smaller choices below are by the agent under
  [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently
  audited; no security claims".
- **Date:** 2026-12-29
- **Class:** additive, local presentation only. No wire, file-format or stored-shape change.
- **Builds on:** [`ADR-0184`](ADR-0184-chat-history-backup-file.md) (the backup file; restored chats are read only and
  unverified), [`ADR-0206`](ADR-0206-relationship-restore-after-owner-recovery.md) rule 3 (after a new session, old messages
  from the backup file are shown by the authenticated AccountID and stay read only).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`,
  `crypto_1to1`, `identity_control_recovery`, `metadata_privacy`, `storage_retention` and
  `ux_accessibility_personalization`; `discovery_first_contact`, `relay_reachability` and `time_ordering_events` by their
  summaries.

## Context

A person who loses a device restores a backup file, then invites the same people again. The restored chat and the new one
showed as two entries with one name. ADR-0206 rule 3 already chose the presentation for owner recovery. This applies it
to any new invitation from an account the file names.

## Decision

1. **Match.** A restored chat is shown with a live chat when its saved AccountID equals the AccountID Core authenticated
   for the live chat. Names, nicknames and links are never used. A person who made a new account is not matched.
2. **When.** The live chat is active and not blocked. If several live chats have the account, one shows the history:
   an open one before a closed one, then the newest.
3. **One entry.** The restored chat no longer has its own row in the list while it is shown with a live chat. Several
   restored chats of one account are merged by sending time, and a message the live chat already has (or deleted) is not
   shown twice.
4. **Display only.** The restored messages stay where they were stored. They never enter the live chat's messages,
   session, replay records or outbox. They cannot be replied to, reacted to, edited, forwarded or reported, they send no
   read receipt, they are never unread and they make no sound.
5. **Marked.** The block starts with "From your backup file. Not verified", ends with "End of backup", and each run of
   messages says "From backup". The list preview says "Backup:" when the last line is from the file.
6. **Delete.** "Delete for me" and "Clear chat" remove restored messages from the profile.
7. **Agents.** Agent access does not read restored messages in a 1:1 chat.
8. **Not included.** The restored chat's nickname and stars are not carried to the new chat. Groups are not matched.

## Where did authority go?

Nowhere. The backup file gains no authority: it cannot create a contact, a session or a message anyone else receives.
Core's authenticated AccountID decides where the history is shown.

## Residual risk

The file is unsigned (ADR-0125 rule 5). A file made or changed by someone who knows its password can name any AccountID
and put invented text above the real chat with that person. It takes the person importing that file and typing its
password. The marks in rule 5 are the answer to this; they do not prove anything about the text.
