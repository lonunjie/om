import { useState } from "react";
import type { GroupDetailView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import { PatternAvatar } from "./PatternAvatar";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import type { PersonRow } from "./GroupMembers";
import { runGroupAction } from "./services";
import "./groups.css";

type Pending = { readonly kind: "leave" } | { readonly kind: "takeover" } | { readonly kind: "successor"; readonly account: string; readonly name: string } | null;

/** Leaving: asked first, and the last owner chooses who takes over before that (ADR-0367). */
export function GroupLeave({ services, copy, detail, rows, onChanged, onLeft }: {
  readonly services: ConversationServices; readonly copy: GroupsCopy; readonly detail: GroupDetailView; readonly rows: readonly PersonRow[];
  readonly onChanged: () => void; readonly onLeft: () => void;
}) {
  const c = copy.members;
  const group = detail.summary.name;
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const successors = rows.filter(({ p }) => p.status === "member" && !p.you);
  const askToLeave = (): void => { setPending({ kind: detail.leaveNeedsSuccessor === true ? "takeover" : "leave" }); };
  const run = async (actionId: string, params: Readonly<Record<string, unknown>>, after: () => void): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, actionId, { conversationId: detail.summary.conversationId, ...params });
    setBusy(false);
    setPending(null);
    if (r.ok) after(); else setProblem(copy.refused(r.refused));
  };
  return (
    <div className="om-group-members">
      {pending?.kind === "takeover" ? (
        <div role="group" aria-label={c.takeOver} className="om-request__confirm">
          <Text as="h3" size="md" weight="bold">{c.takeOver}</Text>
          <Text as="p" size="sm" tone="secondary">{c.takeOverNote}</Text>
          <ul className="om-group-members__candidates">
            {successors.map(({ p, text, seed }) => (
              <li key={p.account}>
                <Button variant="secondary" disabled={busy} onClick={() => { setPending({ kind: "successor", account: p.account, name: text }); }}>
                  {seed === null ? null : <PatternAvatar seed={seed} />}
                  <bdi>{text}</bdi>
                </Button>
              </li>
            ))}
          </ul>
          <Button variant="primary" onClick={() => { setPending(null); }}>{c.leaveStay}</Button>
        </div>
      ) : null}
      {pending?.kind === "successor" ? (
        <div role="group" aria-label={c.takeOverAsk(pending.name)} className="om-request__confirm">
          <Text as="p">{c.takeOverAsk(pending.name)}</Text>
          <Text as="p" size="sm" tone="secondary">{c.takeOverAskNote}</Text>
          <Button variant="secondary" onClick={() => { setPending(null); }}>{c.cancel}</Button>
          <Button variant="primary" disabled={busy} onClick={() => { void run("group-room-setting", { setting: { successor: { account: pending.account } } }, () => { onChanged(); setPending({ kind: "leave" }); }); }}>{c.takeOverConfirm}</Button>
        </div>
      ) : null}
      {pending?.kind === "leave" ? (
        <div role="group" aria-label={c.leaveAsk(group)} className="om-request__confirm">
          <Text as="p">{c.leaveAsk(group)}</Text>
          <Text as="p" size="sm" tone="secondary">{c.leaveNote}</Text>
          <Button variant="primary" onClick={() => { setPending(null); }}>{c.leaveStay}</Button>
          <Button variant="danger" disabled={busy} onClick={() => { void run("group-leave", {}, onLeft); }}>{c.leaveConfirm}</Button>
        </div>
      ) : pending === null ? <Button variant="danger" disabled={busy} onClick={askToLeave}>{c.leave}</Button> : null}
      {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
    </div>
  );
}
