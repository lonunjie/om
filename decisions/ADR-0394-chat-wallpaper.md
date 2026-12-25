# ADR-0394 — A chat wallpaper on this device

- **Status:** Accepted (additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-25
- **Decided by:** operator's job request; details by the agent. It builds the wallpaper that [UI_UX_SYSTEM](../docs/architecture/ux/UI_UX_SYSTEM.md) lists under OwnMessenger.

## Decision

1. Settings > Appearance, under "More", offers a chat wallpaper: None (default), Plain blue, Plain grey, Dots or Stripes. It applies to every chat.
2. Each is drawn in CSS from colour tokens, so it follows light and dark. There are no image files and no upload. Status colours are not used.
3. The choice stays in this browser with the other display choices. Nothing is sent, synced or backed up, and nobody else can tell.
4. The wallpaper is never the contrast reference for text: text outside bubbles gets its own backing and every bubble an edge. High and forced contrast show no wallpaper.
5. Per-chat wallpaper, imported themes and imported images are not built.

## Where did authority go?

Nowhere. It is presentation on one device.
