import { useId, useState } from "react";
import type { GroupDetailView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { runGroupAction } from "./services";
import "./groups.css";

export interface GroupProfileProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly detail: GroupDetailView;
  readonly onChanged: () => void;
}

/**
 * The group's name and description in its settings. Editing is offered only when Core reports this person may (`room.manage_profile`);
 * everyone else reads the description. Every member is told of a change by the notice in the group.
 */
export function GroupProfile({ services, copy, detail, onChanged }: GroupProfileProps) {
  const c = copy.profile;
  const nameId = useId();
  const descriptionId = useId();
  const current = { name: detail.summary.name, description: detail.description ?? "" };
  const [name, setName] = useState(current.name);
  const [description, setDescription] = useState(current.description);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
  if (detail.canManageProfile !== true) return current.description === "" ? null : <Text as="p"><bdi>{current.description}</bdi></Text>;
  const unchanged = name.trim() === current.name && description.trim() === current.description;
  const submit = async (e: { preventDefault: () => void }): Promise<void> => {
    e.preventDefault();
    if (busy || unchanged || name.trim() === "") return;
    setBusy(true);
    setStatus(null);
    const r = await runGroupAction(services, "group-room-setting", { conversationId: detail.summary.conversationId, setting: { profile: { name, description } } });
    setBusy(false);
    if (r.ok) { setStatus({ ok: true, text: c.saved }); onChanged(); } else setStatus({ ok: false, text: copy.refused(r.refused) });
  };
  return (
    <form className="om-group-form" aria-label={c.heading} onSubmit={(e) => { void submit(e); }}>
      <label className="om-group-form__field" htmlFor={nameId}>
        <span>{c.nameLabel}</span>
        <input id={nameId} type="text" className="om-group-form__input" value={name} maxLength={64} autoComplete="off" onChange={(e) => { setName(e.target.value); setStatus(null); }} />
      </label>
      <label className="om-group-form__field" htmlFor={descriptionId}>
        <span>{c.descriptionLabel}</span>
        <textarea id={descriptionId} className="om-group-form__input" value={description} maxLength={500} rows={2} onChange={(e) => { setDescription(e.target.value); setStatus(null); }} />
      </label>
      <Button type="submit" variant="secondary" disabled={busy || unchanged || name.trim() === ""}>{c.save}</Button>
      {status === null ? null : <p role={status.ok ? "status" : "alert"} className={status.ok ? "om-group-form__done" : "om-group-form__problem"}>{status.text}</p>}
    </form>
  );
}
