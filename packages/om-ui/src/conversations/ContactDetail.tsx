import { useId, useState } from "react";
import type { ConversationSummary } from "@om/platform-api";
import { useOperation } from "../devices/operation";
import { PatternAvatar } from "../groups/PatternAvatar";
import { SecurityNoticeBanner } from "../shell/theme/SecurityNoticeBanner";
import { Sheet } from "../shell/layout/Sheet";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import type { MuteControl } from "./mute";
import { MuteRow } from "./MuteRow";
import type { ArchiveControl } from "./archive";
import { ClearChatRow } from "./ClearChatRow";
import { DeleteContactRow } from "./DeleteContactRow";
import { ArchiveRow } from "./ArchiveRow";
import type { OrganizeControl } from "./organize";
import { OrganizeRow } from "./OrganizeRow";
import { DisappearingRow } from "./DisappearingRow";
import { ShareContactRow } from "./ContactCard";
import { NearbyRow } from "./NearbyRow";
import { TypingSettings } from "./TypingSettings";
import type { ConversationServices } from "./services";
import { shownName } from "./shownName";

export interface ContactDetailProps {
  readonly services: ConversationServices;
  readonly summary: ConversationSummary;
  readonly ownAccount?: string | undefined;
  readonly copy: ConversationCopy["contact"];
  /** Sharing this contact's card (ADR-0401). */
  readonly cardCopy?: ConversationCopy["contactCard"] | undefined;
  readonly onClose: () => void;
  /** Mute this chat on this device (ADR-0311); without it nothing is offered. */
  readonly mute?: MuteControl | undefined;
  /** Archive this chat on this device (ADR-0316); without it nothing is offered. */
  readonly archive?: ArchiveControl | undefined;
  /** Pin and mark unread on this device (ADR-0384), and what leaves the chat after marking it unread. */
  readonly organize?: OrganizeControl | undefined;
  readonly onMarkedUnread?: (() => void) | undefined;
  /** Start picking several messages in the chat behind this sheet. */
  readonly selectLabel?: string | undefined;
  readonly onSelectMessages?: (() => void) | undefined;
  readonly onChatCleared?: (() => void) | undefined;
  /** The contact was deleted (ADR-0476): the chat behind this sheet is gone. */
  readonly onContactDeleted?: (() => void) | undefined;
  /** Words for "Clear chat"; without them it is not offered. */
  readonly changeCopy?: ConversationCopy["change"] | undefined;
}

const ACCOUNT_ID = /^[0-9a-f]{64}$/u;

export function ContactDetail({ services, summary, ownAccount, copy, cardCopy, onClose, mute, archive, organize, onMarkedUnread, changeCopy, selectLabel, onSelectMessages, onChatCleared, onContactDeleted }: ContactDetailProps) {
  const op = useOperation(services);
  const [text, setText] = useState(summary.nickname ?? "");
  const [said, setSaid] = useState<"saved" | "cleared" | null>(null);
  const inputId = useId();
  const hintId = useId();
  const name = shownName(summary);
  const dirty = text.trim() !== (summary.nickname ?? "");
  const peer = summary.peerAccount;
  const canVerify = summary.relationship === "active" && ownAccount !== undefined && peer !== undefined && ACCOUNT_ID.test(ownAccount) && ACCOUNT_ID.test(peer);

  const save = async (value: string): Promise<void> => {
    setSaid(null);
    const id = await op.run("set-contact-nickname", { conversationId: summary.id, nickname: value });
    if (id !== null) setSaid(value.trim() === "" ? "cleared" : "saved");
    if (value.trim() === "") setText("");
  };
  const outcome = op.state.phase === "observing" ? op.state.outcome : null;
  const status = op.state.phase === "failed" ? copy.failed : outcome?.kind === "Rejected" ? copy.invalid : outcome?.kind === "Committed" && said !== null ? copy[said] : "";

  return (
    <Sheet title={copy.title(name)} closeLabel={copy.close} onClose={onClose}>
      <div className="om-contact">
        <div className="om-contact__id">
          <PatternAvatar seed={summary.peerAccount ?? summary.id} size="lg" />
          <div>
            <Text as="p" size="lg" weight="bold"><bdi>{name}</bdi></Text>
            <Text as="p" size="sm" tone="secondary" data-original-name="true">{copy.theirName}: <bdi>{summary.displayName}</bdi></Text>
          </div>
        </div>
        {/* Who has an agent in this chat is said on the reserved surface: themes and plugins cannot hide it (ADR-0421). */}
        {summary.agents?.theirs === undefined ? null : <SecurityNoticeBanner reasonCode="agent_theirs" label={(summary.agents.theirs === "read" ? copy.agents.theirs : summary.agents.theirs === "send" ? copy.agents.theirsSends : copy.agents.theirsWrites)(name)} />}
        {summary.agents?.yours === undefined ? null : <SecurityNoticeBanner reasonCode="agent_yours" label={summary.agents.yours === "read" ? copy.agents.yours : summary.agents.yours === "send" ? copy.agents.yoursSends : copy.agents.yoursWrites} />}
        <form className="om-contact__form" onSubmit={(e) => { e.preventDefault(); if (dirty && !op.locked) void save(text); }}>
          <label htmlFor={inputId}><Text as="span" weight="bold">{copy.nicknameLabel}</Text></label>
          <input id={inputId} type="text" maxLength={64} autoComplete="off" spellCheck={false} value={text} aria-describedby={hintId} placeholder={copy.nicknamePlaceholder} onChange={(e) => { setText(e.target.value); setSaid(null); }} />
          <Text as="p" size="sm" tone="secondary" id={hintId}>{copy.nicknameHint}</Text>
          <div className="om-contact__actions">
            <Button type="submit" variant="primary" disabled={op.locked || !dirty}>{copy.save}</Button>
            {summary.nickname === undefined ? null : <Button variant="secondary" disabled={op.locked} onClick={() => { void save(""); }}>{copy.clear}</Button>}
          </div>
          <p className="om-settings__status" role={status === copy.invalid || status === copy.failed ? "alert" : "status"}>{status}</p>
        </form>
        {summary.disappearAfterS === undefined ? null : <DisappearingRow services={services} summary={summary} seconds={summary.disappearAfterS} copy={copy.disappearing} />}
        {summary.shareableContact === true && cardCopy !== undefined ? <ShareContactRow services={services} summary={summary} copy={cardCopy} /> : null}
        {mute === undefined ? null : <MuteRow mute={mute} copy={copy.mute} />}
        {organize === undefined ? null : <OrganizeRow organize={organize} copy={copy.organize} onMarkedUnread={() => { onClose(); onMarkedUnread?.(); }} />}
        {archive === undefined ? null : <ArchiveRow archive={archive} copy={copy.archive} />}
        {onSelectMessages === undefined ? null : <div className="om-contact__actions"><Button onClick={onSelectMessages}>{selectLabel}</Button></div>}
        {changeCopy === undefined ? null : <ClearChatRow services={services} conversationId={summary.id} copy={changeCopy} onCleared={onChatCleared} />}
        {summary.allowCalls === undefined ? null : <AllowCalls services={services} summary={summary} allowed={summary.allowCalls} copy={copy} />}
        {services.nearby === undefined ? null : <NearbyRow service={services.nearby} conversationId={summary.id} copy={copy.nearby} />}
        {services.typing === undefined ? null : <TypingSettings service={services.typing} copy={copy.typing} />}
        {services.reportForm === undefined ? null : (
          <div className="om-contact__report">
            <a href={services.reportForm} target="_blank" rel="noopener noreferrer">{copy.report}</a>
            <Text as="p" size="sm" tone="secondary">{copy.reportHint}</Text>
          </div>
        )}
        {summary.relationship !== "restored" || summary.blocked === true ? <BlockRow key={String(summary.blocked === true)} services={services} summary={summary} copy={copy.block} /> : null}
        {summary.blocked === true ? null : <DeleteContactRow services={services} conversationId={summary.id} copy={copy.remove} onDeleted={onContactDeleted} />}
        {canVerify ? <AccountCheck key={`${ownAccount}:${peer}`} own={ownAccount} peer={peer} copy={copy.verification} /> : null}
      </div>
    </Sheet>
  );
}

/** Block or unblock an established contact (ADR-0319). Blocking asks once and Core issues the confirmation; unblocking is reversible, so it does not ask. */
export function BlockRow({ services, summary, copy, bare = false, onCancel }: {
  /** The row menu already chose to block: the question is up from the start, and keeping the chat closes it. */
  readonly onCancel?: (() => void) | undefined;
  /** Only the button and its question, where the words around it already say why. */
  readonly bare?: boolean;
  readonly services: ConversationServices;
  readonly summary: ConversationSummary;
  readonly copy: ConversationCopy["contact"]["block"];
}) {
  const op = useOperation(services);
  const [asking, setAsking] = useState(onCancel !== undefined);
  const blocked = summary.blocked === true;
  const failed = op.state.phase === "failed" || (op.state.phase === "observing" && op.state.outcome?.kind === "Rejected");
  return (
    <section className="om-contact__block" aria-labelledby={bare ? undefined : "om-contact-block-h"}>
      {bare ? null : (
        <>
          <Text as="h3" size="md" weight="bold" id="om-contact-block-h">{copy.heading}</Text>
          {blocked ? <Text as="p" role="status">{copy.blockedNow}</Text> : null}
          <Text as="p" size="sm" tone="secondary">{blocked ? copy.unblockHint : copy.hint}</Text>
        </>
      )}
      {asking && !blocked ? (
        <div role="group" aria-label={copy.prompt} className="om-contact__actions">
          <Text as="p">{copy.prompt}</Text>
          <Button variant="primary" onClick={() => { setAsking(false); onCancel?.(); }}>{copy.cancel}</Button>
          <Button variant="danger" disabled={op.locked} onClick={() => { setAsking(false); void op.run("block-person", { personId: summary.personId, scope: "local" }); }}>{copy.confirm}</Button>
        </div>
      ) : (
        <div className="om-contact__actions">
          {blocked
            ? <Button disabled={op.locked} onClick={() => { void op.run("unblock-person", { personId: summary.personId }); }}>{copy.unblock}</Button>
            : <Button variant="quiet" disabled={op.locked} onClick={() => { setAsking(true); }}>{copy.block}</Button>}
        </div>
      )}
      {failed ? <p className="om-settings__status" role="alert">{copy.failed}</p> : null}
    </section>
  );
}

function AllowCalls({ services, summary, allowed, copy }: {
  readonly services: ConversationServices;
  readonly summary: ConversationSummary;
  readonly allowed: boolean;
  readonly copy: ConversationCopy["contact"];
}) {
  const op = useOperation(services);
  const failed = op.state.phase === "failed" || (op.state.phase === "observing" && op.state.outcome?.kind === "Rejected");
  return (
    <div>
      <label className="om-contact__calls">
        <input type="checkbox" role="switch" checked={allowed} disabled={op.locked} onChange={(event) => {
          void op.run("set-contact-allow-calls", { conversationId: summary.id, allowed: event.target.checked });
        }} />
        {" "}{copy.allowCalls}
      </label>
      {failed ? <p className="om-settings__status" role="alert">{copy.allowCallsFailed}</p> : null}
    </div>
  );
}

function AccountCheck({ own, peer, copy }: { readonly own: string; readonly peer: string; readonly copy: ConversationCopy["contact"]["verification"] }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="om-contact__verification">
      <Button variant="quiet" aria-expanded={open} aria-controls={panelId} onClick={() => { setOpen(!open); }}>{copy.open}</Button>
      <div id={panelId} hidden={!open}>
        {open ? <AccountComparison own={own} peer={peer} copy={copy} /> : null}
      </div>
    </div>
  );
}

function AccountComparison({ own, peer, copy }: { readonly own: string; readonly peer: string; readonly copy: ConversationCopy["contact"]["verification"] }) {
  const [input, setInput] = useState("");
  const [result, setResult] = useState<"invalid" | "match" | "mismatch" | null>(null);
  const inputId = useId();
  const hintId = useId();
  return (
    <form className="om-contact__form" noValidate onSubmit={(e) => {
      e.preventDefault();
      const entered = input.trim();
      if (!/^[0-9a-fA-F]{64}$/u.test(entered)) { setResult("invalid"); return; }
      setResult(entered.toLowerCase() === peer ? "match" : "mismatch");
    }}>
      <Text as="p" size="sm" id={hintId}>{copy.hint}</Text>
      <dl>
        <dt>{copy.theirAccount}</dt><dd><code dir="ltr">{peer}</code></dd>
        <dt>{copy.ownAccount}</dt><dd><code dir="ltr">{own}</code></dd>
      </dl>
      <label htmlFor={inputId}>{copy.input}</label>
      <input id={inputId} dir="ltr" type="text" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby={hintId} aria-invalid={result === "invalid"} value={input}
        onChange={(e) => { setInput(e.target.value); setResult(null); }} />
      <div className="om-contact__actions"><Button type="submit">{copy.check}</Button></div>
      <p role="status">{result === null ? "" : copy[result]}</p>
    </form>
  );
}
