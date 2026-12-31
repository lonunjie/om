# Design summary: discovery_first_contact

<!-- sources: 0aa7f97543be3cc1876136cb12d2b42070a635249c5267e5b94a15523e7ad253 -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Read the cited section when a line touches your change. Invite, request and discovery code needs the originals in full.

## Model
- Identity is cryptographic, names are aliases, discovery is rendezvous. Every route (invite, QR, address, capsule, LAN) ends in a validated, signed `ContactDescriptor`. No global username registry or root directory, no uploaded address book. [DISCOVERY_FABRIC §1. Goal; ADR-0019; ADR-0040]
- A public descriptor uses an alias-specific intro key and carries no AccountID, account state hash or private delivery capability. An expired descriptor is never used silently. [DISCOVERY_FABRIC §7. ContactDescriptor; DISCOVERY_FABRIC §8. Caching and expiry]
- Search results are hints; ranking, popularity or a referral are never verification or a trust score. [DISCOVERY_FABRIC §12. Search vs authentication; CONTACT_SHARING §3]

## The first-contact ladder
- Discovery, introduction permission, message request and accepted relationship are separate steps; a sender is never silently promoted. The one exception: the inviter's per-invite "Add them automatically" (first request, within 24 hours, told to the inviter; never for a published address). [INVITES_INTROGATE_AND_SPAM §1. Principle; ADR-0361 §Decision]
- Unknown senders: a small sealed payload, no attachments, no calls or ringing, rate-limited at the recipient's provider, not only in the client. [INTRODUCTION_AND_SERVICE_ACCOUNTS §Default unknown-sender limits; INVITES_INTROGATE_AND_SPAM §10. Failure and privacy rules]
- The `MessageRequest` is HPKE-sealed to the request key from a signed descriptor; the gate sees ticket, size, timing and network address, never the sender's AccountID, device or intro key. [INVITES_INTROGATE_AND_SPAM §5.1; ADR-0126]
- After Accept the relationship is `ACCEPTED_UNBOUND` until both `IntroIdentityBinding`s verify against active devices; only then key fetch and normal sessions. [INVITES_INTROGATE_AND_SPAM §Symmetric stable-identity binding]
- Reference Core: ticket signed by the recipient's Core (one use, 32768 bytes), 20 requests per hour and 100 per day per profile, refused ones dropped into one "requests from strangers" notice, peer chain over 16 entries refused. [INVITES_INTROGATE_AND_SPAM §2026-10-28 `core_kernel` first-contact profile; ADR-0181]
- Invite-bound and referral requests keep capacity the public queue cannot take; under pressure the person is told, never a silently empty inbox. [INVITES_INTROGATE_AND_SPAM §11; ADR-0360 §Decision]

## Invites, revocation, referrals
- Invites are scoped, expiring, revocable without touching accepted chats; an expired or revoked ticket fails closed. `max_uses` is per gate, so say "one use per server" with several. [INVITES_INTROGATE_AND_SPAM §3. Revocation]
- A public listing never publishes a reusable mailbox capability: short-lived tickets only. [INVITES_INTROGATE_AND_SPAM §4; ADR-0021]
- A shared contact is a subject-signed, expiring capsule with introduction data only; the person sharing is no authority and gains no capability. "Introduced by" shows only for a verified attestation from a contact. [CONTACT_SHARING §2; CONTACT_SHARING §3]
- Referral tokens are RFC 9578 type 2 Blind RSA with fresh blinding each time; not built in the reference Core. [INVITES_INTROGATE_AND_SPAM §Concrete referral-token profile]

## Addresses (`name@domain`)
- Strict identifier rules checked on the device; lookup only on the person's press, never while typing or in the background; the screen says who learns it first. [ADR-0290 §Decision]
- A found name is unchecked; a changed key or look-alike is shown before Send. First contact without key transparency is trust on first use and is said so. [ADR-0290 §Decision; KEY_TRANSPARENCY_AND_DIRECTORY §Directory is not identity root]
- No `key_transparency` claim before release gate PR-011; no global transparency authority. [KEY_TRANSPARENCY_AND_DIRECTORY §Optional transparency-profile release gate]

## Joining through an invite
- An invite may carry a single-use guest pass on the inviter's Beacon, never chainable; 10 guests and 5 new per day; a full Beacon means normal setup, not an error; guest of 30 days, then at least 30 more of deposit and drain. [ADR-0354 §Decision]
- A guest in a browser may turn on message alerts (off at first; ends with the place), never channel alerts: the inviter's Beacon must not learn which channels they follow. [ADR-0354 §Decision]
- The invitee is told the inviter's Beacon sees who and when, never what. After first use the app asks to finish setup and pauses sending after 24 hours; reading always works. "Beacon" appears only in Settings, info icons and explainers. [ADR-0354 §Decision]

## Requests, block, report
- Accept is delayed 10 seconds with Undo and sends nothing until then; Block on a request acts at once (no question) and is reversible; Ignore is remembered and reversible. [ADR-0360 §Decision; ADR-0362 §Decision; ADR-0363 §Decision]
- Report attaches nothing from the chat; the person opens the form. [ADR-0295 §Decision]
- A chat lost because both sides' routes ended comes back only through a new invite or lookup and an accept, into the same thread. [ADR-0352 §Decision]

## Services and businesses
- A bot or business is a typed ServicePrincipal, labelled automated, never an Account; it gets no unsolicited first contact by merely existing, and no directory is needed to create or keep one. [INTRODUCTION_AND_SERVICE_ACCOUNTS §Automation disclosure; DISCOVERY_FABRIC §2026-09-23 07:56 service discovery extension]
