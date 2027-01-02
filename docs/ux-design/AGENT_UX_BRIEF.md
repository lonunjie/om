# OM UI/UX brief for agents

**Read this before you touch any screen, flow or animation.** It is a short digest of decisions that are already made;
it does not replace them. When this brief and a source below disagree, the source wins and this brief is wrong: fix it.

Precedence (from [`README.md`](README.md)): constitution / accepted ADRs / machine truth, then `docs/architecture/`
(UX: [`UI_UX_SYSTEM.md`](../architecture/ux/UI_UX_SYSTEM.md), [`RECONCILED_INTERACTION_MODEL.md`](../architecture/ux/RECONCILED_INTERACTION_MODEL.md),
[`MOTION_AND_PERFORMANCE.md`](../architecture/ux/MOTION_AND_PERFORMANCE.md)), then `docs/ux-design/`, then prototypes.
Journeys: [`SCREEN_MAP_AND_JOURNEYS.md`](SCREEN_MAP_AND_JOURNEYS.md). First run: [`specs/DISCOVERY_AND_ONBOARDING.md`](specs/DISCOVERY_AND_ONBOARDING.md)
and [`specs/INVITE_AND_EMPTY_STATE.md`](specs/INVITE_AND_EMPTY_STATE.md). Words: [`specs/CONTENT_AND_MICROCOPY_VOICE.md`](specs/CONTENT_AND_MICROCOPY_VOICE.md).

> **Operator rulings (2026-11-04) settle the open questions of that review** (section 6 of [`docs/reports/2026-11-03-ui-conformance-review.md`](../reports/2026-11-03-ui-conformance-review.md)): the audited design wins. The Omnibar and new-conversation action exist; the audited OM Calm palette (violet focus) is canonical; the outgoing bubble is a tint; red means failure or destructive, green success or verified; chat rows carry identity, preview, time, unread and draft; no one-item rail; invite choices are Share invite link, Scan QR code, Show my QR; the delivery service page states its facts and keeps the raw address behind a disclosure. The golden-section card, brand header, red-dot and card styling, slide-in panes and "round everything" are removed. Kept as recorded deviations (functional or security value): name at setup, web-link invites, Settings search, Lock, Backup, Help, per-device idle lock. Where the paragraphs below still describe the removed look, this note wins.
>
> **Provenance warning (2026-11-03).** Parts of this brief, notably 4a and 6a (web 0.0.4 to 0.0.7, 2026-11-02 and 2026-11-03: web-link invites,
> "round everything", golden-section card, back arrow on the heading line, settings search, slide-in panes), were added by agents while building and are
> **not backed by an audited UX document unless a source is cited**. Some record the operator's in-session direction; the brief does not say which. They are working
> notes, not design. Where they disagree with `docs/architecture/ux/` or `docs/ux-design/specs/`, the audited document wins and the code should follow it. A
> conformance review of the shipped UI against those documents is open (see [`docs/reports/2026-11-03-return-to-the-audited-design.md`](../reports/2026-11-03-return-to-the-audited-design.md), section 5). Do not add a
> new decision here without a source: an audited document section, or the operator's words with the date.

> **Operator, 2026-12-27** ([`ADR-UIUX-0023`](design-decisions/ADR-UIUX-0023-profile-at-top-and-quieter-settings.md)) changes four of
> them: the person's round photo, without the name, sits at the top of Chats on a phone; settings rows are in rounded groups
> (after Android); an invite shows **Share invite link** where the device has a share sheet and **Copy link** only where it does
> not; press, sheet and page motion use Android's Material 3 Expressive springs, within the duration bands, still zeroed by
> reduced motion. The same day: identities are behind that photo (never a bar at the bottom), the bottom field says "Search",
> and **every UI change runs the phone browser tests** (`phone-chromium` and `phone-webkit`), rerunning any failure.

> **Operator, 2026-12-28** ([`ADR-UIUX-0024`](design-decisions/ADR-UIUX-0024-second-screens-qr-card-and-motion.md)):
> Settings has no "More" fold; a page's Tier 2 is a second screen behind a row named after it. A press brings what it opened
> into view. "Show my QR" is its own screen with a branded card; saving or sharing the picture makes the first scan ask.
> Back and forward slide. Keep words to what the person needs to decide.

> **Operator, 2026-12-28 (waits and first screen).** The site title is "OM: the chat app that’s truly yours". The first
> screen's one line rotates through lines that introduce OM to a stranger, "Say hi to the people you love" first; the
> waiting screen has more lines, some of them playful tips, and two bubbles saying hi under the mark. All stay still
> without motion, make no security claim and never delay the app.

## 1. The test every screen must pass

> Bulletproof underneath; boringly easy on top. Could a person who cannot configure Wi-Fi use this correctly and securely?

If not, the complexity belongs in automatic policy or behind an "advanced" disclosure. Protect people, not metrics: no growth
pressure, no nagging for contacts, no address-book upload, an empty network is not an error.

## 2. One language, every device

The web app (PWA), iOS, Android and desktop share one `om-ui`. Same objects, same words, same trust meaning, same motion roles;
only OS-owned surfaces (permission prompts, biometric sheets, share sheet, camera) differ. A phone browser and a desktop
window show the **same single column / same information hierarchy**: more room reveals more context, never a different layout
logic. Product screens live in `packages/om-ui`; the web app (`apps/web`) only composes them and supplies copy and platform
adapters. Never fork a flow per platform.

Layout states are Compact, Split, Expanded, Multi-pane, chosen by window size, not by device name.

**Phone first** (operator, 2026-12-22; [`ADR-UIUX-0021`](design-decisions/ADR-UIUX-0021-message-actions-on-touch-and-phone-first.md)):
design and check every screen at phone size first; a wide window is the same screen with more beside it. Ask of any control:
how does a thumb reach it, and what shows when nothing can hover?

## 3. Pages and shell

- **Chats is the root.** Calls, People and Files are tabs after it by default and can be hidden or reordered (ADR-0432);
  no one-item tab bar. Spaces and others are opt-in. All are presentation
  shortcuts; the Omnibar, deep links and the Action Registry reach everything.
- **Settings** is reached from the profile control, not a tab.
- **Omnibar** is find-or-do. On compact screens it shares the composer's lower zone; the composer and Omnibar never both show a text field.
- **Changing place = navigation; acting within a place = sheet or popover.** Back restores the previous place, focus and draft.
- **Every place has a web address** (`apps/web/src/route/place.ts`, History API; the host and the service worker already answer any path with the shell):
  `/` chats, `/chats#<id>` one chat, `/calls`, `/people`, `/files` (tabs once the person adds them in Appearance; always reachable from the Omnibar), `/settings`, `/settings/profile`, `/settings/notifications`, `/settings/privacy`, `/settings/storage`, `/settings/devices`, `/settings/appearance`, `/settings/beacon`, `/settings/help`, `/settings/advanced`, `/safety-code`. The older Settings addresses (`/settings/lock`, `/settings/recovery`, `/settings/delivery` and the rest) still open: each lands on its new page and section (ADR-UIUX-0019). Changing place pushes an entry, so the phone's Back button,
  the browser's Back/Forward and a reload all work; an unknown address becomes `/` (never an error page) and the bar always shows the canonical address. A chat's id is in the fragment, never the path,
  so no host log learns which chat is open. Tab titles name the place, never a chat. A new screen gets a place in `place.ts` and a row in `place.test.ts`; do not keep navigation in component state.
  On a phone a page that replaces the list has a Back control; beside the list (900 px and up) it does not.
- **First-run page** (`OnboardingFrame`): brand + "Step n of m" on top, one card below. On a phone the card is plain and top-aligned;
  from 40 rem wide it is a raised, centred card. Safe-area insets respected. Nothing scrolls sideways, down to 320 px.
- **Empty Chats is the invite screen** ("Invite someone to chat": share link, show QR, scan QR, paste a link). It recedes once conversations exist. No tutorial carousel, ever.

## 4. First run: the budget

Landing "Get started" → **Set up my own delivery service** (only while the install has none, ADR-0186) → **Let's chat** on the name screen (one tap; the device's own prompt follows; ADR-UIUX-0028) → **Invite someone to chat** (ready; skip allowed).
Three taps, no account form, no safety-code step (ADR-0111: recovery is on by default; the safety code is offered later from the shell).
Power options (own password) sit behind "More options". **iPhone and iPad browsers** get only one page, invited or not: "Put OM on your Home Screen", with three drawn steps and no way past; an invitation is carried over with "Copy my invite" there and "I have an invite" in the app ([`ADR-UIUX-0029`](design-decisions/ADR-UIUX-0029-iphone-needs-the-home-screen.md)). The setup page is not counted in "Step n of m" and has no skip: a signed build carries no delivery service, so nobody starts without one of their own (an invited person too).
Page one (`RelaySetup` in `packages/om-ui/src/onboarding`, copy `onboardingCopy.relay`; ADR-0186; operator, 2026-12-19: "the onboarding should be clean", each way "a big button they can choose", explanations only "in info icon the expands when pressed"): heading **"Set up your delivery service"**, no explanation text, then **one big card** (`SetupChoice primary`: the whole card is the button, at most one short line under its label, an info button beside it opens the details in place) and a small **Other ways** link under it that unfolds the rest (operator, 2026-12-20; the old Easy and Advanced groups are gone). Tapping the sign-in card replaces the whole page with the loading screen (the live OM mark, the real step in light wording, rotating playful lines from the theme, `Loader`), so no other card stays behind; a failure brings the page back with a Back button:
- **The big card**: **Sign in with Cloudflare** (ADR-0349, only when the build carries the sign-in settings; back on in the web build through the pass-through, ADR-0353; line "Free. The quickest way."; the account-wide permission, ADR-0130 rule 2, is behind its info button, operator 2026-12-20) ; under **Other ways**: **Set up with Cloudflare and GitHub** (the deploy-button way, "Free. Needs a free GitHub account too."; GitLab is not claimed, its info says it may work but is untried). A failure says what happened and what to do; when this browser cannot reach Cloudflare at all, no retry is offered. A refusal from Cloudflare's page that never asked the person (for example `invalid_scope`) says it is OM's fault, not theirs. What Cloudflare's page said (its error code and description, made safe) sits under a folded **Details**, so it can be copied into a bug report. Before it opens Cloudflare's page, the sign-in puts a newer OM release in place if one is out and starts again by itself once the page has reloaded: an older copy can ask for a permission OM's sign-in no longer lists, which Cloudflare refuses at once (phones, 2026-12-21).
Also under **Other ways**: **Install on your own server**, "Coming later", shown as a card that cannot be pressed. A build without the sign-in shows the GitHub way as the one big card.
The operator wrote "Setup your home relay"; the title keeps "delivery service", the plain term this brief and the copy test require (section 7).
Choosing the GitHub card first shows **Before you start** (2026-11-14, deviation D35): the two accounts the person needs, each its own short step with an **I have it** button (Cloudflare account; GitHub or GitLab account), and behind a small **Learn more** the advice that a person who does not want to share all their repositories with Cloudflare should make a new free GitHub account just for this and let Cloudflare see all of its repositories, and one honest line that those sign-up pages belong to other companies and were not all walked through by us. Continue stays off until both are confirmed; Back keeps the confirmations. Copy `onboardingCopy.relay.cloudflare.accounts`. GitLab is not claimed to work (never tried by us).
Then it shows a **setup value** (the public hash of an admission secret made on this device, `@om/provider-http` `pendingAdmissionHash`;
shown again unchanged after a reload; a person who already saw this step on the device and has not connected yet reopens straight on it with "Welcome back", 2026-12-19) with a copy button, one sentence steering the person to a passkey or security key on that account (R-164, [`HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY.md`](../architecture/providers/HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY.md) 5), and a link that opens the one-click setup in a new tab (`VITE_OM_RELAY_DEPLOY_URL`, https only, set in `apps/web/.env.production` to the `lonunjie/om-relay` template; unset, the page says that way is not ready yet). The person comes back and types the address; it is probed (`/.well-known/om-provider-capabilities`),
and only an address that answers as a delivery service **and advertises `om.admission.v1`** is stored (one that does not was deployed without the setup value and is open to anyone: refused with a plain explanation), together with the matching secret (`adoptAdmission`, bound to that address only), after which first run continues. R2 is never part of this page. Rules:

- Say what the device is about to do *before* its prompt appears, and never leave a dead button: the waiting state names the
  prompt, and after 6 s offers "Skip the prompt" (same call falls back to the key stored in this browser; the weaker protection is shown afterwards, never hidden).
- Every ceremony starts from a click (user gesture); nothing retries by itself.
- A step moves focus to its heading, announces busy states in a live region, and never loses typed input on error.
- Weaker-than-expected protection (synced passkey, device key) is always visible as a note; the long explanation is a disclosure.
- Delivery-service facts (who can see what) are disclosed at the decision point, in plain words, behind one disclosure; no provider names (a copy test enforces it; the one named exception is the setup choice below).
- **Say "Beacon", never "Home" or "relay" to a person, and only in Settings, setup and explainers** (operator, 2026-12-21 and 2026-12-24; it replaces "delivery service" of 2026-11-02). It is the small online service that carries your messages: it holds each one, still locked, until the
  other person's device picks it up; it cannot read it, and chats and keys stay on the devices. An invited person's screens never name it. Code, ADRs and docs keep "Home" as the technical name.

> **Setup words (operator, 2026-12-24; [ADR-0376](../../decisions/ADR-0376-setup-names-cloudflare-and-explains-the-beacon.md)).** For someone setting up their own, page one's heading is **"Let's set up your Beacon"**, with **"What is a Beacon?"** under it (a sheet: a drawing, a few plain lines, a link to [`HOW_OM_WORKS.md`](../HOW_OM_WORKS.md)), and the one card says **"Continue to Cloudflare"**, Google or Apple named on the line under it. **A second device ([ADR-0377](../../decisions/ADR-0377-one-beacon-per-person-and-nothing-left-behind.md)):** under that card is **"I already use OM"**. It takes the other device's code or link first, then secures the device, then shows the six digits; no sign-in, no Beacon of its own. "Add this device", after a sign-in that found a Beacon, opens the same page. The approving device says that the new one will use the person's Beacon. Every failure names what to do on which device (an older Beacon: update it on the other device). Someone who came by an invitation or a group link keeps "Let's get you set up" and "Continue with Google or Apple" until they choose to set up their own, as does the guest's bar. Where the paragraphs above differ, this note wins.

## 4a. Invitations are web links (2026-11-02)

What a person sends, shows as a QR code or copies is `https://<this app's own address>/#invite/<token>`, never Core's `om:invite/<token>` (a phone camera
or a chat app cannot open that). The token is in the fragment, so no server sees it. The app reads it once on load, removes it from the address bar and holds it
for that tab only (`apps/web/src/invite/pendingInvite.ts`), then asks **"Accept this invite?"** (`AcceptInvite`): in first-run's last step for a new person, as a card
above the chat list for someone already set up. Nothing is sent before Accept. Pasting or scanning accepts either form, or a whole message around a link
(`parseInviteLink`); Core is always given its own canonical form. After Accept, Core adds the chat at once and the shell opens it: it says it is waiting for the
other person, who sees a "Message request" that says what the name means. Setup asks for **your name** (required, the other person sees it); without it every chat
partner would read "Me". Share = share sheet, else copy; "Copy link" is always there. A slow Home never says "nothing was sent": the card keeps watching the same
operation and finishes by itself.

## 5. Adding a device (multi-device)

Sources: [`MULTI_DEVICE_SYNC.md`](../architecture/crypto/MULTI_DEVICE_SYNC.md), [`ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md`](../architecture/client/ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md),
[`ONE_TO_ONE_SESSION_MANAGEMENT.md`](../architecture/crypto/ONE_TO_ONE_SESSION_MANAGEMENT.md). **There is no master phone**: every device is a first-class endpoint.

- **New device, first screen:** two equal choices, "Start new" and "I already use OM" (the second is shown only when this install has a delivery service to carry the ceremony; never show a flow that ends in `Rejected(unsupported)`). Without a delivery service yet, the setup page offers "I already use OM" itself and takes the service from the link (ADR-0377).
- **iPhone and iPad Home Screen app** (ADR-0389): the setup page also asks "Already set up in Safari?", which opens the same link page; the existing device's page has "Copy link".
- **Direction (deviation D24, [`relay-status`](../reports/2026-10-28-relay-status.md)):** the docs above assumed the new device shows the code; as built it is the other way round. The **existing** device (Settings > Devices > Add a device, `AddDevice`) shows the QR, the `om:link/...` text and a 5-minute expiry; the **new** device (first run "I already use OM", `JoinWithLink`) scans or types it. Both then show the same six-digit code.
- **Device-link QR is not an invitation QR:** dashed accent frame, a text badge ("Adds a device to your account") and a "not an invitation" warning, so the two are told apart by more than colour. The QR plate itself stays light.
- **New device:** protects itself first (no name asked, no profile created), then the link step, then waits. It never approves itself; only the existing device's decision (reported by Core) moves it on. A refused or expired request offers "Start over" (the host makes a fresh empty profile).
- **Existing device:** compare the code, then an explicit **Approve / Reject** (`LinkReview`, Core confirmation nonce). Linking is never silent: every device gets a non-suppressible notice strip (`DeviceNotices`; "It was me" stops it on that device only, [`ADR-UIUX-0030`](design-decisions/ADR-UIUX-0030-desktop-feedback-one-search-one-composer-pill.md), which also sets one search on wide windows and one composer pill), and Settings > Devices lists each device with enrolment time and revoke.
- Adding a messaging device is light; promoting a control device is constitutional and needs its own friction.
- Suspend, pending, contested/Safety Freeze and permanent removal are four different words and four different screens. Never promise to erase data a removed device already holds.
- Account-private sync (drafts, mute, archive, theme) is a convenience: say plainly when another device cannot share it.
- Status (2026-11-04): wired end to end in the UI and Core; the full ceremony does **not** yet run against the reference Home, which rejects ceremony messages at deposit (see [`docs/reports/2026-11-02-multi-device-plan.md`](../reports/2026-11-02-multi-device-plan.md), phase 6).

## 6. Motion

Movement explains; it never decorates and never delays an action. Use the tokens, never raw milliseconds
(`packages/om-design/src/css/tokens.css`):

| Token | Now | Use |
|---|---:|---|
| `--om-motion-instant` | 80 ms | press, selection |
| `--om-motion-quick` | 150 ms | menu, small sheet |
| `--om-motion-standard` | 220 ms | step / pane / page arrival |
| `--om-motion-slow` | 350 ms | rare large spatial change |

Easing: `--om-ease-enter` for arrivals, `--om-ease-exit` for departures, `--om-ease-move` for moves, `--om-ease-spring` for a press let go and `--om-ease-spatial` for a sheet or page arriving. Reduced motion collapses the
durations to ~0 and keeps state feedback (focus, status text, progress). Every animation answers "what does this explain?": a new
step rising in = "this is the next one"; a turning ring = "still working". Gestures track the finger and are interruptible.
Expressive delight (OhMessenger) is separate, optional and owned by the recipient. Decoration degrades before typing, focus or action response.

## 6a. Chat and shell look (2026-11-02)

Product screens share the same few rules, all from tokens (`om-ui` conversations.css, shell.css; app layout in `apps/web/src/core/shell.css`; the production bundle loads no `dev.css`, so nothing the app shows may be styled there):
- **Chat:** a sticky header (Back on a phone, initial avatar, name); bubbles with the tail on the last of a run, your messages in the accent colour, theirs raised; the time shows once per run (an unsettled or refused message always says so); a new
  message rises in (`om-rise`), the view follows it if it is yours or you were reading the end; the composer is one pill that grows with the text, Enter sends with a keyboard (a touch screen keeps Enter as a new line), the round send button is an icon with a name.
- **Message actions** (ADR-UIUX-0021, [`ADR-UIUX-0025`](design-decisions/ADR-UIUX-0025-message-gestures-and-the-lifted-menu.md)): where nothing can hover, messages carry no buttons. A tap or a press-and-hold lifts the message over the dimmed chat (reactions above: the common ones, then the person's own, then any emoji; actions below), and a hold selects the word held so part of it can be copied. A swipe along the line replies, the other way shows its details; the buttons stay for screen readers and keyboards. A screen that can hover keeps the buttons. Gestures follow the pointer, not the screen ([`ADR-UIUX-0026`](design-decisions/ADR-UIUX-0026-gestures-follow-the-pointer.md)): a finger gets them on any screen, a right click opens the same menu, and the keyboard moves between messages (Enter for the menu, a letter for an action). A new message action goes in both places (`conversations/ConversationView.tsx` and `groups/GroupChat.tsx`, menu and buttons).
- **Lists and menus:** edge-to-edge rows with hairlines, a leading bar plus background for the selected row (never colour alone), press feedback (`scale(.97)`, instant) and hover only where hover exists.
- **Cards** (`om-card`) hold one request or reminder each; banners are calm (`om-notice-bar`) and sit in the flow, a test build's banner (`om-dev-banner`) is loud on purpose.
- **Alerts from OM** (ADR-0359) go in the one area at the top of the chat list, never in a new bar or card: add a row to `apps/web/src/core/systemAlerts.ts` (its order is the priority), one line with no full stop, at most one button, details behind the info button, and no "Not now" only when something the person relies on is not working. Security notices and what other people send do not go there. An alert is something the person can act on, or that explains why a thing they expect is not happening; news never is (ADR-0360).
- **Message requests** (ADR-0360): invite-link ones on top of the chat list, public-address ones behind one row on `/requests`. Act at once when it can truly be taken back (block: one press, then "Blocked <name>" with Undo, ADR-0362/0363); wait briefly when it tells someone something (accept shows "Added" and sends after 10 seconds). Undo is a smaller, muted gray button (text-colour tints); its disabled look sweeps in from the start of the line as the time runs out, then it fades (seconds under reduced motion). Motion is functional: it says what is happening without words, and leaving OM sends at once (ADR-0361).
- **Invites** add their first user without asking for a day, by a switch on the invite; the chat says so and offers Block (ADR-0361).
- **Small screens and large text (2026-12-27):** a chat or group name keeps two lines and then cuts; anything after it wraps to a second row; the initial gives way first. The message box takes its own line when the composer is very narrow. In a call, anything that is not Mute, Camera or End call folds away, so those three stay on screen.
- **Disclosures** (`details/summary`, or a quiet button with `aria-expanded`): accent label on the left, chevron on the right that turns when open, so nothing that opens looks like loose text. A quiet button is accent-coloured, never grey text.
- **Notes about weaker protection** are a calm info panel (`om-onb__notice`), not a heavy outlined box. A result note ("Link copied") sits directly under the buttons that caused it, never below a QR code.
- **Message times:** today shows only the clock ("10:55 PM"); older adds the day, older than this year adds the year (`sentAt` in `copy/en.ts`).
- **Reload / return:** a key kept in this browser opens by itself (`UnlockVault autoUnlock`); the person only sees the branded "Unlock" step when a password or a passkey prompt is needed. The unlock step uses `OnboardingFrame` like every first-run page.
- **Unbuilt flows are not offered:** "I already use OM" appears only on a first run that can reach a delivery service, or that can take one from the other device's link (ADR-0377); "Add a device" only on an active control device whose control state is normal (otherwise a plain sentence says which device to use).
- **Radius is a theme value (2026-11-04):** controls take their corners from the radius tokens, not a pill. There is no press circle; press feedback is the instant state change.
- **Wayfinding:** a page opened from a menu has a round arrow, no words, on the heading's line (`SubPage` in `Shell.tsx`, like X's settings; phones only). A wide screen has no rail while Chats is the only destination: the top bar holds the Omnibar trigger and the identity control, and the identity control toggles Settings. **Chats is a place, not "back"**: it goes to `/` and never walks history through the Settings pages that were open. An empty pane is a quiet picture (cog, chat bubble), never a sentence ("Choose something to change" was filler and is gone).
- **Who you are, not "Settings":** the profile control is the person's photo or initial at the top of Chats on a phone (with the name on wider screens); Settings opens from it. The unsaved safety code is a plain row in Settings, with no dot on the control and no card (the control's accessible name still says it needs attention).
- **Deleting a profile** ([ADR-0377](../../decisions/ADR-0377-one-beacon-per-person-and-nothing-left-behind.md) decision 3): the Delete section says first what happens to channels, other devices, guests and the Beacon. After the confirm, one page clears up and asks before it wipes the keys while something would stay; the last page offers "Remove my Beacon too" behind a second confirm and a sign-in. It says "removed" only after looking, "could not find out" when it could not, and otherwise names what is left and how to remove it by hand. A chat whose contact closed their profile says so above the messages.
- **Invited, but already using OM** (ADR-0377 decision 4): the join page asks "Already use OM on another device?" above the name; while still a guest the person finds "Use my existing OM instead" under Devices and in the finish-setup bar. It says that chats begun in the new OM do not move, closes the new account, then opens the page that takes the other device's link.
- **Settings structure (operator, 2026-12-21; supersedes the flat list):** profile card on top, then seven rows (Notifications, Privacy and safety, Chats and storage, Devices, Appearance, Your Beacon, Help and about), a folded Advanced at the bottom, Delete on the Profile page. Every setting, today's and future ones, gets a registered page and tier; feature work never adds a main-list row. Spec: [`2026-12-21-settings-progressive-disclosure.md`](../handoff/2026-12-21-settings-progressive-disclosure.md); decision [`ADR-UIUX-0019`](design-decisions/ADR-UIUX-0019-settings-progressive-disclosure-and-registry.md). Built (jobs 1 and 2): the registry (`apps/web/src/core/settingsRegistry.ts`, tested), the profile card, the seven rows, Advanced with diagnostics and "Edit all settings", each page's Tier 1 on top and Tier 2 in a folded "More", Ctrl/Cmd+K over settings. The Lock, Delivery and other pages described below are now sections of those pages.
- **Feel (ADR-0159):** Settings > Appearance > More offers Focus, Balanced (default) and Playful, kept on this device. Focus drops the waiting lines, stills the waiting screen, fades notices in and keeps animated stickers still until Play. Playful pops a message you just sent and a new reaction, and gives Send a soft glow. It never changes Protection, and Less motion wins over it.
- **Settings polish (operator, 2026-12-21; ADR-UIUX-0019 amendment):** every Settings row has its own icon, never repeated; the main list is three tinted groups (blue your messages, teal this device, violet OM and its service; the tints are the theme accent turned round the hue circle, Advanced neutral, "Report a security problem" orange-red with a shield-and-X). A section is a line or two, the rest behind an info button that opens in place (`InfoMore`). "Notifications", never "Alerts". Notifications stay off until the person taps (the browser needs it, and the push service learns wake times); OM asks early with one big "Turn on notifications" card once there is a chat, at most once a week and three times. "Which chats notify you" (Chats, Group chats) sits under More; calls and mentions are not offered because a wake carries nothing. "Report a problem" opens GitHub's form filled in with version, build and device; "Add a diagnostic log" shows a cleaned local log in full before Copy, and nothing is sent (`diagLog.ts`). People-facing words say "group chat", not "Room". Help and about also holds **What OM is made of** (a Tier 1 row that opens in place: the app, your Beacon, your keys, the beta line) and, under More, **Support OM** (invite someone, an editable public post that links to OM's site and never to a personal invite, other ways to help, and a donation row hidden until the build carries a link); nothing there posts or sends without the person's press (ADR-UIUX-0019, Help and about additions).
- **"Group", never "Room", on screen (operator, 2026-12-21; [`CONTENT_AND_MICROCOPY_VOICE.md`](specs/CONTENT_AND_MICROCOPY_VOICE.md) "Group for ordinary multiperson conversation"):** UI says group, code says Room. Everything a person sees or hears (labels, buttons, headings, aria labels, notifications, empty states, help, settings rows) says "group" or "group chat" ("New group", "Group settings", "Group call"); the Communities copy keeps its capitalised object names, so there it is "Group" beside "Community" and "Publication". Code identifiers, protocol, specs and ADRs keep "Room". Search words keep "room" (and "gc") so old habits still find groups. "Beacon" stays: it is OM's own word.
- **Settings search:** type anywhere on the Settings list to search (a letter focuses the field), Enter opens the first match; rows carry hidden keywords (`settingsKeywords`). Rows lead with an icon in a circle; the current row's bar is on the right, the side the page opens from.
- **Settings > Lock** (`/settings/lock`, `LockScreen`, services in `lockServices.ts`): says how this device opens OM, and changes it. A key kept in this browser is "Not locked on this device" in red with "Anyone who can use this browser can read your chats." Actions: add / change / remove a password (`DeviceVault.changePassphrase`: same profile key, same device key or passkey, only the wrapper is rebuilt; a wrong current password changes nothing), use the device's fingerprint/face/code (`rotateWrapping` "auto"; a browser with no passkeys says nothing changed), and **Stop locking** (red panel: says anyone who can use or copy this browser can read the chats, asks for the password if one is set, button "Stop locking" / "Keep locking"). "Lock when I am away" (only when OM closes, 1, 5, 15 minutes, 1 hour) is a per-device preference in this browser (`lockPrefs.ts`, `useIdleLock`: compares clock times, so a sleeping tab still locks on return); "Lock now" closes the open identities that have something to unlock with (a key kept in this browser has nothing to ask for, so it is never locked: it would only flicker). Without a lock the time choices are replaced by one sentence saying to add a lock first.
- **Unlock = "Welcome back!"**: a password vault shows its field focused at once; a passkey vault shows one button ("Open my chats", a passkey prompt needs a click); a device-key vault opens by itself.
- **Adding an identity** opens the first-run page with a round Back arrow (returns to Settings) and no second password choice: how the device locks is one choice for the whole device, in Settings > Lock.
- **First-run card position:** a plain centred card with no brand header or step dots (the golden-section placement was removed 2026-11-04).
- **Confirmations are toasts (operator, 2026-12-20; `ToastProvider`, `useToast` in `om-ui`):** "Link copied" and the setup value's "Copied" appear as a small card at the top centre that springs in, stays about 3.5 s, pauses on hover or focus, and closes on a tap or Escape; one at a time, a polite live region, a plain fade under Reduced Motion. Not for failures or anything with a choice or a warning in it (those stay inline, for example the recovery key's clipboard note). Without a provider (tests) the old inline note shows. Before that: "Link copied" was a green tick in a circle that faded after ~2.6 s (the words stay for screen readers); "Sharing was cancelled" is not said at all (cancelling is not an error). Icons only where they help scanning: share, link, QR, scan, settings rows, safety code.
- **Button width:** the one dominant action of a first-run card is full width (a thumb target, nothing competes); everywhere else buttons are as wide as their label.
- Phone: Back follows the finger (edge swipe, `useEdgeSwipeBack`: commit past 35% or on a flick, instant under Reduced Motion), and a Back control and the browser's Back always do the same. Acting within a place opens a `Sheet`; changing place navigates. The **Omnibar** (tap, or Cmd/Ctrl+K) finds a chat or setting and does an action, locally and deterministically (no message search or learning yet); **New conversation** opens the invite choices. No dead controls.
- **Chat rows (L1):** name and time, then the latest message ("You:" when you wrote it), an unsettled-delivery marker and an unread count; an unsent draft ("Draft:") replaces the preview. Previews come from `GetConversationView` in a TS hook (Core's list has none). Core has no read state, so unread counts messages after a local, encrypted last-seen marker (`ui/seen/`), baselined the first time a chat is seen.
- **Delivery service page:** the facts (service level, what it can see, moving it, where OM runs from) come from `GetHomeSummary` and show on the page; the raw address is behind "Show address".
- **More than one delivery service (2026-11-04, operator ruling; MULTI_RELAY_AND_DELIVERY_RESILIENCE 1, D22):** under **Advanced** on that page (`MoreServices`, copy `homeCopy.advanced`): the person's services with a role (Main, Backup, Moving away) and how each is doing, **Add a backup delivery service** (the first-run setup again: a second setup value, the typed address, the probe; a service that does not ask for the setup value is refused; it takes effect on **Connect now**), and **Move to a different delivery service** (`retire_home` for every unlocked identity, then the service is recorded as leaving so it is collected from but never offered again). Core refuses to move a chat that has no other route; the page says how many chats stay and offers to try again. Leaving the main service says that invitations nobody has accepted yet stop working (they live at the active service). Config: `homes-v1` in the existing IndexedDB config, with the old `provider-url` kept pointing at the main service (`apps/web/src/core/providerConfig.ts`). While more than one service exists the single-service "use a different" and "stop using" controls are hidden. Vendor named only in the reused `relay.cloudflare` group.
- **A group invitation before the groups are on this device (D70, D71; operator direction 2026-11-15):** a calm card above Chats, "You have a group invitation" (inviter named as their chat, Room name, when it arrived), says nothing was joined and nobody was told, and its one button gets the groups ready; the ordinary invitation card then asks Join or No thanks. It never accepts. If the held store was ever full, a plain notice says "Some group invitations couldn't be kept. Ask them to invite you again." until read. Copy `groupsCopy.held`; component `HeldGroupInvites` in `packages/om-ui/src/groups`.
- Borrowed from `~/dig/formflow` (its README "Motion" section): movement guides and never decorates, press is instant, hover lifts only on hover devices, "whisper" status tones.

## 7. Words

Plain, warm, short, and fun where nothing is at stake (operator, 2026-12-30, [`ADR-UIUX-0028`](design-decisions/ADR-UIUX-0028-phone-test-fixes-fun-voice-and-the-burst.md): warnings and risk stay exact); "protect my chats", "safety code", "password", "delivery service" glossed once. No crypto or infrastructure vocabulary for normal users, no vendor names, **except** the first-run delivery-service setup, which names Cloudflare (ADR-0186 decision 2: "they better know it's Cloudflare"). That exception is the copy group `onboardingCopy.relay.cloudflare` only; `apps/web/src/copy/en.test.ts` allows provider names in that path and nowhere else.
All strings come from copy objects (`apps/web/src/copy/en.ts`, typed by `packages/om-ui/src/*/copy.ts`), none inline in components.
State is never conveyed by colour, motion, sound or haptics alone.
Sending a file straight to the other person (direct transfer, G-O1 and U1 accepted by the operator 2026-11-14, [`2026-11-13-direct-transfer.md`](../reports/2026-11-13-direct-transfer.md)) follows [`CONTENT_AND_MICROCOPY_VOICE.md`](specs/CONTENT_AND_MICROCOPY_VOICE.md) (object/state, what it means, safe next action; "delivery service"; no jargon): never offer or promise a direct send the device cannot do (say "not available on this device yet"), never say "waiting" for something that cannot happen, and say that nothing is kept for later. The exact strings are the copy group in `apps/web/src/copy/en.ts`.

## 7a. Blanket and per item

**Operator, 2026-12-30 ([`ADR-UIUX-0027`](design-decisions/ADR-UIUX-0027-blanket-and-per-item-choices.md)).** A choice about each of many things (channels, chats, groups) gets one setting for all **and** the same choice on each thing: "Use my setting (on/off)", On, Off. The blanket one never overwrites a thing's own. Where turning it on reveals something, both start off and either says so first.

## 8. Accessibility (release-blocking)

44 px touch targets for primary controls; visible focus ring (tokens `--om-color-focus-*`); reflow to 320 px; large text; Reduced Motion;
keyboard path for every gesture; headings are real headings; live regions for async status; axe clean in component tests.

## 9. Definition of done for a UI change

1. Uses `om-ui` primitives and design tokens only (no hard-coded colours, sizes or milliseconds); light and dark both checked.
2. Copy in the copy objects; no jargon; no vendor names.
3. Looked at, not just tested: screenshots at **390×844** first, then **1280×800** (real Chromium, `playwright@1.63.0` from the repo cache; never install another browser set), plus the failure and slow states. The browser suite also runs at a Pixel and an iPhone size (`phone-chromium`, `phone-webkit`: emulation, never called a test on a phone).
4. Component test with axe; the flow's unhappy paths (denied permission, slow network, error, retry) have tests.
5. `pnpm typecheck && pnpm lint && pnpm test`, and `make check` for docs. Anything touching the vault or onboarding also runs `make web-e2e`.
6. This brief updated if you made or changed a decision.

## 10. Code map

`packages/om-ui/src/onboarding` (first run), `devices` (link, suspend, remove), `recovery`, `home`, `conversations`, `shell`;
`apps/web/src/core/{RealApp,Shell}.tsx` (composition), `apps/web/src/route` (places and addresses), `apps/web/src/landing`, `apps/web/src/copy/en.ts`;
`packages/om-web-platform/src/vault` (passkey and device key), `packages/om-design` (tokens, themes).
