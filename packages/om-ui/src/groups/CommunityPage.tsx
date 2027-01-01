// SPDX-License-Identifier: MPL-2.0
// The group's community page (ADR-0415): which community it is part of and that community's groups, or, for an admin, how to
// put it into one. Core decides what each person may do; this page offers only what the views say.
import { useState } from "react";
import type { CommunityGroupView, CommunityPersonView, CommunityView, GroupDetailView, GroupLinkPreview } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { groupApiOf, runGroupAction } from "./services";
import "./groups.css";

export interface CommunityPageProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly detail: GroupDetailView;
  readonly onChanged: () => void;
}

/** The communities Core holds for this person, or none where the host has no communities. */
export function communitiesOf(services: ConversationServices): readonly CommunityView[] {
  try { return groupApiOf(services)?.communities?.(services.ctx) ?? []; } catch { return []; }
}

function linkState(services: ConversationServices, link: string): GroupLinkPreview["state"] | null {
  try { return groupApiOf(services)?.linkPreview?.(services.ctx, link)?.state ?? null; } catch { return null; }
}

/** The community's groups this person can take that account out of (ADR-0441): the ones they are in and may remove people
 *  from. An owner of a group is left alone, as is a group someone else runs. */
export function groupsToRemoveFrom(services: ConversationServices, community: CommunityView, account: string): readonly CommunityGroupView[] {
  const api = groupApiOf(services);
  return community.groups.filter((g) => {
    if (!g.joined || api === null) return false;
    try {
      const d = api.get(services.ctx, g.conversationId);
      return d?.canRemoveMembers === true && d.people.some((p) => p.account === account && p.status === "member" && !p.you && p.owner !== true);
    } catch { return false; }
  });
}

/** What someone who is not in a community's group sees under its name: ask by its link, the wait, or who to ask. */
export function JoinGroup({ services, copy, group, asked, busy, onAsk }: {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly group: CommunityGroupView;
  readonly asked: boolean;
  readonly busy: boolean;
  readonly onAsk: (link: string) => void;
}) {
  const c = copy.community;
  const link = group.link;
  // Core knows a request that is still waiting, and a link that has ended, also after this screen was closed.
  const state = link === null ? null : linkState(services, link);
  if (asked || state === "asked") return <Text as="p" size="sm" role="status">{c.asked}</Text>;
  if (link === null || state === "expired") return <Text as="p" size="sm" tone="secondary">{c.askAdmin}</Text>;
  return <Button variant="secondary" disabled={busy} aria-label={c.askToJoinLabel(group.name)} onClick={() => { onAsk(link); }}>{c.askToJoin}</Button>;
}

/** Someone in a community, as its admins' list shows them, and what is about to be done to them. */
type Person = { readonly account: string; readonly label: string; readonly step?: "admin" | "unadmin" | "stepDown" };
/** The side of a hold about to be kept. */
type Version = { readonly keep: string; readonly label: string };

export function CommunityPage({ services, copy, detail, onChanged }: CommunityPageProps) {
  const c = copy.community;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [announcements, setAnnouncements] = useState(false);
  const [ask, setAsk] = useState<"quit" | "takeOut" | CommunityGroupView | Person | Version | null>(null);
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  // Off until ticked: taking someone out of a community does not change a group by itself.
  const [alsoGroups, setAlsoGroups] = useState(false);
  const conversationId = detail.summary.conversationId;
  const all = communitiesOf(services);
  const current = detail.community === undefined ? undefined : all.find((x) => x.id === detail.community?.id);
  const mayPut = detail.canManageProfile === true;

  const run = async (actionId: string, params: Readonly<Record<string, unknown>>) => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, actionId, params);
    setBusy(false);
    if (r.ok) onChanged(); else setProblem(copy.refused(r.refused));
    return r.ok ? r.step : null;
  };
  // Out of the community first, while a shared group still carries the news to them; then out of each group.
  const removePerson = async (spaceId: string, account: string, groups: readonly CommunityGroupView[]) => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, "group-community-remove-member", { spaceId, account });
    if (!r.ok) { setBusy(false); setProblem(copy.refused(r.refused)); return false; }
    const kept: string[] = [];
    for (const g of groups) {
      const out = await runGroupAction(services, "group-remove-member", { conversationId: g.conversationId, account });
      if (!out.ok) kept.push(g.name);
    }
    setBusy(false);
    if (kept.length > 0) setProblem(c.stillIn(kept.join(", ")));
    onChanged();
    return true;
  };
  const add = (spaceId: string) => run("group-community-add", { conversationId, spaceId, announcements });
  const create = async () => {
    const made = (await run("group-community-create", { name }))?.events.find((e) => e.kind === "community_made");
    if (made?.kind === "community_made") await add(made.spaceId);
  };
  const announce = (
    <label className="om-poll-form__check">
      <input type="checkbox" checked={announcements} onChange={(e) => { setAnnouncements(e.target.checked); }} /> {c.useForAnnouncements}
    </label>
  );
  const said = problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>;
  const person = ask !== null && typeof ask === "object" && "account" in ask ? ask : null;
  const version = ask !== null && typeof ask === "object" && "keep" in ask ? ask : null;
  const group = ask !== null && typeof ask === "object" && "conversationId" in ask ? ask : null;
  const theirs = person !== null && person.step === undefined && current !== undefined ? groupsToRemoveFrom(services, current, person.account) : [];
  const also = alsoGroups && theirs.length > 0;
  const spaceId = current?.id ?? "";
  // What is asked, what it does, and the second press that does it.
  const step = ask === null ? null
    : ask === "quit" ? { question: c.leaveAsk, note: c.quitNote, go: c.leave, act: () => run("group-community-quit", { spaceId: detail.community?.id ?? "" }) }
    : ask === "takeOut" ? { question: c.takeOutAsk, note: c.removeNote, go: c.takeOut, act: () => run("group-community-leave", { conversationId }) }
    : version !== null ? { question: c.keepVersionAsk(version.label), note: c.keepVersionNote, go: c.keepVersion, act: () => run("group-community-resolve", { spaceId, keep: version.keep }) }
    : group !== null ? { question: c.removeAsk(group.name), note: c.removeNote, go: c.remove, act: () => run("group-community-remove", { spaceId, conversationId: group.conversationId }) }
    : person === null ? null
    : person.step === "admin" ? { question: c.makeAdminAsk(person.label), note: c.makeAdminNote, go: c.makeAdmin, act: () => run("group-community-make-admin", { spaceId, account: person.account }) }
    : person.step === "unadmin" ? { question: c.dropAdminAsk(person.label), note: c.dropAdminNote, go: c.dropAdmin, act: () => run("group-community-drop-admin", { spaceId, account: person.account }) }
    : person.step === "stepDown" ? { question: c.stepDownAsk, note: c.stepDownNote, go: c.stepDown, act: () => run("group-community-drop-admin", { spaceId, account: person.account }) }
    : { question: c.removeAsk(person.label), note: also ? c.removePersonAllNote : c.removePersonNote, go: c.remove, act: () => removePerson(spaceId, person.account, also ? theirs : []) };
  const confirm = step === null ? null : (
    <div role="group" aria-label={step.question} className="om-request__confirm">
      <Text as="p">{step.question}</Text>
      <Text as="p" size="sm" tone="secondary">{step.note}</Text>
      {theirs.length === 0 ? null : (
        <label className="om-poll-form__check">
          <input type="checkbox" checked={alsoGroups} disabled={busy} onChange={(e) => { setAlsoGroups(e.target.checked); }} /> {c.alsoRemove(theirs.map((g) => g.name).join(", "))}
        </label>
      )}
      <Button variant="secondary" onClick={() => { setAsk(null); }}>{c.keep}</Button>
      <Button variant={person?.step === "admin" || version !== null ? "primary" : "danger"} disabled={busy} onClick={() => {
        void step.act().then((ok) => { if (ok !== null && ok !== false) setAsk(null); });
      }}>{step.go}</Button>
    </div>
  );
  const takeOut = mayPut ? <Button variant="quiet" disabled={busy} onClick={() => { setAsk("takeOut"); }}>{c.takeOut}</Button> : null;

  if (current !== undefined) {
    const onHold = current.onHold === true;
    const people = current.people ?? [];
    const admins = people.filter((p) => p.admin === true).length;
    const named = (p: CommunityPersonView, i: number) => (p.me === true ? c.you : p.name ?? c.unnamedPerson(i + 1));
    // The same number for the same person wherever they are listed.
    const labelOf = (p: CommunityPersonView) => named(p, Math.max(0, people.findIndex((x) => x.account === p.account)));
    return (
      <>
        <Text as="h3" size="md" weight="bold"><bdi>{current.name}</bdi></Text>
        {!onHold ? null : (
          <>
            <Text as="p" role="status" weight="bold">{c.onHold}</Text>
            <Text as="p" size="sm" tone="secondary">{current.mine ? c.onHoldPick : c.onHoldWait}</Text>
            <ul className="om-group-links">
              {(current.choices ?? []).map((v) => (
                <li key={v.id} className="om-group-settings__row">
                  <Text as="p" weight="bold"><bdi>{c.version(labelOf(v.by))}</bdi></Text>
                  <Text as="p" size="sm"><bdi>{v.name}</bdi></Text>
                  <Text as="p" size="sm" tone="secondary">{c.versionAdmins(v.admins.map(labelOf).join(", "))}</Text>
                  <Text as="p" size="sm" tone="secondary">{v.groups.length === 0 ? c.noGroups : c.versionGroups(v.groups.join(", "))}</Text>
                  <Button variant="secondary" disabled={busy} aria-label={c.keepVersionLabel(labelOf(v.by))} onClick={() => { setAsk({ keep: v.id, label: labelOf(v.by) }); }}>{c.keepVersion}</Button>
                </li>
              ))}
            </ul>
          </>
        )}
        {!current.mine || onHold ? null : renaming === null ? <Button variant="quiet" disabled={busy} onClick={() => { setRenaming(current.name); }}>{c.rename}</Button> : (
          <form aria-label={c.rename} className="om-request__confirm" onSubmit={(e) => {
            e.preventDefault();
            if (renaming.trim() !== "") void run("group-community-rename", { spaceId: current.id, name: renaming }).then((ok) => { if (ok !== null) setRenaming(null); });
          }}>
            <label className="om-group-form__field">
              <span>{c.name}</span>
              <input className="om-group-form__input" value={renaming} maxLength={64} onChange={(e) => { setRenaming(e.target.value); }} />
            </label>
            <Button variant="secondary" onClick={() => { setRenaming(null); }}>{c.keep}</Button>
            <Button variant="primary" type="submit" disabled={busy || renaming.trim() === ""}>{c.saveName}</Button>
          </form>
        )}
        <ul className="om-group-links">
          {current.groups.map((g) => (
            <li key={g.conversationId} className="om-group-settings__row">
              <Text as="p" weight="bold"><bdi>{g.name}</bdi></Text>
              {g.announcements ? <Text as="p" size="sm" tone="secondary">{c.announcements}</Text> : null}
              {g.joined ? <Text as="p" size="sm" tone="secondary">{c.joined}</Text>
                : <JoinGroup services={services} copy={copy} group={g} asked={asked.has(g.conversationId)} busy={busy} onAsk={(link) => {
                    void run("group-link-join", { text: link }).then((ok) => { if (ok !== null) setAsked(new Set([...asked, g.conversationId])); });
                  }} />}
              {current.mine ? <Button variant="quiet" disabled={busy} aria-label={c.removeLabel(g.name)} onClick={() => { setAsk(g); }}>{c.remove}</Button> : null}
            </li>
          ))}
        </ul>
        {people.length === 0 ? null : (
          <>
            <Text as="h4" size="sm" weight="bold">{c.people}</Text>
            <ul className="om-group-links">
              {people.map((p, i) => {
                const label = named(p, i);
                const press = (step?: Person["step"]) => { setAlsoGroups(false); setAsk({ account: p.account, label, ...(step === undefined ? {} : { step }) }); };
                return (
                  <li key={p.account} className="om-group-settings__row">
                    <Text as="p"><bdi>{label}</bdi></Text>
                    {p.admin === true ? <Text as="p" size="sm" tone="secondary">{c.admin}</Text> : null}
                    {p.removed ? <>
                      <Text as="p" size="sm" tone="secondary">{c.removed}</Text>
                      {onHold ? null : <Button variant="quiet" disabled={busy} aria-label={c.addBackLabel(label)} onClick={() => { void run("group-community-add-back", { spaceId: current.id, account: p.account }); }}>{c.addBack}</Button>}
                    </> : p.removable === false && p.me !== true ? null : p.me === true ? (admins < 2 ? null : <Button variant="quiet" disabled={busy} onClick={() => { press("stepDown"); }}>{c.stepDown}</Button>) : <>
                      {p.admin === true ? <Button variant="quiet" disabled={busy} aria-label={c.dropAdminLabel(label)} onClick={() => { press("unadmin"); }}>{c.dropAdmin}</Button>
                        : onHold ? null : <Button variant="quiet" disabled={busy} aria-label={c.makeAdminLabel(label)} onClick={() => { press("admin"); }}>{c.makeAdmin}</Button>}
                      <Button variant="quiet" disabled={busy} aria-label={c.removeLabel(label)} onClick={() => { press(); }}>{c.remove}</Button>
                    </>}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {confirm ?? (current.mine
          ? <Text as="p" size="sm" tone="secondary">{c.addMore}</Text>
          : <><Button variant="quiet" disabled={busy} onClick={() => { setAsk("quit"); }}>{c.leave}</Button>{takeOut}</>)}
        {said}
      </>
    );
  }
  // Part of a community this person is not in: only its members are sent the list of its groups.
  if (detail.community !== undefined) {
    return (
      <>
        <Text as="h3" size="md" weight="bold"><bdi>{detail.community.name}</bdi></Text>
        {detail.community.asked === true ? <Text as="p" role="status">{c.joinAsked}</Text> : (
          <>
            <Text as="p" size="sm" tone="secondary">{c.joinNote}</Text>
            <Button variant="primary" disabled={busy} onClick={() => { void run("group-community-join", { conversationId }); }}>{c.join}</Button>
          </>
        )}
        {confirm ?? takeOut}
        {said}
      </>
    );
  }
  if (!mayPut) return <Text as="p">{c.none}</Text>;
  const mine = all.filter((x) => x.mine && x.onHold !== true);
  return (
    <>
      <Text as="p" size="sm" tone="secondary">{c.intro}</Text>
      {announce}
      {mine.length === 0 ? null : (
        <ul className="om-group-navs">
          {mine.map((x) => <li key={x.id}><Button variant="secondary" disabled={busy} onClick={() => { void add(x.id); }}>{c.addTo(x.name)}</Button></li>)}
        </ul>
      )}
      <form aria-label={c.create} className="om-request__confirm" onSubmit={(e) => { e.preventDefault(); if (name.trim() !== "") void create(); }}>
        <label className="om-group-form__field">
          <span>{c.name}</span>
          <input className="om-group-form__input" value={name} maxLength={64} onChange={(e) => { setName(e.target.value); }} />
        </label>
        <Button variant="primary" type="submit" disabled={busy || name.trim() === ""}>{c.create}</Button>
      </form>
      {said}
    </>
  );
}
