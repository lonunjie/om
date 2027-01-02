// SPDX-License-Identifier: MPL-2.0
// A wallpaper for one chat (ADR-0394): the choice in the chat's details, and the marks on the page that the stylesheet reads.
import { useEffect, useId, useRef, useState } from "react";
import type { Wallpaper } from "../shell/theme/ThemeProvider";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";

export type ChatWallpaper = Wallpaper | "photo";
export const WALLPAPER_NAMES: readonly Wallpaper[] = ["none", "blue", "grey", "dots", "stripes", "rings", "waves", "grid"];

export interface WallpaperCopy {
  readonly heading: string;
  readonly same: string;
  readonly names: Readonly<Record<Wallpaper, string>>;
  readonly photo: string;
  readonly choosePhoto: string;
  readonly hint: string;
  readonly all: string;
  readonly failed: string;
}

export interface WallpaperControl {
  /** This chat's own choice; absent: the same as all chats. */
  readonly value: ChatWallpaper | undefined;
  readonly set: (value: Wallpaper | undefined) => void;
  /** Keeps the picture for this chat, on this device. `false`: it could not be read or kept. */
  readonly usePhoto: (file: Blob) => Promise<boolean>;
  /** Opens the wallpaper for all chats. */
  readonly openAll: () => void;
}

/** Lays the open chat's wallpaper over the one for all chats while it is shown. `value` absent: nothing is laid over. */
export function ChatWallpaperLayer({ value, photo }: { readonly value: ChatWallpaper | undefined; readonly photo: string | undefined }) {
  useEffect(() => {
    if (value === undefined || (value === "photo" && photo === undefined)) return;
    const root = document.documentElement;
    root.setAttribute("data-chat-wallpaper", value);
    if (photo !== undefined) root.style.setProperty("--om-chat-photo", `url("${photo}")`);
    return () => { root.removeAttribute("data-chat-wallpaper"); root.style.removeProperty("--om-chat-photo"); };
  }, [value, photo]);
  return null;
}

export function WallpaperRow({ control, copy }: { readonly control: WallpaperControl; readonly copy: WallpaperCopy }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  return (
    <div className="om-contact__wallpaper">
      <label htmlFor={id}><Text as="span" weight="bold">{copy.heading}</Text></label>
      <select id={id} className="om-settings__input" value={control.value ?? ""}
        onChange={(e) => { setFailed(false); const v = e.target.value; if (v !== "photo") control.set(WALLPAPER_NAMES.find((n) => n === v)); }}>
        <option value="">{copy.same}</option>
        {WALLPAPER_NAMES.map((n) => <option key={n} value={n}>{copy.names[n]}</option>)}
        {control.value === "photo" ? <option value="photo">{copy.photo}</option> : null}
      </select>
      <input ref={input} type="file" accept="image/*" hidden tabIndex={-1} onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file === undefined) return;
        setFailed(false);
        void control.usePhoto(file).then((ok) => { setFailed(!ok); });
      }} />
      <div className="om-contact__actions">
        <Button onClick={() => { input.current?.click(); }}>{copy.choosePhoto}</Button>
        <Button variant="quiet" onClick={control.openAll}>{copy.all}</Button>
      </div>
      <Text as="p" size="sm" tone="secondary">{copy.hint}</Text>
      {failed ? <Text as="p" size="sm" role="alert">{copy.failed}</Text> : null}
    </div>
  );
}
