# ADR-UIUX-0019 — Settings: one progressive-disclosure design, and every setting registered

**Status:** Accepted (operator decision, 2026-12-21). UI/UX track; changes presentation only. It does not change Core
authority, protocol meaning, defaults that protect people, or any trust or consent rule.

**Sources:** the operator's words of 2026-12-21 ("settings follow one progressive-disclosure design"; "any new settings in
the future should find its own place in the progressive disclosure design"); the brief
[`2026-12-21-settings-progressive-disclosure.md`](../../handoff/2026-12-21-settings-progressive-disclosure.md);
[`AGENT_UX_BRIEF.md`](../AGENT_UX_BRIEF.md) sections 1, 3 and 6a; [`UI_UX_SYSTEM.md`](../../architecture/ux/UI_UX_SYSTEM.md)
(navigation doctrine, OwnMessenger); [`NAVIGATION_AND_OMNIBAR.md`](../../architecture/ux/NAVIGATION_AND_OMNIBAR.md)
(settings are Omnibar results; destructive actions keep their confirmation);
[`SECURITY_PRIVACY_PROFILES.md`](../../architecture/ux/SECURITY_PRIVACY_PROFILES.md) ("every setting must explain the human
effect"; protection level reachable from Settings and the Omnibar).

## Context

Settings grew one row per feature: Lock, Display, Devices, Recovery, Protection, Backup file, Alerts, Message delivery,
Plugins, Import and export, Help and feedback, Delete this identity, plus Add identity. Three rows overlap on safety (Lock,
Recovery, Protection), two on keeping chats (Backup file, Import and export). There is no place for who you are (name,
address). Plugins sit on the main list although they come after the first real release (ADR-0345). Delete sits next to
everyday rows. Every new feature would add another row.

## Decision

1. **Structure.** Settings opens on a **profile card** (photo or initials, name, OM address). Tapping it opens the
   **Profile** page, which holds "Add another profile" and, at its bottom, **Delete this profile** with its existing
   confirmation. Under the card is a **main list of seven rows**, each with a one-line hint:
   Notifications, Privacy and safety, Chats and storage, Devices, Appearance, Your Beacon, Help and about.
   Below them, smaller and apart, **Advanced** (plugins' own settings when they ship, diagnostics, and "Edit all
   settings").
2. **What goes where (today's pages).** Notifications = Alerts. Privacy and safety = Lock, Protection (with link previews),
   Recovery and the safety code. Chats and storage = Backup file, Import and export. Devices = Devices. Appearance =
   Display. Your Beacon = Message delivery and Guests. Help and about = Help and feedback. Advanced = Plugins. Profile =
   Add identity, Delete this identity.
3. **One level deep.** A main-list row opens one page. A page shows its parts as headed sections, never as a further
   menu. Desktop shows list and page side by side; a phone shows the list, then the page.
4. **Tiers.** Every setting has exactly one page and one tier:
   - **Tier 0, no setting.** Prefer a good default. A setting exists only where reasonable people truly differ.
   - **Tier 1, page top.** Most people change it at some point. About five per page at most.
   - **Tier 2, the page's "More" fold.** Occasional or situational.
   - **Tier 3, Advanced.** Technical or rare.
   - **Tier 4, raw only.** Shown only in "Edit all settings" (a searchable key and value list with a one-line warning
     and a per-key reset to default).

   A new setting starts **one tier deeper** than its author thinks, and moves up only on evidence (a person's request or
   a support report). There is **no global Basic/Advanced switch**: disclosure is per page.
5. **The registry.** Every setting and every settings action is registered once, in
   `apps/web/src/core/settingsRegistry.ts`, with its key, default (for a setting), page, section, tier, search words and
   owning ADR. A test fails when a setting is rendered but not registered, or registered without a valid page or tier.
   Rendered settings carry `data-setting="<key>"`; each page section carries `data-settings-section="<section>"`.
   Feature work never adds a main-list row: it registers its setting on an existing page at the right tier.
6. **Words.** Everyday words on every row and hint. "Beacon" may appear in Settings (its home, operator 2026-12-21).
   Never "relay", "Worker" or "Home" in UI text. Titles and row names have no full stop. Search keeps the old names
   (alerts, delivery, relay, lock, recovery, backup, display, plugins and the rest), so a person who learned the old
   list still finds everything, from the Settings search and from the Omnibar.
7. **Addresses.** New pages have their own addresses (`/settings/profile`, `/settings/notifications`,
   `/settings/privacy`, `/settings/storage`, `/settings/devices`, `/settings/appearance`, `/settings/beacon`,
   `/settings/help`, `/settings/advanced`). Every old address (`/settings/lock`, `/settings/recovery`,
   `/settings/protection`, `/settings/backup`, `/settings/history`, `/settings/alerts`, `/settings/delivery`,
   `/settings/display`, `/settings/plugins`, `/settings/delete`) still opens: it goes to the new page, on its section, and
   the address bar shows the new address.
8. **Held by audited text.** **Connected services** (every plaintext-reading grant, service and bridge, with revoke)
   stay "in Settings, next to Devices" as
   [`ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md`](../../architecture/client/ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md)
   rule 7 requires: when they ship they are a section of the Devices page, never only under Advanced. The brief's
   "plugins and connected services" under Advanced is read as the plugins' own settings; if the operator meant the grant
   list too, that needs an ADR against rule 7 first. Help and about carries the line saying which site serves the app
   ([`CLIENTHOST_UPDATE_LIFECYCLE.md`](../../architecture/client/CLIENTHOST_UPDATE_LIFECYCLE.md) rule 4, "Settings →
   About").
9. **Unchanged.** Destructive and security actions keep their confirmations; no setting is moved to a place where it is
   applied silently; settings that reveal something still start off; protection level stays reachable from Settings and
   the Omnibar.

## Build order

- **Job 1 (this record's first commit):** this ADR, the registry and its test, the profile card, the seven rows and
  Advanced, pages that group today's screens as headed sections, old-address redirects, search by old and new names.
- **Job 2:** regroup each page's contents properly (one heading level, Tier 1 at the top, Tier 2 behind "More"), the
  Advanced page with diagnostics and "Edit all settings", the serving-site line on Help and about, Ctrl/Cmd+K over chats, people and settings, screenshots at
  390x844 and 1280x800 in light and dark.
- **Later (roadmap):** profile photo and name editing on the Profile page (needs a Core field first), the Beacon
  free-usage ring, "What OM is made of" under Help and about.

## Consequences

The main list stays seven rows however many features ship. Each setting has one home that a test keeps honest. Old
habits and links keep working. The cost is one registry entry per new setting, and a short decision about its tier.
