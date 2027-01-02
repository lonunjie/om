// Settings > Notifications > More, in the Android app: where a voice call starts (callPrefs.ts).
import { useId } from "react";
import { Text } from "@om/ui";
import { callSpeakerCopy as c } from "../copy/en";
import { setStartOnSpeaker, useStartOnSpeaker } from "./callPrefs";

export function CallSpeakerSetting() {
  const hint = useId();
  const on = useStartOnSpeaker();
  return (
    <section className="om-settings__group">
      <label className="om-contact__calls" data-setting="notifications.callSpeaker">
        <input type="checkbox" role="switch" checked={on} aria-describedby={hint} onChange={(e) => { setStartOnSpeaker(e.target.checked); }} />
        {" "}<Text as="span" weight="bold">{c.label}</Text>
      </label>
      <Text as="p" size="sm" tone="secondary" id={hint}>{c.hint}</Text>
    </section>
  );
}
