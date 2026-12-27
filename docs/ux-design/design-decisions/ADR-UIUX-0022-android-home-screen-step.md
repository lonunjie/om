# ADR-UIUX-0022 — Android gets the Home Screen step too

**Status:** Accepted (operator, 2026-12-27: asked whether Android has add-to-Home-Screen instructions). UI/UX track; presentation
only. It changes no Core authority, protocol, consent rule or default.

## Context

On iPhone the first run asks the person to add OM to the Home Screen ([`ADR-UIUX-0020`](ADR-UIUX-0020-iphone-home-screen-first.md)).
An Android person only met the install button under Settings.

## Decision

1. In an Android browser tab, the first run shows the same kind of step: add OM to the Home Screen, with three short steps.
2. Where the browser offers to install, one button does it. The written steps stay for browsers that do not.
3. "Not now" always continues, and the step is shown once.

## Where did authority go?

Nowhere. The browser still asks the person before it installs anything.
