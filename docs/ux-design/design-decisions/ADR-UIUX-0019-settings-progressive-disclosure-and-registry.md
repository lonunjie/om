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

## Job 2, as built (2026-12-21)

- **Passes.** Each page renders its sections twice: at the top with their Tier 1 settings (Tier 3 on Advanced), and inside a
  folded **More** at the bottom with their Tier 2 settings (`apps/web/src/core/settingsTiers.tsx`). A screen that holds
  settings of two tiers (Lock: how the device opens, and "Lock when away"; Appearance: light or dark and text size, then
  spacing and motion) shows only the current pass's own. Parts keep their own headings; a section adds none. Tests hold
  Tier 3 to the Advanced page, the Advanced page to Tier 3, and Tier 1 to at most five per page.
- **More than one Beacon** (`beacon.moreServices`) is Tier 2, in the Beacon page's More, not Tier 3: Advanced holds only
  plugins' own settings, diagnostics and the raw editor (decision 1). Its own toggle now reads "More than one Beacon", since
  "Advanced" is a page of its own. A return from the vendor's sign-in (ADR-0349) opens the fold, and now lands on
  `/settings/beacon` itself, so the redirect from an old address can no longer drop the return's query.
- **Advanced** is always offered: **Diagnostics** (version, build, coarse browser, installed, online, offline-ready, space
  used, light or dark; shown on the screen and copied only when the person asks; nothing is sent) and **Edit all
  settings** (every offered registered setting by key, with its value where this app can read it, its default, its page
  and tier; a one-line warning; search). It changes and resets only how OM looks on this device. Every other key opens
  its own page, so a lock, a protection level or a delivery change keeps its explanation and confirmation (decision 9).
- **Ctrl/Cmd+K** already opened the one Omnibar (NAVIGATION_AND_OMNIBAR: "focuses the same Omnibar surface rather than
  opening a separate expert-only command system"), centred on wide screens. Each registered setting is now a result by its
  own name and opens its page there, unfolding More when it lives there. The chat list's own search is unchanged.
- **Help and about** adds "About this app": version and short build (the git commit, `__OM_BUILD__`) with Copy, the site
  that serves the app (CLIENTHOST_UPDATE_LIFECYCLE rule 4), Install OM only while OM is not installed and the browser can
  install it (or on iOS, how to), and in More: **What's new** (`src/update/whatsNew.ts`, plain lines per version, shown
  once at the top of the chat list after an update and never on a first install; a test fails when package.json's version
  has none) and **Open-source licenses** (`licenses.txt`, generated at build time by `build/licenses.ts` from the modules
  really bundled and from `cargo metadata` for the release Core's normal, non-macro crates; a signed release fails the
  build when the crates cannot be listed). The install control moved here from the foot of the Settings list.
- **Your Beacon > What your Beacon can see** (Tier 2) restates METADATA_THREAT_MODEL sections 2, 4 and 7 in plain words,
  with the beta line and no security claim.
- **Chats and storage > Space used** (Tier 2) reads this browser's own estimate. There is no separate store of downloaded
  files: photos and files live inside their chats. So it offers no "clear old files" action rather than one that could
  remove messages; the design is silent on a media cache, and one is not invented here.

## Amendment: the polish pass (2026-12-21, operator's review of Help and about and Notifications)

Sources: the operator's message of 2026-12-21 13:16 (icons, "Notifications" not "Alerts", fewer words, notifications as a main
thing with per-kind control, a one-click prefilled bug report and an optional cleaned log, "group chat" rather than "Room" in
people-facing words) and the coordinator's agreed direction. Presentation only; no Core, protocol or consent rule changes.

- **Icons.** Every row in Settings has its own glyph and none repeats (a test holds the main list and the Get help rows to that):
  Notifications a bell, Privacy and safety a shield, Chats and storage an archive box, Devices a laptop and phone, Appearance the
  half-filled circle, Your Beacon a point sending out rings, Help and about a question mark, Advanced sliders; Report a problem a
  bug, Suggest an idea a light bulb, See what others reported an eye, Report a security problem a shield with an X (never the
  "protected" shield with a tick); on Lock: a key (add or change the password), a struck key (remove it), a fingerprint (use this
  device's prompt), an open padlock (stop locking, in the danger tint); the safety-code reminder a page. A row that opens another
  site ends in an arrow leaving a box, not a chevron, and says "opens GitHub in a new tab" to screen readers.
- **Colour groups.** The main list is three groups with a gap and a hairline between them, in their existing order: your messages
  (Notifications, Privacy and safety, Chats and storage) in the accent blue, this device (Devices, Appearance) in teal, OM and
  its service (Your Beacon, Help and about) in violet. Each page's own icon rows take its group's tint. The teal and violet are the
  theme's own accent and accent-soft turned 45 degrees round the OKLCH hue circle (CSS relative colours), so they follow any theme
  and light or dark; on OM Calm the icon keeps at least 4.5:1 on its tint in both (checked by computation; the browser's own
  gamut mapping may differ by a little). A browser without relative colours shows the plain accent. Advanced is neutral (secondary
  text on the sunken surface). "Report a security problem" is orange-red, mixed from the theme's danger and warning colours. No tint
  carries meaning by itself: each row's name says what it is (VISUAL_LANGUAGE_COLOR_ICONS_AND_ASSETS, "never the only carrier").
- **Headings.** A screen written as a page (its title an h1) shown as one section of a titled Settings page now renders one level
  down (`HeadingShift` in om-ui's `Text`), so a page has one h1 and no skipped level.
- **Words.** "Notifications" everywhere ("Alerts" is gone from people-facing text, including the mute hints); a section is a line
  or two, and the rest sits behind an info button that opens in place (`InfoMore` in om-ui). On the Beacon page the service is
  "your Beacon" throughout (Settings is the Beacon's home); "Delete this profile" and "Add another profile" replace "identity" in
  Settings; Appearance's own heading is "Appearance"; Help's part is "Get help"; row hints have no full stop. Group chats are "group
  chats" in the new Settings words (the app-wide rename from "Room" is a separate job; code, specs and ADRs keep "Room").
- **Notifications page.** One line, one clear state ("On for this device" or "Off on this device", announced when it changes), one
  button. Who learns what, the iPhone condition, the honest limit and "calls ring only while OM is open" sit behind the info button.
  It stays **off until the person turns it on**: a browser shows no notification without the person's own tap, and the push
  service (Google, Apple or Mozilla) learns when this device is woken, which is something revealed to others, so it starts off
  (ADR-0210; NOTIFICATIONS_AND_PUSH; the constitution's consent before anything leaves a device). The Maximum Privacy question
  and pause stay as they were.
- **The early ask.** So that nearly everyone turns them on, OM asks early, in first run's natural moment: once the person has a chat
  or a message has arrived, a card at the top of the chat list says "Know when someone writes" with one big "Turn on notifications"
  button and "Not now". One tap asks the browser. "Not now" asks again a week later at the earliest, and after the third "Not now"
  it stops (Settings stays the place). Where the browser needs OM on the Home Screen first, it says so once.
- **Which chats notify you** (Tier 2, under More): "Chats" and "Group chats" (the second only where groups are offered), both on by
  default (`notifications.chats`, `notifications.rooms`). A kind that is off is applied the way a mute is (ADR-0311): the chats'
  mailboxes are quieted at the Beacon, so no wake comes for them; messages still arrive. **Calls and mentions are not offered:** a
  wake carries nothing (NOTIFICATIONS_AND_PUSH sections 1 and 4, ADR-0210), so while OM is closed this device cannot tell a call or
  a mention from any other message, and a switch for them would promise what OM cannot do. Offering them needs a design decision
  first (for example, the page decrypting in the background and showing typed local notices, or a typed wake class): owed to the
  operator, not invented here.
- **Report a problem** opens GitHub's form already filled in with the version, the build and a coarse device (browser and system
  family, and "installed app" when it runs from its icon); each is an ordinary field the person can change or delete. The form
  (`.github/ISSUE_TEMPLATE/bug.yml`) gains Build and an optional Diagnostic log field.
- **Add a diagnostic log** (`help.diagnosticLog`, Tier 1 on the operator's request): a ring of the last 150 app events kept in this
  browser (`apps/web/src/core/diagLog.ts`): start-up, going on or off line, which part of the app opened (never which chat),
  notification results, and uncaught errors (the error's name, its cleaned message and the file and line it came from). Every
  field is a short plain word, a number or yes/no; free text exists only in an error message and is cleaned (quoted text, links,
  email and OM addresses, IP addresses, key-like strings and long numbers are replaced) and cut to 140 characters. The person sees
  the whole log, with the version, build and device on top, before Copy; Clear empties it. Nothing is sent (CONSTITUTION C-31:
  diagnostics stay local, redacted and exported by the person). A web link is too short to carry a log, so it is pasted.

Not checked in a browser here: screenshots at 390x844 and 1280x800 in light and dark, the end-to-end specs, and how a real browser
maps the rotated tints; these are batched for the next run on a machine with a browser.

## Help and about additions: "What OM is made of" and Support OM (2026-12-21)

Sources: the ROADMAP row "A short in-app Help page 'What OM is made of' (the app, your Beacon, your keys) in plain words"
(operator, 2026-12-21) and the operator's Support OM notes,
[`2026-12-21-support-om-section.md`](../../handoff/2026-12-21-support-om-section.md). Both are registered here like every other
setting; no main-list row was added.

- **What OM is made of** (`help.madeOf`, section `madeOf`, Tier 1): one row on Help and about that opens in place. Three short
  parts (the app, your Beacon, your keys), a line that OM has no server of its own, and the beta line ("not been independently
  audited, and we make no security claims"). Everyday words only: "Beacon" yes; "relay", "Worker", "Home", vendor names and
  security claims no (a test holds it). It was a Tier 1 row because it answers "what is this" before anyone has to ask; it is the
  fifth and last Tier 1 entry this page may hold.
- **Support OM** (section `support`, all Tier 2, so it sits in the page's "More" fold: a new section starts one tier deeper than
  its author thinks, and Settings never presses anyone, AGENT_UX_BRIEF section 1). In order:
  1. **Invite someone** (`help.invite`) opens the usual invite sheet, with the person's own link, Copy and the share sheet.
  2. **Tell more people about OM** (`help.sharePost`): an editable message built from parts (an opening for one of five angles,
     one reason, a call to action, maybe an emoji), "Another wording" to shuffle, Share (the device's share sheet, where there is
     one) and Copy. It links to OM's public site, never to a personal invite, so strangers cannot use the inviter's guest places.
     Buttons for WhatsApp, Facebook, X and Threads, the rest under "More places" (Telegram, Bluesky, Reddit, LinkedIn, Mastodon,
     Instagram, TikTok). A place's button opens that site's own composer in a new tab with the text filled in where the site takes
     it; Facebook takes only the link (the page says so); Mastodon (no single site), Instagram and TikTok copy the text and say
     where to paste it. Nothing is posted until the person presses Post on that site; OM sends nothing itself.
  3. **Other ways to help** (`help.otherWays`): a short list (report problems, test on your own devices, help a friend set up, run
     a Beacon for family, review, star or share the project, code, design, words, accessibility) and a link to the project.
     Translation and a community place are left out until they exist.
  4. **Support development** (`help.supportDevelopment`), last and quiet: one row that opens a donation page in a new tab. It shows
     only when the build carries an https link (`SUPPORT_DEVELOPMENT_URL` in `apps/web/src/core/supportShare.ts`, null today), so
     no address, account or payment provider is in this repository until the operator decides them.
- Wordings are checked by a test: every one fits 280 characters, ends with the site's link, and makes no security claims.

Not checked here: the composer addresses of each site in a real browser (they are each site's documented share address as of
2026-12; LinkedIn's text prefill is the least certain), screenshots, and the end-to-end specs; batched for the next browser run.
