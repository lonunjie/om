// SPDX-License-Identifier: MPL-2.0
// The communities this person made or is in, each with its groups (ADR-0415). It is reached from the chat list and only shows
// when there is one. A group they are in opens; for the others it offers what the group's page offers. Changing a community
// stays on a group's Community page.
import { useState } from "react";
import type { CommunityView, GroupId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import { JoinGroup } from "./CommunityPage";
import type { GroupsCopy } from "./copy";
import { runGroupAction } from "./services";
import "../conversations/conversations.css";
import "./groups.css";

export interface CommunityListProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly communities: readonly CommunityView[];
  readonly onOpen: (group: GroupId) => void;
  readonly onBack: () => void;
  readonly backLabel: string;
}

export function CommunityList({ services, copy, communities, onOpen, onBack, backLabel }: CommunityListProps) {
  const c = copy.community;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const ask = async (group: GroupId, link: string) => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, "group-link-join", { text: link });
    setBusy(false);
    if (r.ok) setAsked((was) => new Set([...was, group])); else setProblem(copy.refused(r.refused));
  };
  return (
    <section className="om-conv-archived om-communities" aria-labelledby="om-communities-h">
      <div className="om-page om-conv-archived__head">
        <Button variant="quiet" onClick={onBack}>{backLabel}</Button>
        <Text as="h1" size="md" weight="bold" id="om-communities-h">{c.list}</Text>
      </div>
      {problem === null ? null : <div className="om-page"><p role="alert" className="om-group-form__problem">{problem}</p></div>}
      {communities.length === 0 ? <div className="om-page"><Text as="p" tone="secondary">{c.listNone}</Text></div> : communities.map((x) => (
        <div key={x.id} className="om-page">
          <Text as="h2" size="md" weight="bold"><bdi>{x.name}</bdi></Text>
          <ul className="om-group-links">
            {x.groups.map((g) => (
              <li key={g.conversationId} className="om-group-settings__row">
                {g.joined ? (
                  <button type="button" className="om-status-row__open" onClick={() => { onOpen(g.conversationId); }}>
                    <span className="om-status-row__title"><bdi>{g.name}</bdi></span>
                    {g.announcements ? <Text as="span" size="sm" tone="secondary">{c.announcements}</Text> : null}
                  </button>
                ) : (
                  <>
                    <Text as="p" weight="bold"><bdi>{g.name}</bdi></Text>
                    {g.announcements ? <Text as="p" size="sm" tone="secondary">{c.announcements}</Text> : null}
                    <JoinGroup services={services} copy={copy} group={g} asked={asked.has(g.conversationId)} busy={busy} onAsk={(link) => { void ask(g.conversationId, link); }} />
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
