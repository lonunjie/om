# Design summary: ux_accessibility_personalization

<!-- sources: b01fab41ccdb1cc7c529b1a601ca1c7a3addd3f2e7aed2324210ac93d2fefe26 -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Read the cited section when a line touches your change. UI behaviour you alter needs the originals in full.

## Boundary between UI and Core
- `om-ui` sends typed intents and renders Core state; it never writes crypto, relay, recovery, account-control or event state, and there is no generic string RPC. [UI_CORE_PLATFORM_CONTRACT §Rule; ACTION_TO_CORE_INTENT_MAP §Rule]
- Outcomes: Committed, PendingAuthorization, PendingNetwork, PendingReconciliation, NeedsUserAction, Rejected. A timeout after a send is never shown as Rejected, and the UI never starts a second semantic operation for it. [UI_CORE_PLATFORM_CONTRACT §Core-facing UI model]
- Destructive intents (block, suspend or revoke device, approve link, change protection, start or veto recovery) need a Core-minted single-use nonce (5 minutes), only for a direct user action, never a suggestion or learned rank. [UI_CORE_PLATFORM_CONTRACT §Core-facing UI model; ADR-0181]
- Core sends machine reason codes; the UI owns the wording. Plain language only: never provider internals outside Advanced diagnostics. [UI_CORE_PLATFORM_CONTRACT §Error translation]
- Ask the PlatformAdapter what is available (`available | partial | unavailable`), never `isIOS`; an unavailable capability degrades visibly with no security fallback. [UI_CORE_PLATFORM_CONTRACT §PlatformAdapter; ADR-0055]
- A setting that changes privacy, notification routing, retention, provider, device, recovery, capability or message state goes through a typed intent; theme, density, tab order and the like stay local. [ACTION_TO_CORE_INTENT_MAP §Settings and OwnMessenger]
- Profile-bound work captures the IdentityProfile at dispatch; a result never lands in another profile. An unknown deep link with several profiles asks which one. [UI_CORE_PLATFORM_CONTRACT §IdentityProfile capture]

## Shell and navigation
- Calls, People and Files are tabs after Chats by default and can be hidden or reordered; Spaces and Publications are optional; with Chats alone there is no one-item tab bar; hiding one never removes the capability. [RECONCILED_INTERACTION_MODEL §2; ADR-0159; ADR-0432]
- Ordinary users never choose ciphers, relays, STUN/TURN or cloud resources; infrastructure sits under Settings > Advanced as plain policies. [PRODUCT_AND_UX_PRINCIPLES §What ordinary users should never be required to do; PRODUCT_AND_UX_PRINCIPLES §Default UX]
- Inside a chat the composer owns the lower zone; the Omnibar transforms it, never a second field; draft, reply and attachment survive. [UI_UX_SYSTEM §Conversation surface]
- Omnibar: typing or focusing sends nothing to any provider; learned ranking is per profile, local, clearable, keeps no raw query history; exact and pinned matches stay reachable; a late result never moves under Enter; destructive actions never auto-run or become default. [NAVIGATION_AND_OMNIBAR §Local adaptive ranking; NAVIGATION_AND_OMNIBAR §Command safety; ADR-0162]
- Layout follows window size (Compact, Split, Expanded, Multi-pane; seeds 600/840/1200 px), not device names. [ADR-0052; UI_UX_SYSTEM §Navigation doctrine]
- First run is invite-first with no address-book upload, and still states the Home tier facts (sponsor or co-resident observation, migration, client origin). [RECONCILED_INTERACTION_MODEL §11]

- On iPhone and iPad a browser goes no further than the Home Screen step, invited or not; an invitation is carried over by Copy in the browser and "I have an invite" in the app. [AGENT_UX_BRIEF §4. First run: the budget]

## Settings and alerts

- A choice about each of many things gets one setting for all and the same choice on each thing ("use my setting", on, off); where on reveals something, both start off and say so first. [AGENT_UX_BRIEF §7a. Blanket and per item]
- One progressive-disclosure design: no new Settings list row per feature; each setting registered once with a page and tier, new ones one tier deeper than expected; pages one level deep. [2026-12-21-settings-progressive-disclosure §The rule for every setting]
- One alerts area at the top of the chat list shows one alert: a line without a full stop, at most one button, "Not now" only where safe. New system alerts are a row in `systemAlerts.ts` (order is priority). Security notices are never queued or put away. [ADR-0359 §Decision]

## Security wording
- No routine padlocks or E2EE decoration; warnings are rare and actionable. Keep route, session continuity, "Verified by you", device authorization, recovery custody and real identity separate; a route is not a score. [RECONCILED_INTERACTION_MODEL §10; ADR-0058]
- A requester before binding is shown as "Unverified" with a self-chosen label. [ADR-0181]
- Never claim post-quantum or confidentiality more than the CryptoProfile gives; presets never change the profile. [SECURITY_PRIVACY_PROFILES §Post-quantum wording; SECURITY_PRIVACY_PROFILES §5]
- Protection (Recommended, Hardened, Maximum Privacy, Custom) is separate from experience (Focus, Balanced, Playful); neither changes the other; no preset weakens crypto. [RECONCILED_INTERACTION_MODEL §7; ADR-0037]
- Delete and revoke wording says the real scope: never promise erasure of data already on another device or copied public posts. [RECONCILED_INTERACTION_MODEL §10; UI_UX_SYSTEM §Groups, Spaces, Topics and Publication]

## Words and delight
- Everyday moments (first run, invites, empty lists, confirmations) sound friendly and modern; errors, warnings, security, permissions, recovery, deletion and money stay calm and exact; no full stop on headlines or buttons. A small burst of OM's own art at setup done, a new friend and a joined group, still under Less motion and Focus. [CONTENT_AND_MICROCOPY_VOICE §OM voice]

## Accessibility and motion
- WCAG 2.2 AA at least; primary touch targets 44x44 px; full keyboard use with visible focus; no colour-only state; 320 px reflow; large text; RTL with bidi isolation of names and messages. Regressions in shared primitives block release. [ACCESSIBILITY_AND_INPUT §Mandatory baseline; ADR-0057]
- Every gesture, voice or swipe action has a visible or menu and keyboard equivalent on the same semantic action. [ACCESSIBILITY_AND_INPUT §R15 semantic action parity]
- Motion explains, never delays input, is interruptible, and has a reduced-motion form; no layout shift (composer, scroll anchor, late avatars). [MOTION_AND_PERFORMANCE §Motion rules; MOTION_AND_PERFORMANCE §Layout stability]
- Optimistic UI for messages, reactions, mute, drafts; never show a security or control action as final before Core commits it. [MOTION_AND_PERFORMANCE §Optimistic UI boundaries]
- Budgets (p75, low-end Android): cold start 2.0 s, warm 0.5 s, INP 100 ms, shell 200 KB and critical JS+wasm 1.2 MB compressed. A miss needs an ADR waiver; phone measurements are now post-release evidence. [MOTION_AND_PERFORMANCE §Performance budgets; ADR-0115; ADR-0340]

## Themes and colour
- Themes are data only: no code, CSS, HTML, remote fetches or security meaning; assets use safe relative paths, hashes and size bounds; activation is atomic. [THEMES_FONTS_AND_PERSONALIZATION §Theme format; THEMES_FONTS_AND_PERSONALIZATION §Hard security boundaries; ADR-0054]
- Reserved surfaces (destructive, identity and device warnings, codes, link destinations, bot and bridge labels, permission and recovery prompts) use built-in icons, semantics and fonts. Imported fonts are hostile and sanitized. [THEMES_FONTS_AND_PERSONALIZATION §Reserved semantic UI; THEMES_FONTS_AND_PERSONALIZATION §Fonts; ADR-0129]
- Theme icons are decoration and cannot replace an action or security icon. User density, motion and alert settings beat the theme. [VISUAL_LANGUAGE_COLOR_ICONS_AND_ASSETS §Icon system; ADR-0162]
- Use semantic colour roles, not literals; each theme has light and dark with Auto; default is OM Calm (stable id `om.clear`); `border.strong` must reach 3:1. [VISUAL_LANGUAGE_COLOR_ICONS_AND_ASSETS §Functional color model; ADR-0179; ADR-0188; ADR-0068]

## Now
- Construction phase: every built feature is on in production builds; settings that reveal something still start off, and nothing is sent without consent. [ADR-0340 §Decision]
