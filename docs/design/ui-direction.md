# UI direction for OM web (research note, 2026-12-20)

Practical picks for the Construction-phase UI pass, not a survey. It guides; the audited UX documents win where they disagree
([`MOTION_AND_PERFORMANCE.md`](../architecture/ux/MOTION_AND_PERFORMANCE.md), [`THEMES_FONTS_AND_PERSONALIZATION.md`](../architecture/ux/THEMES_FONTS_AND_PERSONALIZATION.md),
[`AGENT_UX_BRIEF.md`](../ux-design/AGENT_UX_BRIEF.md)).

**How reliable this is.** Written from a quick web check on 2026-12-20 plus the design documents. The search tool returned Apple's
Motion and Loading guideline pages (Liquid Glass motion guidance added 2025-09-09) and Material 3 Expressive overviews, but mostly
third-party summaries for Material's spring tokens; no 2026 revision of either was found. Treat the Material numbers below as our
own tuned values inspired by that direction, not quoted specifications. Re-check the live pages before copying any figure.

## What the three sources agree on

- **Apple HIG (Motion, Loading, Liquid Glass):** motion is for feedback and continuity, never the only carrier of meaning; honour
  Reduce Motion; show a progress indicator only when waiting is more than a moment, and say what is happening when it is long.
- **Material 3 Expressive:** components move on springs (a "spatial" spring for position and size, a gentler "effects" spring for
  opacity and colour) instead of fixed easing curves; expressive means warmer and more characterful, but the same accessibility floor.
- **Clean modern apps:** few surfaces, big single actions, one accent, generous radius, quiet status. Confirmation goes where the eye
  already is, appears for a few seconds and gets out of the way.

## Picks for OM

1. **One big action per screen.** A single large primary card or button; alternatives sit under a small text link ("Other ways").
   Explanations live behind an info icon (already the operator's rule for setup).
2. **Springs for arrivals, not for everything.** Toasts, sheets and cards arrive with a short, lightly underdamped spring (about
   one small overshoot, settled in under 450 ms) via CSS `linear()` easing; exits are quick and plain. Press feedback stays instant
   (80 ms). No spring on text, lists or anything the person is reading.
3. **Reduce motion keeps the state, drops the travel.** Under `prefers-reduced-motion` or OM's own motion setting: no overshoot, no
   slide, no loops that move; a toast fades, the loading mark holds still and the waiting line changes without a crossfade drift.
   Progress is still shown (the line itself is the progress).
4. **Toasts: top centre, calm, short.** Top centre sits clear of the thumb and the composer and under the safe area; one at a time,
   a new one replaces the old, about 3.5 s (longer if the text is longer), a polite live region (`role="status"`, never an alert
   for failures the person must act on: those stay inline). Not for anything critical or with a decision in it. Pause on hover
   and focus; dismiss on tap or Escape.
5. **Waiting is a place, not a spinner.** The loading screen is the brand mark moving slowly, with one rotating human line.
   Long set-up waits use the same screen with the real step named, so a person always knows what is happening.
6. **Brand colour as a small accent.** The logo's ultramarine for the mark and the primary action; surfaces stay neutral. Light and
   dark use the mark's own light/dark values.
7. **Theme hooks for motion and wording.** Animation style and waiting lines are theme data (declarative, no code), with "calm" as
   the default and room for "fun" and "hi-tech"; the person's reduce-motion choice always wins (THEMES doc, TH-08).

## What we are not doing

No parallax, no full-screen blur or glass effects (cost on low-end phones, V-022), no bouncy lists, no sound, no confetti.

## Sources checked

- [Apple HIG: Motion](https://developer.apple.com/design/human-interface-guidelines/motion), [Loading](https://developer.apple.com/design/human-interface-guidelines/loading), [Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)
- [Material 3 Expressive on Android Developers](https://developer.android.com/design/ui/wear/guides/get-started/apply) and the [Android Developers Blog](https://android-developers.googleblog.com/2025/05/androidify-building-delightful-ui-with-compose.html)
- Toasts: [web.dev, Building a toast component](https://web.dev/articles/building/a-toast-component), [Primer: accessible notifications](https://primer.style/accessibility/toasts/), [Adrian Roselli: Defining toast messages](https://adrianroselli.com/2020/01/defining-toast-messages.html)
