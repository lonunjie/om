// Settings > Notifications > More: which kinds of chat may notify this device (notifyPrefs.ts). Two switches, both on by default;
// "Group chats" shows only where this build offers groups.
import { useId } from "react";
import { Text } from "@om/ui";
import { notifyTypesCopy as c } from "../copy/en";
import type { NotifyTypes } from "./notifyPrefs";

export function NotificationTypes({ value, onChange, groups }: { readonly value: NotifyTypes; readonly onChange: (next: NotifyTypes) => void; readonly groups: boolean }) {
  const hint = useId();
  return (
    <section className="om-settings__group" aria-labelledby={`${hint}-h`}>
      <Text as="h2" size="lg" weight="bold" id={`${hint}-h`}>{c.heading}</Text>
      <Text as="p" size="sm" tone="secondary" id={hint}>{c.hint}</Text>
      <label className="om-contact__calls" data-setting="notifications.chats">
        <input type="checkbox" role="switch" checked={value.chats} aria-describedby={hint} onChange={(e) => { onChange({ ...value, chats: e.target.checked }); }} />
        {" "}<Text as="span" weight="bold">{c.chats}</Text>
      </label>
      {groups ? (
        <label className="om-contact__calls" data-setting="notifications.rooms">
          <input type="checkbox" role="switch" checked={value.rooms} aria-describedby={hint} onChange={(e) => { onChange({ ...value, rooms: e.target.checked }); }} />
          {" "}<Text as="span" weight="bold">{c.rooms}</Text>
        </label>
      ) : null}
    </section>
  );
}
