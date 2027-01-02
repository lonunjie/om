// How OM looks on this device: light or dark, text size, spacing, motion, feel and chat wallpaper. A per-device preference, not a secret, so it
// lives in this browser's localStorage and applies before unlock, with no flash. Anything stored that isn't one of the known
// choices is dropped, never trusted.
import type { Appearance, Density, Feel, TextSize, Wallpaper } from "@om/ui";

/** Motion: follow this device's own setting, or always less. OM never turns motion up past what the device asks for. */
export type MotionChoice = "system" | "reduced";

/** An optional destination shown as a tab after Chats (RECONCILED_INTERACTION_MODEL §2). */
export type ExtraTab = "calls" | "people" | "files";

export interface DisplayPrefs {
  readonly appearance: Appearance;
  readonly textSize: TextSize;
  readonly density: Density;
  readonly motion: MotionChoice;
  /** Focus, Balanced or Playful: how lively OM is here (ADR-0159). */
  readonly feel: Feel;
  readonly wallpaper: Wallpaper;
  /** The tabs shown after Chats, in the person's order (all of them until changed, ADR-0432). Chats is always first and is not listed. */
  readonly tabs: readonly ExtraTab[];
}

export const APPEARANCES: readonly Appearance[] = ["auto", "light", "dark"];
export const TEXT_SIZES: readonly TextSize[] = ["default", "large", "larger", "largest"];
export const DENSITIES: readonly Density[] = ["comfortable", "compact"];
export const MOTIONS: readonly MotionChoice[] = ["system", "reduced"];
export const FEELS: readonly Feel[] = ["focus", "balanced", "playful"];
export const WALLPAPERS: readonly Wallpaper[] = ["none", "blue", "grey", "dots", "stripes", "rings", "waves", "grid"];
export const EXTRA_TABS: readonly ExtraTab[] = ["calls", "people", "files"];
export const DEFAULT_DISPLAY: DisplayPrefs = { appearance: "auto", textSize: "default", density: "comfortable", motion: "system", feel: "balanced", wallpaper: "none", tabs: EXTRA_TABS };

const KEY = "om.display";

const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };
const tabList = (value: unknown): readonly ExtraTab[] =>
  Array.isArray(value) ? [...new Set(value.filter((v): v is ExtraTab => (EXTRA_TABS as readonly unknown[]).includes(v)))] : DEFAULT_DISPLAY.tabs;
const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;

/** Reads a stored value; anything malformed falls back field by field to the defaults. */
export function parseDisplay(raw: string | null | undefined): DisplayPrefs {
  if (raw == null || raw.length > 512) return DEFAULT_DISPLAY;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return DEFAULT_DISPLAY; }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return DEFAULT_DISPLAY;
  const o = v as Record<string, unknown>;
  return {
    appearance: pick(o.appearance, APPEARANCES, DEFAULT_DISPLAY.appearance),
    textSize: pick(o.textSize, TEXT_SIZES, DEFAULT_DISPLAY.textSize),
    density: pick(o.density, DENSITIES, DEFAULT_DISPLAY.density),
    motion: pick(o.motion, MOTIONS, DEFAULT_DISPLAY.motion),
    feel: pick(o.feel, FEELS, DEFAULT_DISPLAY.feel),
    wallpaper: pick(o.wallpaper, WALLPAPERS, DEFAULT_DISPLAY.wallpaper),
    tabs: tabList(o.tabs),
  };
}

export function readDisplay(): DisplayPrefs {
  try { return parseDisplay(storage()?.getItem(KEY)); } catch { return DEFAULT_DISPLAY; }
}

/** Saves the choice; the defaults are stored as nothing at all. */
export function writeDisplay(prefs: DisplayPrefs): void {
  try {
    const same = (Object.keys(DEFAULT_DISPLAY) as (keyof DisplayPrefs)[]).every((k) => String(prefs[k]) === String(DEFAULT_DISPLAY[k]));
    if (same) storage()?.removeItem(KEY);
    else storage()?.setItem(KEY, JSON.stringify(prefs));
  } catch { /* a browser that refuses storage keeps the choice for this visit only */ }
}
