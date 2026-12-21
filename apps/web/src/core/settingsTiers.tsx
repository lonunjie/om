// How a Settings page shows its tiers (ADR-UIUX-0019). A page renders its sections twice: once at the top (Tier 1, and Tier 3
// on the Advanced page) and once inside its folded "More" (Tier 2). Tier 4 shows only in "Edit all settings". A screen that
// holds several settings wraps each in `Tiered` (or asks `useShows`), so each pass shows only its own tier and nothing twice.
// Outside a page (a unit test, the dev harness) there is no pass and everything shows.
import { createContext, useContext, type ReactNode } from "react";
import { settingEntry, type SettingKey, type SettingsTier } from "./settingsRegistry";

export type SettingsPass = "top" | "more";
const PASS_TIERS: Readonly<Record<SettingsPass, readonly SettingsTier[]>> = { top: [1, 3], more: [2] };

const PassContext = createContext<SettingsPass | null>(null);
export const SettingsPassProvider = PassContext.Provider;
/** The pass being rendered, or null outside a Settings page. */
export const useSettingsPass = (): SettingsPass | null => useContext(PassContext);

/** Whether a setting of this tier shows in this pass (outside a page: always, except Tier 4). */
export const tierIn = (pass: SettingsPass | null, tier: SettingsTier): boolean => (pass === null ? tier !== 4 : PASS_TIERS[pass].includes(tier));
/** Which pass a tier belongs to; Tier 4 belongs to none. */
export const passOfTier = (tier: SettingsTier): SettingsPass | null => (tier === 2 ? "more" : tier === 4 ? null : "top");

export function useShows(key: SettingKey): boolean {
  const pass = useSettingsPass();
  const entry = settingEntry(key);
  return entry === undefined || tierIn(pass, entry.tier);
}

/** One registered setting: shown only in the pass of its tier, and tagged with its key. */
export function Tiered({ setting, children }: { readonly setting: SettingKey; readonly children: ReactNode }) {
  return useShows(setting) ? <div data-setting={setting}>{children}</div> : null;
}
