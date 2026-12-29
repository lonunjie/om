import { useId, useState } from "react";
import { isTerminalOutcome, type ContactCardView, type ConversationId, type ConversationSummary, type MessageId } from "@om/platform-api";
import { useLiveQuery, useOperation, type SettingsServices } from "../devices/operation";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import { InfoMore } from "../shell/primitives/InfoMore";
import type { ContactCardCopy } from "./copy";
import { useConversationList } from "./hooks";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";
import { requestCollision } from "./nameCues";
import { shownName } from "./shownName";

/** A contact card someone sent (ADR-0401): the subject's own name for themselves, and Connect where it can be used. Nothing is sent until the person presses it. */
export function ContactCard({ services, conversationId, messageId, card, copy }: {
  readonly services: ConversationServices;
  readonly conversationId: ConversationId;
  readonly messageId: MessageId;
  readonly card: ContactCardView;
  readonly copy: ContactCardCopy;
}) {
  const op = useOperation(services);
  const failed = op.state.phase === "failed" || (op.state.phase === "observing" && op.state.outcome?.kind === "Rejected");
  // A card's name is its subject's own claim: say when a contact already shows that name or one that looks like it
  // (IDENTIFIER_SPOOFING, first-contact surfaces), before anything is sent.
  const list = useConversationList(services);
  const alike = card.state === "connect" && list.status === "ready" && requestCollision(messageId, card.name, list.value.map((c) => ({ id: c.id, name: shownName(c) }))) !== null;
  return (
    <div className="om-contact-card" role="group" aria-label={copy.heading(card.name)}>
      <Text as="p" size="sm" tone="secondary">{copy.title}</Text>
      <Text as="p" weight="bold"><bdi>{card.name}</bdi></Text>
      {card.state === "connect" ? (
        <>
          <Text as="p" size="sm" tone="secondary">{copy.unchecked}</Text>
          {alike ? <Text as="p" size="sm" data-samename="true">{copy.sameName}</Text> : null}
          {card.introduces === true ? <Text as="p" size="sm" tone="secondary"><bdi>{copy.introduces(card.name)}</bdi></Text> : null}
          <Button variant="secondary" disabled={op.locked} onClick={() => { void op.run("connect-contact-card", { conversationId, messageId }); }}>{copy.connect}</Button>
        </>
      ) : card.state === "shared" ? null : <Text as="p" size="sm">{copy[card.state]}</Text>}
      {failed ? <p className="om-settings__status" role="alert">{copy.failed}</p> : null}
    </div>
  );
}

/** "Share contact" on a contact's page, shown only when they let their card be shared: pick the chat it goes to. */
export function ShareContactRow({ services, summary, copy }: {
  readonly services: ConversationServices;
  readonly summary: ConversationSummary;
  readonly copy: ContactCardCopy;
}) {
  const list = useConversationList(services);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  // Off each time: naming yourself to them is a choice made for this share (ADR-0435).
  const [introduce, setIntroduce] = useState(false);
  const targets = list.status === "ready" ? list.value.filter((c) => c.id !== summary.id && c.relationship === "active" && c.blocked !== true) : [];
  const send = (to: ConversationId, name: string): void => {
    const r = resolveIntent(services, "share-contact", { personId: summary.personId, scope: "full", conversationId: to, introduce });
    if (r.status !== "intent") { setSaid(copy.shareFailed); return; }
    setBusy(true);
    const done = (line: string): void => { setBusy(false); setOpen(false); setSaid(line); };
    services.client.dispatch(r.intent).then((h) => firstOutcome(services, h.operationId)).then(
      (o) => { done(o.kind === "Rejected" ? copy.shareFailed : copy.sent(name)); },
      () => { done(copy.shareFailed); },
    );
  };
  return (
    <div>
      <Button variant="quiet" aria-expanded={open} onClick={() => { setSaid(""); setIntroduce(false); setOpen(!open); }}>{copy.share}</Button>
      {open ? (
        <div role="group" aria-label={copy.shareTo} aria-busy={busy}>
          <label className="om-contact__calls">
            <input type="checkbox" role="switch" checked={introduce} disabled={busy} onChange={(e) => { setIntroduce(e.target.checked); }} />
            {" "}<Text as="span">{copy.introduce(shownName(summary))}</Text>
          </label>
          <Text as="p">{copy.shareTo}</Text>
          {targets.length === 0 ? <Text as="p" size="sm" tone="secondary">{copy.none}</Text> : null}
          <ul className="om-forward__list">
            {targets.map((c) => <li key={c.id}><Button variant="quiet" disabled={busy} aria-label={copy.to(shownName(c))} onClick={() => { send(c.id, shownName(c)); }}>{shownName(c)}</Button></li>)}
          </ul>
        </div>
      ) : null}
      <p className="om-settings__status" role="status">{said}</p>
    </div>
  );
}

/** The switch that lets contacts share this person's card (ADR-0401), off until turned on. It shows what Core holds, never the tap. */
export function ContactSharingSetting({ services, copy }: { readonly services: SettingsServices; readonly copy: ContactCardCopy["setting"] }) {
  const live = useLiveQuery(services, { kind: "GetContactSharing", ctx: services.ctx }, "contact-sharing");
  const op = useOperation(services);
  const hint = useId();
  if (live.status === "loading") return null;
  const value = live.status === "failed" ? null : live.value.value;
  const outcome = op.state.phase === "observing" ? op.state.outcome : null;
  const failed = value === null || op.state.phase === "failed" || (outcome !== null && outcome.kind !== "Committed" && isTerminalOutcome(outcome));
  return (
    <section className="om-link-setting" aria-label={copy.heading}>
      <Text as="h3" size="md" weight="bold">{copy.heading}</Text>
      <label className="om-contact__calls">
        <input type="checkbox" role="switch" checked={value?.enabled === true} disabled={value === null || op.locked} aria-describedby={hint}
          onChange={(e) => { void op.run("set-contact-sharing", { enabled: e.target.checked }); }} />
        {" "}<Text as="span" weight="bold">{copy.label}</Text>
      </label>
      <div id={hint}><InfoMore line={copy.hint} label={copy.moreLabel} more={copy.more} /></div>
      {failed ? <p className="om-settings__status" role="alert">{copy.failed}</p> : null}
    </section>
  );
}
