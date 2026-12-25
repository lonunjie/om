// Settings > Display: light or dark, text size, spacing, motion and chat wallpaper for this device. Each choice applies at once and is kept
// in this browser (displayPrefs); nothing here is synced, sent or backed up.
import type { SettingKey } from "./settingsRegistry";
import { useSettingsPass, useShows } from "./settingsTiers";
import { createContext, useContext, type ReactNode } from "react";
import { Text } from "@om/ui";
import { displayCopy as c } from "../copy/en";
import { APPEARANCES, DENSITIES, MOTIONS, TEXT_SIZES, WALLPAPERS, type DisplayPrefs } from "./displayPrefs";

export interface DisplayServices {
  readonly value: DisplayPrefs;
  readonly set: (next: DisplayPrefs) => void;
}

/** Supplied by the production entry around the whole app, so the choice applies before unlock; absent in the dev harness. */
export const DisplayContext = createContext<DisplayServices | undefined>(undefined);
export const useDisplay = (): DisplayServices | undefined => useContext(DisplayContext);

export function DisplayScreen({ services }: { readonly services: DisplayServices }) {
  const { value, set } = services;
  const choose = <K extends keyof DisplayPrefs>(key: K, v: DisplayPrefs[K]): void => { set({ ...value, [key]: v }); };
  // Inside a page's "More" fold only the Tier 2 choices show, under the fold's own heading (ADR-UIUX-0019).
  const inMore = useSettingsPass() === "more";
  return (
    <section className="om-lock" aria-labelledby={inMore ? undefined : "om-display-h"} aria-label={inMore ? c.heading : undefined}>
      {inMore ? null : <Text as="h1" size="xl" weight="bold" id="om-display-h">{c.heading}</Text>}
      {inMore ? null : <Text as="p" size="sm" tone="secondary">{c.hint}</Text>}
      <Choices id="appearance" setting="appearance.theme" heading={c.appearance.heading}>
        {APPEARANCES.map((a) => <Choice key={a} group="appearance" label={c.appearance[a]} checked={value.appearance === a} onPick={() => { choose("appearance", a); }} />)}
      </Choices>
      <Choices id="text" setting="appearance.textSize" heading={c.textSize.heading} hint={c.textSize.hint}>
        {TEXT_SIZES.map((s) => <Choice key={s} group="text" label={c.textSize[s]} checked={value.textSize === s} onPick={() => { choose("textSize", s); }} />)}
      </Choices>
      <Choices id="density" setting="appearance.density" heading={c.density.heading} hint={c.density.hint}>
        {DENSITIES.map((d) => <Choice key={d} group="density" label={c.density[d]} checked={value.density === d} onPick={() => { choose("density", d); }} />)}
      </Choices>
      <Choices id="motion" setting="appearance.motion" heading={c.motion.heading}>
        {MOTIONS.map((m) => <Choice key={m} group="motion" label={c.motion[m]} checked={value.motion === m} onPick={() => { choose("motion", m); }} />)}
      </Choices>
      <Choices id="wallpaper" setting="appearance.wallpaper" heading={c.wallpaper.heading}>
        {WALLPAPERS.map((w) => <Choice key={w} group="wallpaper" label={c.wallpaper[w]} checked={value.wallpaper === w} onPick={() => { choose("wallpaper", w); }} />)}
      </Choices>
    </section>
  );
}

function Choices({ id, setting, heading, hint, children }: { readonly id: string; /** Its key in `settingsRegistry.ts`. */ readonly setting: SettingKey; readonly heading: string; readonly hint?: string; readonly children: ReactNode }) {
  const h = `om-display-${id}-h`;
  if (!useShows(setting)) return null;
  return (
    <section className="om-lock__section" aria-labelledby={h} data-setting={setting}>
      <Text as="h2" size="lg" weight="bold" id={h}>{heading}</Text>
      {hint === undefined ? null : <Text as="p" size="sm" tone="secondary">{hint}</Text>}
      <fieldset className="om-lock__choices">
        <legend className="om-visually-hidden">{heading}</legend>
        {children}
      </fieldset>
    </section>
  );
}

function Choice({ group, label, checked, onPick }: { readonly group: string; readonly label: string; readonly checked: boolean; readonly onPick: () => void }) {
  return (
    <label className="om-lock__choice">
      <input type="radio" name={`om-display-${group}`} checked={checked} onChange={onPick} />
      <span>{label}</span>
    </label>
  );
}
