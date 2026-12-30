# ADR-0462 — Languages: English stays in the copy, translations are JSON files

- **Status:** Accepted
- **Date:** 2026-12-31
- **Implements:** [`LOCALIZATION_AND_RTL_READINESS.md`](../docs/ux-design/specs/LOCALIZATION_AND_RTL_READINESS.md), [`RECONCILED_INTERACTION_MODEL.md`](../docs/architecture/ux/RECONCILED_INTERACTION_MODEL.md) §13

## Context

The design requires every string to be externalizable and locale-aware formatting. The web app kept its words in typed
TypeScript copy files. The first translations are Spanish and Simplified Chinese, to be kept on Hosted Weblate.

## Decision

1. English stays in the copy files as `t("key", "English", values)`. [`apps/web/src/i18n/locales/en.json`](../apps/web/src/i18n/locales/en.json) is generated from
   them (`node apps/web/build/i18n.ts --write`) and is Weblate's template. [`es.json`](../apps/web/src/i18n/locales/es.json) and [`zh-Hans.json`](../apps/web/src/i18n/locales/zh-Hans.json) hold the same keys.
   An empty entry shows the English. Plural forms are separate keys (one and other), which covers the three languages; a
   language with more forms needs a plural-aware entry first.
2. A test fails when a language file lacks a key, has an unknown one or loses a `{placeholder}`, or [`en.json`](../apps/web/src/i18n/locales/en.json) is stale.
3. The app follows the device's language. Settings > Appearance offers a choice (tier 2), kept in the browser only and
   never synced or sent. Traditional Chinese devices are not given Simplified text. Changing it starts OM again.
4. A translation file ships inside the signed release and is loaded only when its language is in use.
5. A security warning or consequence text is translated only when its exact meaning is kept; otherwise it stays English.

## Not covered

The service worker's notification text, the Android shell's own notices, the landing page prerender, the strings inside
the plugin, bridge and community screens that are built from parts, the release notes, and right-to-left layout.
