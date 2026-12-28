// SPDX-License-Identifier: MPL-2.0
// The group's community page (ADR-0415): which community it is part of and that community's groups, or, for an admin, how to
// put it into one. Core decides what each person may do; this page offers only what the views say.
import { useState } from "react";
import type { CommunityGroupView, CommunityView, GroupDetailView, GroupLinkPreview } from "@om/platform-api";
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

/** Someone in a community, as its maker's list shows them. */
type Person = { readonly account: string; readonly label: string };

export function CommunityPage({ services, copy, detail, onChanged }: CommunityPageProps) {
  const c = copy.community;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [announcements, setAnnouncements] = useState(false);
  const [ask, setAsk] = useState<"quit" | "takeOut" | CommunityGroupView | Person | null>(null);
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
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
  const question = ask === null ? "" : ask === "quit" ? c.leaveAsk : ask === "takeOut" ? c.takeOutAsk : c.removeAsk("account" in ask ? ask.label : ask.name);
  const confirm = ask === null ? null : (
    <div role="group" aria-label={question} className="om-request__confirm">
      <Text as="p">{question}</Text>
      <Text as="p" size="sm" tone="secondary">{ask === "quit" ? c.quitNote : ask !== "takeOut" && "account" in ask ? c.removePersonNote : c.removeNote}</Text>
      <Button variant="secondary" onClick={() => { setAsk(null); }}>{c.keep}</Button>
      <Button variant="danger" disabled={busy} onClick={() => {
        const done = ask === "quit" ? run("group-community-quit", { spaceId: detail.community?.id ?? "" })
          : ask === "takeOut" ? run("group-community-leave", { conversationId })
          : "account" in ask ? run("group-community-remove-member", { spaceId: current?.id ?? "", account: ask.account })
          : run("group-community-remove", { spaceId: current?.id ?? "", conversationId: ask.conversationId });
        void done.then((ok) => { if (ok !== null) setAsk(null); });
      }}>{ask === "quit" ? c.leave : ask === "takeOut" ? c.takeOut : c.remove}</Button>
    </div>
  );
  const takeOut = mayPut ? <Button variant="quiet" disabled={busy} onClick={() => { setAsk("takeOut"); }}>{c.takeOut}</Button> : null;

  if (current !== undefined) {
    return (
      <>
        <Text as="h3" size="md" weight="bold"><bdi>{current.name}</bdi></Text>
        {!current.mine ? null : renaming === null ? <Button variant="quiet" disabled={busy} onClick={() => { setRenaming(current.name); }}>{c.rename}</Button> : (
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
        {current.people === undefined || current.people.length === 0 ? null : (
          <>
            <Text as="h4" size="sm" weight="bold">{c.people}</Text>
            <ul className="om-group-links">
              {current.people.map((p, i) => {
                const label = p.name ?? c.unnamedPerson(i + 1);
                return (
                  <li key={p.account} className="om-group-settings__row">
                    <Text as="p"><bdi>{label}</bdi></Text>
                    {p.removed ? <>
                      <Text as="p" size="sm" tone="secondary">{c.removed}</Text>
                      <Button variant="quiet" disabled={busy} aria-label={c.addBackLabel(label)} onClick={() => { void run("group-community-add-back", { spaceId: current.id, account: p.account }); }}>{c.addBack}</Button>
                    </> : <Button variant="quiet" disabled={busy} aria-label={c.removeLabel(label)} onClick={() => { setAsk({ account: p.account, label }); }}>{c.remove}</Button>}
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
  const mine = all.filter((x) => x.mine);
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
