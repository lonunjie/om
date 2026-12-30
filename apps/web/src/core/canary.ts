// SPDX-License-Identifier: MPL-2.0
// ADR-0340: when OM next releases, every built feature ships on, so production and signed release builds turn them on now; maturity
// gates (phone measurements, a second browser engine, real-device runs) become evidence gathered after release. Dev, harness and
// e2e bundles keep their own flags, so those runs are unchanged.
declare const __OM_CANARY__: boolean | undefined;

/** True in a production or signed release build (vite.config.ts defines it as "not a dev bundle"); false in dev, tests and e2e. */
export const CANARY = typeof __OM_CANARY__ === "boolean" ? __OM_CANARY__ : false;

/** One-to-one calls (ADR-0217): on in production and release builds, or in a dev bundle built with VITE_OM_CALLS=1. */
export const CALLS_ON = CANARY || import.meta.env.VITE_OM_CALLS === "1";

/** Group calls (ADR-0293, ADR-0300, ADR-0305): on in production and release builds, or in a dev bundle built with VITE_OM_GROUP_CALLS=1. */
export const GROUP_CALLS_ON = CANARY || import.meta.env.VITE_OM_GROUP_CALLS === "1";

/** Stickers and reactions (expressive media, ADR-0250, ADR-0341): on in production and release builds, or in a dev bundle built with
 * VITE_OM_EXPRESSIVE_MEDIA=1. Both release Core modules carry the engine, so no separate module is loaded. */
export const EXPRESSIVE_MEDIA_ON = CANARY || import.meta.env.VITE_OM_EXPRESSIVE_MEDIA === "1";

/** History import and export (`om-archive-v1`, ADR-0256, ADR-0342): Settings > Import and export, on in production and release builds, or in
 * a dev bundle built with VITE_OM_PORTABILITY=1. Both release Core modules carry the command. */
export const PORTABILITY_ON = CANARY || import.meta.env.VITE_OM_PORTABILITY === "1";

/** Larger Rooms on profile 4 (ADR-0324, ADR-0330): on in production and release builds; a phone measurement at 512 devices is post-release evidence. */
export const LARGE_ROOMS_ON = CANARY;

/** Same-Wi-Fi delivery (ADR-0336, ADR-0339, ADR-0343): "Find each other on the same Wi-Fi" in a contact's sheet, with "Connect now", and on an open
 * channel messages, files offered straight from a device and typing hints. On in production and release builds, or in a dev bundle built with
 * VITE_OM_LOCAL_DELIVERY=1. Both release Core modules carry the commands; the per-contact choice is off until the person turns it on. */
export const LOCAL_DELIVERY_ON = CANARY || import.meta.env.VITE_OM_LOCAL_DELIVERY === "1";

/** Bots in groups (`services_bots`, ADR-0448): a group's page offers "Add a bot" from the bot's link. On in production and release builds, or
 * in a dev bundle built with VITE_OM_BOTS=1. Both release Core modules carry the commands. */
export const BOTS_ON = CANARY || import.meta.env.VITE_OM_BOTS === "1";

/** Channels (ADR-0365): public posts read by link. On in production and release builds, or in a dev bundle built with VITE_OM_CHANNELS=1.
 * Both release Core modules carry the engine. */
export const CHANNELS_ON = CANARY || import.meta.env.VITE_OM_CHANNELS === "1";
