# ADR-UIUX-0030 — Desktop feedback: one search, one composer pill, answerable device notices

- **Status:** Accepted
- **Date:** 2027-01-02
- **Decided by:** operator (the feedback of 2027-01-02); the agent chose the shapes below
- **Amends:** AGENT_UX_BRIEF sections 5 and 6a

## Decisions

1. **One search on a wide window.** The top bar's field finds chats and settings. The Settings list has its own search box
   only on a phone, and the composer carries a search icon only on a phone.
2. **One composer pill.** "+", the words and the voice or Send button sit inside one outline. The mic is there while the
   box is empty and Send takes its place when there is something to send (unchanged).
3. **One X in the Omnibar, after the words.** It empties the field, and closes the Omnibar when the field is empty.
4. **A device notice can be answered.** "It was me" stops the enrollment or agent notice on that device. The notice still
   appears on every device and nothing can suppress it (MULTI_DEVICE_SYNC, R-166); each device is answered separately and
   Settings > Devices keeps the list. The limit: someone holding an unlocked device can answer the notice on that device
   only.
5. **Edit all settings asks first**, with a warning, every time it is opened.
6. **Agent access** offers 6 months and 1 year too. Core's limit (366 days) and "it has an expiry" (ADR-0421) stand.
7. **A contact's name at the top of a chat opens the contact**, where the nickname is (ADR-0196).
8. **Wide windows** give a page a readable column, and each protection level is one block.
