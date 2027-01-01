import { useId, useState } from "react";
import type { GroupDetailView, GroupId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { groupApiOf, runGroupAction } from "./services";
import "./groups.css";

/** A bot's link, as `om-bot card` prints it (ADR-0446). Core reads it; this only says which box it belongs in. */
export const isBotLink = (text: string): boolean => /^om:bot\/[A-Za-z0-9_-]+$/.test(text.trim());

/**
 * Whether this group is a person's own chat with one bot (ADR-0468): this person alone, one service, no bridge, named as the bot
 * names itself. Read from the Room state alone, so every device of the person says the same and nothing new is stored or sent.
 * The moment anyone else is invited or joins, or the bot goes, it is an ordinary group again.
 */
export function isBotChat(services: ConversationServices, detail: GroupDetailView | null): boolean {
  if (detail === null || detail.people.length !== 1 || detail.people[0]?.you !== true) return false;
  const automated = detail.automated ?? [];
  const only = automated[0];
  if (automated.length !== 1 || only?.kind !== "service") return false;
  try {
    const views = groupApiOf(services)?.scope?.(services.ctx, detail.summary.conversationId) ?? [];
    return views.some((v) => v.object === "service" && v.id === only.id && v.name === detail.summary.name);
  } catch { return false; } // a stale context after a profile switch
}

export interface BotChatStartProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  /** A link the person already pasted or scanned. Nothing is fetched until they press Check. */
  readonly initialLink?: string;
  readonly onStarted: (conversationId: GroupId) => void;
}

/** Paste a bot's link, see whose it is and what chatting with it means, then start (ADR-0468). */
export function BotChatStart({ services, copy, initialLink = "", onStarted }: BotChatStartProps) {
  const b = copy.scope.bot;
  const inputId = useId();
  const hintId = useId();
  const [link, setLink] = useState(initialLink);
  const [card, setCard] = useState<{ readonly link: string; readonly name: string; readonly blob: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const check = async (e: { preventDefault: () => void }): Promise<void> => {
    e.preventDefault();
    const text = link.trim();
    const api = groupApiOf(services);
    if (busy || text === "") return;
    if (api?.botFromLink === undefined) { setProblem(copy.refused("groups_unavailable")); return; }
    setBusy(true);
    setProblem(null);
    const r = await api.botFromLink(services.ctx, text);
    setBusy(false);
    if (r.ok) setCard({ link: text, name: r.name, blob: r.blob }); else setProblem(copy.refused(r.refused));
  };
  const start = async (): Promise<void> => {
    if (busy || card === null) return;
    setBusy(true);
    setProblem(null);
    const made = await runGroupAction(services, "group-create-bot-chat", { name: card.name });
    const created = made.ok ? made.step.events.find((e) => e.kind === "created") : undefined;
    if (created === undefined) { setBusy(false); setProblem(copy.refused(made.ok ? "unavailable" : made.refused)); return; }
    const added = await runGroupAction(services, "group-add-bot", { conversationId: created.conversationId, link: card.link, blob: card.blob });
    // A chat the bot never got into is not kept: nobody else is in it, so leaving only forgets it.
    if (!added.ok) await runGroupAction(services, "group-leave", { conversationId: created.conversationId });
    setBusy(false);
    if (added.ok) onStarted(created.conversationId); else setProblem(copy.refused(added.refused));
  };
  return (
    <>
      {card === null ? (
        <form className="om-group-form" aria-label={b.chatStart} onSubmit={(e) => { void check(e); }}>
          <label className="om-group-form__field" htmlFor={inputId}>
            <span>{b.link}</span>
            <input id={inputId} type="text" className="om-group-form__input" value={link} maxLength={4096} autoComplete="off" spellCheck={false} aria-describedby={hintId} data-sheet-initial="" onChange={(e) => { setLink(e.target.value); setProblem(null); }} />
          </label>
          <Text as="p" size="sm" tone="secondary" id={hintId}>{b.linkHint}</Text>
          <Button type="submit" variant="secondary" disabled={busy || link.trim() === ""}>{b.check}</Button>
        </form>
      ) : (
        <div className="om-group-form" role="group" aria-label={b.chatConfirm(card.name)}>
          <Text as="p" weight="bold"><bdi>{b.chatConfirm(card.name)}</bdi></Text>
          <Text as="p" size="sm">{b.chatWarning}</Text>
          <span className="om-edit__actions">
            <Button variant="primary" disabled={busy} onClick={() => { void start(); }}>{b.chatYes}</Button>
            <Button variant="quiet" disabled={busy} onClick={() => { setCard(null); setProblem(null); }}>{b.cancel}</Button>
          </span>
        </div>
      )}
      {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
    </>
  );
}
