// Settings > Display: light or dark, text size, spacing, motion, feel and chat wallpaper for this device. Each choice applies at once and is kept
// in this browser (displayPrefs); nothing here is synced, sent or backed up.
import type { SettingKey } from "./settingsRegistry";
import { useSettingsPass, useShows } from "./settingsTiers";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Button, Icon, IconButton, Text } from "@om/ui";
import { displayCopy as c } from "../copy/en";
import { APPEARANCES, DENSITIES, EXTRA_TABS, FEELS, MOTIONS, TEXT_SIZES, WALLPAPERS, type DisplayPrefs, type ExtraTab } from "./displayPrefs";
import { CALLS_ON } from "./canary";
import { LANGUAGES, LANGUAGE_NAMES, chooseLanguage, chosenLanguage, type Language } from "../i18n/i18n";

export interface DisplayServices {
  readonly value: DisplayPrefs;
  readonly set: (next: DisplayPrefs) => void;
}

/** Supplied by the production entry around the whole app, so the choice applies before unlock; absent in the dev harness. */
export const DisplayContext = createContext<DisplayServices | undefined>(undefined);
export const useDisplay = (): DisplayServices | undefined => useContext(DisplayContext);

/** The person's own photo as the wallpaper for all chats, on this device (ADR-0394). */
export interface WallpaperPhoto {
  readonly on: boolean;
  readonly use: (file: Blob) => Promise<boolean>;
  readonly clear: () => void;
}

export function DisplayScreen({ services, photo }: { readonly services: DisplayServices; readonly photo?: WallpaperPhoto | undefined }) {
  const { value, set } = services;
  const choose = <K extends keyof DisplayPrefs>(key: K, v: DisplayPrefs[K]): void => { set({ ...value, [key]: v }); };
  // Inside a page's "More" fold only the Tier 2 choices show, under the fold's own heading (ADR-UIUX-0019).
  const inMore = useSettingsPass() === "more";
  return (
    <section className="om-lock" aria-labelledby={inMore ? undefined : "om-display-h"}>
      {inMore ? null : <Text as="h1" size="xl" weight="bold" id="om-display-h">{c.heading}</Text>}
      {inMore ? null : <Text as="p" size="sm" tone="secondary">{c.hint}</Text>}
      <Choices id="language" setting="appearance.language" heading={c.language.heading} hint={c.language.hint}>
        <Choice group="language" label={c.language.auto} checked={chosenLanguage() === undefined} onPick={() => { pickLanguage(undefined); }} />
        {LANGUAGES.map((l) => <Choice key={l} group="language" label={LANGUAGE_NAMES[l]} checked={chosenLanguage() === l} onPick={() => { pickLanguage(l); }} />)}
      </Choices>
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
      <Choices id="feel" setting="appearance.feel" heading={c.feel.heading} hint={c.feel.hint}>
        {FEELS.map((f) => <Choice key={f} group="feel" label={c.feel[f]} checked={value.feel === f} onPick={() => { choose("feel", f); }} />)}
      </Choices>
      <Choices id="wallpaper" setting="appearance.wallpaper" heading={c.wallpaper.heading}>
        {WALLPAPERS.map((w) => <Choice key={w} group="wallpaper" label={c.wallpaper[w]} checked={photo?.on !== true && value.wallpaper === w} onPick={() => { photo?.clear(); choose("wallpaper", w); }} />)}
        {photo === undefined ? null : <PhotoChoice photo={photo} />}
      </Choices>
      <Choices id="tabs" setting="appearance.tabs" heading={c.tabs.heading} hint={c.tabs.hint}>
        <TabChoices shown={value.tabs} set={(tabs) => { choose("tabs", tabs); }} />
      </Choices>
    </section>
  );
}

function PhotoChoice({ photo }: { readonly photo: WallpaperPhoto }) {
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  return (
    <>
      {photo.on ? <Text as="p" size="sm" weight="bold">{c.wallpaper.photo}</Text> : null}
      <input ref={input} type="file" accept="image/*" hidden tabIndex={-1} onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file === undefined) return;
        setFailed(false);
        void photo.use(file).then((ok) => { setFailed(!ok); });
      }} />
      <div className="om-settings__actions">
        <Button onClick={() => { input.current?.click(); }}>{c.wallpaper.choosePhoto}</Button>
        {photo.on ? <Button variant="quiet" onClick={photo.clear}>{c.wallpaper.removePhoto}</Button> : null}
      </div>
      <Text as="p" size="sm" tone="secondary">{c.wallpaper.photoHint}</Text>
      {failed ? <Text as="p" size="sm" role="alert">{c.wallpaper.photoFailed}</Text> : null}
    </>
  );
}

/** The words are built as OM starts, so another language starts it again. */
function pickLanguage(value: Language | undefined): void {
  chooseLanguage(value);
  globalThis.location.reload();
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

/** The shown tabs in their order, then the hidden ones. Buttons move a tab: no dragging needed. */
function TabChoices({ shown, set }: { readonly shown: readonly ExtraTab[]; readonly set: (next: readonly ExtraTab[]) => void }) {
  const offered = (tab: ExtraTab): boolean => tab !== "calls" || CALLS_ON;
  const on = shown.filter(offered);
  const rows = [...on, ...EXTRA_TABS.filter((tab) => offered(tab) && !on.includes(tab))];
  const swap = (at: number, by: -1 | 1): void => {
    const next = [...on];
    const a = next[at], b = next[at + by];
    if (a === undefined || b === undefined) return;
    next[at] = b; next[at + by] = a;
    set(next);
  };
  return (
    <ul className="om-tabs-choice">
      {rows.map((tab) => {
        const at = on.indexOf(tab);
        return (
          <li key={tab} className="om-tabs-choice__row">
            <label className="om-lock__choice">
              <input type="checkbox" checked={at >= 0} onChange={(e) => { set(e.target.checked ? [...on, tab] : on.filter((t) => t !== tab)); }} />
              <span>{c.tabs[tab]}</span>
            </label>
            {at < 0 || on.length < 2 ? null : (
              <>
                <IconButton className="om-tabs-choice__up" label={c.tabs.earlier(c.tabs[tab])} icon={<Icon name="down" size={18} />} disabled={at === 0} onClick={() => { swap(at, -1); }} />
                <IconButton label={c.tabs.later(c.tabs[tab])} icon={<Icon name="down" size={18} />} disabled={at === on.length - 1} onClick={() => { swap(at, 1); }} />
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
