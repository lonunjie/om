import { useEffect, useId, useRef, useState } from "react";
import { focusLost } from "../shell/primitives/focus";
import type { GroupAdminRight, GroupDetailView, GroupMemberView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { runGroupAction } from "./services";
import { LimitsForm, PauseForm, moderationLines } from "./GroupModeration";
import "./groups.css";

/** The ticks a new admin starts with; only the ones the person giving them may give are ever offered. */
export const SENSIBLE_RIGHTS: readonly GroupAdminRight[] = ["change_info", "delete_messages", "remove_people", "add_people", "pin"];
/** How far back "remove their messages" reaches, in ms; 0 is everything this device holds. */
export const RECENT_WINDOWS = [3_600_000, 86_400_000, 604_800_000, 0] as const;

/** What the person using this device may do to this member, as Core answers it; a control they may not use is not shown. */
export function personActions(detail: GroupDetailView, p: GroupMemberView) {
  const member = p.status === "member";
  const other = member && !p.you;
  return {
    rights: member && !p.you && ((p.canGive?.length ?? 0) > 0 || p.canMakeAdmin === true),
    removeAdmin: member && p.canRemoveAdmin === true,
    makeOwner: member && p.canMakeOwner === true,
    removeOwner: member && p.canRemoveOwner === true,
    removeMessages: other && detail.canRedact === true,
    remove: other && detail.canRemoveMembers !== false,
    pause: other && p.canPause === true,
    limit: other && p.canLimit === true,
    // Somebody invited and not in the group is blocked by the group's own right to block.
    block: !p.you && (member ? p.canBlock === true : detail.canBlock === true),
  };
}
export const hasPersonActions = (detail: GroupDetailView, p: GroupMemberView): boolean => Object.values(personActions(detail, p)).some(Boolean);

type Ask = "removeAdmin" | "makeOwner" | "removeOwner" | "remove" | "rights" | "messages" | "pause" | "limits" | "block" | null;

export interface GroupPersonProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly detail: GroupDetailView;
  readonly person: GroupMemberView;
  readonly name: string;
  readonly onChanged: (what: "removed" | "admin") => void;
  /** The person is no longer in the group: leave their page. */
  readonly onGone: () => void;
  readonly now?: () => number;
}

/** One person's page: what they are, and what can be done. Everything consequential says what it does and asks first. */
export function GroupPerson({ services, copy, detail, person, name, onChanged, onGone, now = Date.now }: GroupPersonProps) {
  const c = copy.person;
  const can = personActions(detail, person);
  const group = detail.summary.name;
  const id = detail.summary.conversationId;
  const [ask, setAsk] = useState<Ask>(null);
  const [since, setSince] = useState<number>(RECENT_WINDOWS[1]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const sinceId = useId();

  // A question replaces the buttons: focus goes to it, and back to the same button when it is called off.
  const root = useRef<HTMLDivElement>(null);
  const asked = useRef<Ask>(null);
  useEffect(() => {
    const before = asked.current;
    asked.current = ask;
    if (ask !== null && ask !== "rights") root.current?.querySelector<HTMLElement>(".om-request__confirm")?.focus({ preventScroll: true });
    else if (ask === null && before !== null && focusLost()) (root.current?.querySelector<HTMLElement>(`[data-ask="${before}"]`) ?? root.current?.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
  }, [ask]);

  const run = async (actionId: string, params: Readonly<Record<string, unknown>>, after: () => void): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid("");
    const r = await runGroupAction(services, actionId, { conversationId: id, ...params });
    setBusy(false);
    setAsk(null);
    if (r.ok) after(); else setProblem(copy.refused(r.refused));
  };
  const setting = (s: Readonly<Record<string, unknown>>): void => { void run("group-room-setting", { setting: s }, () => { onChanged("admin"); }); };
  const admin = person.admin === true || person.roles.some((r) => r.toLowerCase() === "admin");

  const confirm = (question: string, note: string | null, yes: string, danger: boolean, go: () => void) => (
    <div role="group" aria-label={question} tabIndex={-1} className="om-request__confirm">
      <Text as="p">{question}</Text>
      {note === null ? null : <Text as="p" size="sm" tone="secondary">{note}</Text>}
      <Button variant="secondary" onClick={() => { setAsk(null); }}>{copy.members.cancel}</Button>
      <Button variant={danger ? "danger" : "primary"} disabled={busy} onClick={go}>{yes}</Button>
    </div>
  );

  return (
    <div ref={root} className="om-group-members">
      <Text as="p" tone="secondary">{[person.owner === true ? c.owner : null, person.title ?? (admin ? c.admin : c.member)].filter((x) => x !== null).join(", ")}</Text>
      {admin && (person.rights?.length ?? 0) > 0 ? <Text as="p" size="sm" tone="secondary">{c.canList((person.rights ?? []).map((r) => c.right[r]))}</Text> : null}

      {moderationLines(copy, person).map((line) => <Text key={line} as="p" size="sm">{line}</Text>)}

      {ask === null ? (
        <div className="om-group-members__actions">
          {can.rights ? <Button variant="secondary" data-ask="rights" onClick={() => { setAsk("rights"); }}>{admin ? c.changeRights : c.makeAdmin}</Button> : null}
          {can.removeAdmin ? <Button variant="secondary" data-ask="removeAdmin" onClick={() => { setAsk("removeAdmin"); }}>{copy.members.removeAdminShort}</Button> : null}
          {can.makeOwner ? <Button variant="secondary" data-ask="makeOwner" onClick={() => { setAsk("makeOwner"); }}>{c.makeOwner}</Button> : null}
          {can.removeOwner ? <Button variant="secondary" data-ask="removeOwner" onClick={() => { setAsk("removeOwner"); }}>{c.removeOwner}</Button> : null}
          {can.pause && person.pausedUntil != null ? <Button variant="secondary" disabled={busy} onClick={() => { setting({ timeout: { account: person.account, until: null } }); }}>{copy.moderation.endPause}</Button> : null}
          {can.pause && person.pausedUntil == null ? <Button variant="secondary" data-ask="pause" onClick={() => { setAsk("pause"); }}>{copy.moderation.pause}</Button> : null}
          {can.limit ? <Button variant="secondary" data-ask="limits" onClick={() => { setAsk("limits"); }}>{(person.limits?.length ?? 0) > 0 ? copy.moderation.changeLimits : copy.moderation.addLimits}</Button> : null}
          {can.removeMessages ? <Button variant="secondary" data-ask="messages" onClick={() => { setAsk("messages"); }}>{c.removeMessages}</Button> : null}
          {can.remove ? <Button variant="danger" aria-label={copy.members.remove(name)} data-ask="remove" onClick={() => { setAsk("remove"); }}>{c.remove}</Button> : null}
          {can.block ? <Button variant="danger" data-ask="block" onClick={() => { setAsk("block"); }}>{copy.moderation.block}</Button> : null}
        </div>
      ) : null}

      {ask === "rights" ? <AdminRightsForm copy={copy} person={person} name={name} admin={admin} busy={busy} onCancel={() => { setAsk(null); }} onSave={setting} /> : null}
      {ask === "removeAdmin" ? confirm(copy.members.removeAdminAsk(name), null, copy.members.removeAdminConfirm, false, () => { setting({ admin: { account: person.account, admin: false } }); }) : null}
      {ask === "makeOwner" ? confirm(c.makeOwnerAsk(name), c.makeOwnerNote, c.makeOwner, false, () => { setting({ successor: { account: person.account } }); }) : null}
      {ask === "removeOwner" ? confirm(c.removeOwnerAsk(person.you ? null : name), c.removeOwnerNote, c.removeOwner, true, () => { setting({ remove_owner: { account: person.account } }); }) : null}
      {ask === "remove" ? confirm(copy.members.removeAsk(name, group), copy.members.removeNote, copy.members.removeConfirm, true, () => { void run("group-remove-member", { account: person.account }, () => { onChanged("removed"); onGone(); }); }) : null}
      {ask === "pause" ? <PauseForm copy={copy} account={person.account} name={name} busy={busy} now={now} onCancel={() => { setAsk(null); }} onSave={setting} /> : null}
      {ask === "limits" ? <LimitsForm copy={copy} person={person} name={name} busy={busy} now={now} onCancel={() => { setAsk(null); }} onSave={setting} /> : null}
      {ask === "block" ? confirm(copy.moderation.blockAsk(name, group), `${copy.moderation.blockNote} ${copy.moderation.everyoneSees}`, copy.moderation.block, true, () => { void run("group-room-setting", { setting: { ban: { account: person.account, banned: true } } }, () => { onChanged("removed"); onGone(); }); }) : null}
      {ask === "messages" ? (
        <div role="group" aria-label={c.removeMessagesAsk(name)} tabIndex={-1} className="om-request__confirm">
          <Text as="p">{c.removeMessagesAsk(name)}</Text>
          <label className="om-group-form__field" htmlFor={sinceId}>
            <span>{c.since}</span>
            <select id={sinceId} className="om-group-form__input" value={String(since)} onChange={(e) => { setSince(Number(e.target.value)); }}>
              {RECENT_WINDOWS.map((w) => <option key={w} value={String(w)}>{c.window(w)}</option>)}
            </select>
          </label>
          <Text as="p" size="sm" tone="secondary">{c.removeMessagesNote}</Text>
          <Button variant="secondary" onClick={() => { setAsk(null); }}>{copy.members.cancel}</Button>
          <Button variant="danger" disabled={busy} onClick={() => { void run("group-remove-recent", { account: person.account, sinceMs: since === 0 ? 0 : Math.max(0, now() - since) }, () => { setSaid(c.messagesRemoved); onChanged("admin"); }); }}>{c.removeMessages}</Button>
        </div>
      ) : null}
      <p role="status" className="om-group-form__done">{said}</p>
      {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
    </div>
  );
}

/** Making someone an admin starts from sensible ticks; "Choose what they can do" shows them all, with the title. */
function AdminRightsForm({ copy, person, name, admin, busy, onCancel, onSave }: {
  readonly copy: GroupsCopy; readonly person: GroupMemberView; readonly name: string; readonly admin: boolean; readonly busy: boolean;
  readonly onCancel: () => void; readonly onSave: (setting: Readonly<Record<string, unknown>>) => void;
}) {
  const c = copy.person;
  const give = person.canGive ?? [];
  const held = admin ? person.rights ?? [] : [];
  const [rights, setRights] = useState<readonly GroupAdminRight[]>(() => (admin ? held : SENSIBLE_RIGHTS.filter((r) => give.includes(r))));
  const [title, setTitle] = useState(person.title ?? "");
  const [open, setOpen] = useState(admin);
  const titleId = useId();
  useEffect(() => { document.getElementById(titleId)?.focus({ preventScroll: true }); }, [titleId]);
  const question = admin ? c.changeAsk(name) : copy.members.makeAdminAsk(name);
  // A host that reports no ticks only knows the whole Admin role.
  const whole = give.length === 0;
  const save = (): void => { onSave(whole ? { admin: { account: person.account, admin: true } } : { admin_rights: { account: person.account, rights, title: title.trim() } }); };
  return (
    <div role="group" aria-label={question} className="om-request__confirm">
      <Text as="p" id={titleId} tabIndex={-1}>{question}</Text>
      {whole ? <Text as="p" size="sm" tone="secondary">{copy.members.makeAdminNote}</Text> : null}
      {!whole && !open ? (
        <>
          <Text as="p" size="sm" tone="secondary">{c.canList(rights.map((r) => c.right[r]))}</Text>
          <Button variant="quiet" aria-expanded={false} onClick={() => { setOpen(true); }}>{c.choose}</Button>
        </>
      ) : null}
      {!whole && open ? (
        <>
          <fieldset className="om-group-form__people">
            <legend>{c.choose}</legend>
            {give.map((r) => (
              <label key={r} className="om-group-form__person">
                <input type="checkbox" checked={rights.includes(r)} onChange={(e) => { setRights(e.target.checked ? [...rights, r] : rights.filter((x) => x !== r)); }} />
                <span>{c.right[r]}</span>
              </label>
            ))}
          </fieldset>
          <label className="om-group-form__field">
            <span>{c.titleLabel}</span>
            <input type="text" className="om-group-form__input" value={title} maxLength={32} autoComplete="off" onChange={(e) => { setTitle(e.target.value); }} />
          </label>
        </>
      ) : null}
      <Button variant="secondary" onClick={onCancel}>{copy.members.cancel}</Button>
      <Button variant="primary" disabled={busy || (!whole && rights.length === 0)} onClick={save}>{admin ? c.save : copy.members.makeAdminConfirm}</Button>
    </div>
  );
}
