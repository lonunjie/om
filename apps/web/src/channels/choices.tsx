// SPDX-License-Identifier: MPL-2.0
// The choices about channel alerts and showing a name (ADR-0365 amendment 2026-12-30): a switch in Settings for all channels, and a
// three-way choice in each channel. Alerts for a followed channel are turned on only after saying what that can show.
import { useId, useState, useSyncExternalStore } from "react";
import { Button, Text } from "@om/ui";
import { hostBridge } from "@om/web-platform";
import { channelsCopy as copy } from "../copy/en";
import { browserGuest } from "../join/guest";
import { channelPrefs, type ChannelPrefs } from "./prefs";

export const useChannelPrefs = (): ChannelPrefs => useSyncExternalStore(channelPrefs.subscribe, channelPrefs.get, channelPrefs.get);

function Warning({ onAccept, onRefuse }: { readonly onAccept: () => void; readonly onRefuse: () => void }) {
  return (
    <div role="group" aria-label={copy.alerts.follow}>
      {/* The Android app looks for new posts itself (ADR-0364); a browser asks the person's Beacon to. */}
      <Text as="p" size="sm" role="alert">{hostBridge() === undefined ? copy.alerts.warn : copy.alerts.warnPhone}</Text>
      <Button variant="primary" onClick={onAccept}>{copy.alerts.turnOn}</Button>
      <Button variant="quiet" onClick={onRefuse}>{copy.alerts.keepOff}</Button>
    </div>
  );
}

/** One of the three blanket switches. `onChanged` brings followed channels and watches up to date. */
export function ChannelSetting({ name, onChanged }: { readonly name: keyof ChannelPrefs; readonly onChanged: () => void }) {
  const prefs = useChannelPrefs();
  const hint = useId();
  const [warning, setWarning] = useState(false);
  const text = copy.settings[name];
  const set = (on: boolean): void => { setWarning(false); channelPrefs.set({ ...prefs, [name]: on }); onChanged(); };
  if (name !== "showName" && browserGuest()) return (
    <section className="om-link-setting" aria-label={text.heading}>
      <Text as="h3" size="md" weight="bold">{text.heading}</Text>
      <Text as="p" size="sm">{copy.alerts.unfinished}</Text>
    </section>
  );
  return (
    <section className="om-link-setting" aria-label={text.heading}>
      <Text as="h3" size="md" weight="bold">{text.heading}</Text>
      <label className="om-contact__calls">
        <input type="checkbox" role="switch" checked={prefs[name]} aria-describedby={hint} onChange={(e) => { if (name === "followAlerts" && e.target.checked) setWarning(true); else set(e.target.checked); }} />
        {" "}<Text as="span" weight="bold">{text.label}</Text>
      </label>
      <Text as="p" size="sm" tone="secondary" id={hint}>{text.hint}</Text>
      {warning ? <Warning onAccept={() => { set(true); }} onRefuse={() => { setWarning(false); }} /> : null}
    </section>
  );
}

/** A channel's own choice: the setting, on or off. */
export function ChannelChoice({ label, value, setting, warn, onChange }: {
  readonly label: string;
  readonly value: boolean | undefined;
  /** What the blanket switch says. */
  readonly setting: boolean;
  /** Say what turning it on can show, and ask again. */
  readonly warn?: boolean;
  readonly onChange: (next: boolean | null) => void;
}) {
  const [warning, setWarning] = useState(false);
  const choose = (v: string): void => {
    if (v === "on" && warn === true && !(value ?? setting)) { setWarning(true); return; }
    setWarning(false);
    onChange(v === "" ? null : v === "on");
  };
  return (
    <>
      <label className="om-onb__field">
        {label}
        <select className="om-onb__input" value={value === undefined ? "" : value ? "on" : "off"} onChange={(e) => { choose(e.target.value); }}>
          <option value="">{copy.alerts.useSetting(setting)}</option>
          <option value="on">{copy.alerts.on}</option>
          <option value="off">{copy.alerts.off}</option>
        </select>
      </label>
      {warning ? <Warning onAccept={() => { setWarning(false); onChange(true); }} onRefuse={() => { setWarning(false); }} /> : null}
    </>
  );
}
