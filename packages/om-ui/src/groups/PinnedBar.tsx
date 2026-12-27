import { plainOf } from "../conversations/markup";
import { useState } from "react";
import type { GroupMessageView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import type { GroupsCopy } from "./copy";
import "./groups.css";

/**
 * The slim bar of shared pins above a group's messages: the latest pinned message, which opens it, and the rest behind one press.
 * What is pinned is Core's state; a removed or expired message is never listed here.
 */
export function PinnedBar({ copy, messages, onOpen }: { readonly copy: GroupsCopy["chat"]["pin"]; readonly messages: readonly GroupMessageView[]; readonly onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const pins = messages.filter((m) => m.pinnedAt !== undefined && m.redacted !== true).sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  const [latest, ...rest] = pins;
  if (latest === undefined) return null;
  const line = (m: GroupMessageView) => (
    <button key={m.id} type="button" className="om-group-pins__item" onClick={() => { setOpen(false); onOpen(m.id); }}>
      <Icon name="pin" size={16} /><strong>{copy.pinned}</strong><bdi>{m.text === "" ? copy.attachment : plainOf(m.text)}</bdi>
    </button>
  );
  return (
    <section className="om-group-pins" aria-label={copy.label}>
      {line(latest)}
      {rest.length === 0 ? null : <Button variant="quiet" aria-expanded={open} onClick={() => { setOpen((v) => !v); }}>{copy.all(pins.length)}</Button>}
      {open ? <div className="om-group-pins__rest">{rest.map(line)}</div> : null}
    </section>
  );
}
