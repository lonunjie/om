# OM Settings: progressive disclosure (brief for a session, 2026-12-21)

Decided by Majal (operator), Dec 21: settings follow one progressive-disclosure design, and every future setting must find its place in it.
Record this as an ADR (UI/UX ADR series, docs/ux-design/design-decisions/) plus a short rule in AGENTS.md so future agents follow it.

## Today (apps/web/src/core/Shell.tsx, SettingsMenu ~line 842)
Flat list of up to 12 rows + Add profile: Lock, Display, Devices, Recovery, Protection, Backup, Alerts, Message delivery, Plugins,
History, Help, Delete identity. Search already exists (keep it). Problems:
- Three overlapping safety rows (Lock, Recovery, Protection); Backup and History overlap.
- No Profile row (name, photo, address) at all.
- Plugins on the main list though plugins are deferred past the first real release.
- Delete identity sits on the main list next to everyday rows.

## Target structure

Top: **profile card** (photo or initials, name, OM address). Tap = edit name/photo/address. "Add another profile" lives inside it.

Main list (7 rows, everyday words, one-line hint each):
1. **Notifications** (was Alerts)
2. **Privacy and safety** = Lock + Protection + Recovery key + safety codes + blocked people
3. **Chats and storage** = Backup + History/archive + import/export + media allowance + typing/read signals
4. **Devices**
5. **Appearance** = Display, theme, text size, motion (incl. loader style), language
6. **Your Beacon** = message delivery, Guests (people using your Beacon), usage ring (roadmap), Other ways to set up
7. **Help and about** = Help, "What OM is made of" (roadmap), version, report a problem

Bottom of the main list, small: **Advanced** (folded): plugins and connected services (when they ship), diagnostics,
and **Edit all settings** (power mode: a searchable raw key/value list like about:config / Syncthing's advanced view,
with a one-line warning and per-key "reset to default").

Danger zone: "Delete this profile" moves to the bottom of the Profile page, red, with its existing confirmation.

## The rule for every setting (current and future)
Each setting is registered once in a settings registry (key, default, page, tier, search words, owner ADR). A test fails if a
setting is rendered but not registered, or registered without a tier. Tiers:
- **Tier 0, no setting:** prefer a good default. Add a setting only when reasonable people truly differ.
- **Tier 1, page top:** most people change it at some point (e.g. notification sound, theme). Max about 5 per page.
- **Tier 2, page "More" fold:** occasional or situational (e.g. media download limits, typing signals).
- **Tier 3, Advanced page:** technical or rare (e.g. Beacon endpoints, plugin permissions, diagnostics).
- **Tier 4, raw only:** experts/debug; visible only in Edit all settings.
New settings start one tier deeper than their author thinks, and move up only on evidence (a user request or a support report).
No global Basic/Advanced mode switch: people don't know which mode they need. Disclosure is per page.

## Words
Everyday words on every row and hint. "Beacon" may appear here (Settings and explainers are its home); no "relay",
"Worker", "Home". Headings and row titles without full stops. Search keywords keep old names (alerts, delivery, relay,
lock, recovery) so people still find things.

## Build notes
- Move routes, keep old deep links working (redirect old page ids).
- Each merged page keeps its sub-sections as headed groups, not nested menus (one level deep only).
- Desktop: two panes (list left, page right) as now; phone: list then page.
- Keep the type-to-search behaviour; add search into the raw editor too.
- Tests: registry test, deep-link redirects, search finds every row by old and new names, screenshots 390x844 and 1280x800 light/dark.
- Same session can also add Ctrl/Cmd+K: a centred search over chats, people and settings (desktop). Keep the omnibar search at the top of the chat list; do not centre the list's search.
