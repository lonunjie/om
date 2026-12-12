# Store distribution readiness (PR-004)

- **Status:** Checklist, not a listing. OM has no store listing and none is planned for the beta: the PWA is the canonical client and stores are optional conveniences (ADR-0178). PR-004 binds only a store listing.
- **Date:** 2026-12-12
- **Gate:** PR-004 `distribution_store_compliance` (claim `project_app_store_distribution`). Store obligations are distribution-local ([`LEGAL_AND_OPERATIONAL_BOUNDARIES.md`](../constitution/LEGAL_AND_OPERATIONAL_BOUNDARIES.md) section 6): meeting them may never add a decryption key, central content review, a global account service or a service other distributions must use.
- **Read before use:** store rules change. Check each row against the store's current guidelines on the day of submission; this page records what OM has, not what a store requires today.

## Checklist

| Area | What the Apple App Store and Google Play ask for, in short | What OM has today | Gap and who closes it |
|---|---|---|---|
| Deleting an account | An app that creates accounts must let the person start deletion inside the app (Play also wants a web link) | Built in the web app (ADR-0294): Settings > Delete this identity signs an AccountRetirement, tells contacts, retires the identity's Home queues and wipes the device. An identity with more than one controller device can't be deleted in the app yet | Play's web link for deletion, and deleting an identity with several controllers. Native apps need the same screen |
| Reporting abuse | Apps with user-to-user content need a way to report and block people, and published contact details | Block exists (`BlockPerson`). Abuse reports go to a private GitHub form described in the privacy notice; there is no report button next to a person or message | Add "Report" beside Block: it blocks and opens the report form with nothing from the chat filled in (end-to-end encryption means the reporter chooses what to share). Agent work; the procedure itself needs counsel (PR-001) |
| Content filtering | Stores ask how objectionable content is limited | Nobody can message a person without an invitation or an accepted request (ADR-0126), and the Home cannot read content | Explain this in review notes. No server-side filtering is possible or allowed |
| Privacy labels and Data safety form | A declaration of what data is collected and why | [`BETA_PRIVACY_NOTICE.md`](BETA_PRIVACY_NOTICE.md) lists what the hosted Home and web host can observe | Fill the forms from that notice for the shell's own behavior. Operator, after counsel (PR-001) |
| Encryption export | Both stores ask about encryption; Apple also asks about distribution in France | Open-source, published cryptography (X25519, ML-KEM-768, ChaCha20-Poly1305, AES-GCM-SIV, Ed25519, ML-DSA-65) | Counsel confirms the export classification and any notice before the first listing |
| Who signs the binary | Apple signs App Store builds; Play uses Play App Signing for new apps, so Google holds the shell's signing key | The bundle inside a shell verifies against OM's own release roots (ADR-0077, ADR-0130, ADR-0178 rule 3), so a store key signs only the thin shell | No change to the design. Say this in the listing so people know what the store signature does and does not prove |
| Code not in the binary | Apple limits apps that download and run code outside the reviewed binary | Shells package the bundle and verify updates by the ClientHost lifecycle | For the App Store, ship bundle updates as store updates, or get the store's review of in-app bundle updates first. Operator decision at listing time |
| A web view that adds little | Apple may refuse an app that only wraps a website | Shells add key storage in the device's secure hardware, background wake and push, call UI and share sheets (ADR-0178 rule 2) | Build the native capabilities before listing; none are released yet |
| Push and calls | VoIP pushes must show a call; push needs platform keys | Push and 1:1 calls are built, not released; PR-006 is open | PR-006 device runs (people with devices) |
| Age rating | A questionnaire; open chat raises the rating | Open chat between invited contacts | Operator answers at listing time |
| Licenses in the app | Store terms can conflict with copyleft | Clients are MPL-2.0 and Apache-2.0; only servers are AGPL | Keep AGPL out of store builds; see the packaging table in [`PROTOCOL_PATENT_COMMITMENT_DRAFT.md`](PROTOCOL_PATENT_COMMITMENT_DRAFT.md) section 4. Counsel |
| Developer account | A store developer account in the publisher's name | None | Operator opens it, only when a listing is wanted |

## What a listing would still need from people

The operator: the developer accounts, the forms and the decision to list. Counsel: privacy labels, export classification and the abuse procedure (PR-001). People with devices: PR-006. Agents can build the remaining missing feature above (a report button) without any listing; deleting an identity is built (ADR-0294).
