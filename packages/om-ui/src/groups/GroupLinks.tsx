import { useId, useState } from "react";
import type { GroupDetailView, GroupLinkView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { runGroupAction, type GroupSharing } from "./services";
import "./groups.css";

// The group's links (ADR-0373). Core says what a person may do (`canMakeLink`, `canEnd`, `canHelp`) and gives the text only on a device
// that can answer it, once its delivery service has it: until then there is nothing to copy, and the screen says so.

/** The ends offered for a link, in seconds. */
export const LINK_LASTS = [86_400, 604_800, 2_592_000, 31_536_000] as const;
const MAX_AHEAD_MS = 366 * 86_400_000;

/** A local date and time as a `datetime-local` value. */
const localValue = (ms: number): string => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

interface Props {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly detail: GroupDetailView;
  /** The name of an account as the lists show it. */
  readonly label: (account: string) => string;
  readonly isYou: (account: string) => boolean;
  readonly sharing?: GroupSharing | undefined;
  readonly onChanged: () => void;
  readonly now?: () => number;
}

export function GroupLinks({ services, copy, detail, label, isYou, sharing, onChanged, now = Date.now }: Props) {
  const c = copy.links;
  const [making, setMaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const links = detail.links ?? [];
  const run = async (actionId: string, params: Readonly<Record<string, unknown>>): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, actionId, { conversationId: detail.summary.conversationId, ...params });
    setBusy(false);
    if (r.ok) onChanged(); else setProblem(copy.refused(r.refused));
    return r.ok;
  };
  return (
    <>
      <Text as="p" size="sm" tone="secondary">{c.intro}</Text>
      {links.length === 0 ? <Text as="p">{c.none}</Text> : (
        <ul className="om-group-links">
          {links.map((l) => <LinkRow key={l.joinRef} copy={copy} link={l} label={label} isYou={isYou} sharing={sharing} busy={busy} group={detail.summary.name} run={run} />)}
        </ul>
      )}
      {detail.canMakeLink !== true ? null : making ? (
        <MakeForm copy={copy} detail={detail} busy={busy} now={now} onCancel={() => { setMaking(false); }}
          onMake={(params) => { void run("group-link-create", params).then((ok) => { if (ok) setMaking(false); }); }} />
      ) : <Button variant="primary" onClick={() => { setProblem(null); setMaking(true); }}><Icon name="link" size={20} />{c.make}</Button>}
      {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
    </>
  );
}

function LinkRow({ copy, link, label, isYou, sharing, busy, group, run }: {
  readonly copy: GroupsCopy; readonly link: GroupLinkView; readonly label: (account: string) => string; readonly isYou: (account: string) => boolean;
  readonly sharing?: GroupSharing | undefined; readonly busy: boolean; readonly group: string;
  readonly run: (actionId: string, params: Readonly<Record<string, unknown>>) => Promise<boolean>;
}) {
  const c = copy.links;
  const [ask, setAsk] = useState<"end" | "help" | null>(null);
  const [qr, setQr] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  // The link lets people in, so it is not written out; only when it cannot be copied, to select by hand.
  const [showLink, setShowLink] = useState(false);
  const copied = (ok: boolean): void => { setShowLink(!ok); setSaid(ok ? c.copied : c.copyFailed); };
  const answering = link.mine || link.answeredBy.some(isYou);
  const url = link.text === null ? null : sharing?.linkFor(link.text) ?? link.text;
  const share = sharing?.share;
  return (
    <li className="om-group-settings__row">
      <Text as="p" weight="bold"><bdi>{c.by(link.mine ? null : link.issuerDisplay ?? label(link.issuer))}</bdi></Text>
      <Text as="p" size="sm" tone="secondary">{c.endsOn(link.expiresAt * 1000)}</Text>
      <Text as="p" size="sm" tone="secondary">{c.used(link.uses, link.maxUses)}</Text>
      {link.answeredBy.length === 0 ? null : <Text as="p" size="sm" tone="secondary"><bdi>{c.answeredBy(link.answeredBy.map((a) => (isYou(a) ? c.you : label(a))))}</bdi></Text>}
      {link.pending ? <Text as="p" role="status">{c.beingMade}</Text> : url === null ? <Text as="p" size="sm">{answering ? c.notReady : c.notHere}</Text> : (
        <>
          {sharing === undefined || showLink ? <code className="om-group-links__text" translate="no">{url}</code> : null}
          {sharing === undefined ? null : (
            <div className="om-request__actions" data-group-link={url}>
              <Button variant="secondary" onClick={() => { void sharing.copyText(url).then(copied, () => { copied(false); }); }}><Icon name="copy" size={20} />{c.copy}</Button>
              {share === undefined ? null : <Button variant="primary" onClick={() => { void share({ title: group, url }).then((r) => { if (r === "failed") setSaid(c.copyFailed); }, () => { setSaid(c.copyFailed); }); }}><Icon name="share" size={20} />{c.share}</Button>}
              <Button variant="quiet" aria-expanded={qr} onClick={() => { setQr(!qr); }}>{qr ? c.hideQr : c.showQr}</Button>
            </div>
          )}
          {!qr || sharing === undefined ? null : <figure className="om-onb__qr" aria-label={c.qr}>{sharing.renderQr(url)}</figure>}
        </>
      )}
      {said === null ? null : <Text as="p" role="status">{said}</Text>}
      {link.helpAsked ? <Text as="p" size="sm" role="status">{c.helpAsked}</Text> : null}
      {ask === null ? (
        <div className="om-request__actions">
          {link.canHelp && !link.helpAsked ? <Button variant="quiet" disabled={busy} onClick={() => { setAsk("help"); }}>{c.help}</Button> : null}
          {link.canEnd ? <Button variant="quiet" disabled={busy} onClick={() => { setAsk("end"); }}>{c.end}</Button> : null}
        </div>
      ) : (
        <div role="group" aria-label={ask === "end" ? c.endAsk : c.helpAsk} className="om-request__confirm">
          <Text as="p">{ask === "end" ? c.endAsk : c.helpAsk}</Text>
          <Text as="p" size="sm" tone="secondary">{ask === "end" ? c.endNote : c.helpNote}</Text>
          <Button variant="secondary" onClick={() => { setAsk(null); }}>{ask === "end" ? c.keep : copy.members.cancel}</Button>
          <Button variant={ask === "end" ? "danger" : "primary"} disabled={busy}
            onClick={() => { void run(ask === "end" ? "group-link-end" : "group-link-help", { joinRef: link.joinRef }).then((ok) => { if (ok) setAsk(null); }); }}>{ask === "end" ? c.end : c.help}</Button>
        </div>
      )}
    </li>
  );
}

function MakeForm({ copy, detail, busy, now, onCancel, onMake }: {
  readonly copy: GroupsCopy; readonly detail: GroupDetailView; readonly busy: boolean; readonly now: () => number;
  readonly onCancel: () => void; readonly onMake: (params: Readonly<Record<string, unknown>>) => void;
}) {
  const c = copy.links;
  const hint = useId();
  const [name, setName] = useState(() => detail.summary.name.slice(0, 64));
  const [lasts, setLasts] = useState<string>(String(LINK_LASTS[1]));
  const [custom, setCustom] = useState("");
  const [max, setMax] = useState("");
  const endsMs = lasts === "custom" ? new Date(custom).getTime() : now() + Number(lasts) * 1000;
  const endOk = Number.isFinite(endsMs) && endsMs > now() && endsMs <= now() + MAX_AHEAD_MS;
  const uses = max.trim() === "" ? null : Number(max);
  const usesOk = uses === null || (Number.isSafeInteger(uses) && uses > 0);
  const join = detail.protection.joinRule;
  return (
    <form aria-label={c.makeTitle} className="om-request__confirm" onSubmit={(e) => {
      e.preventDefault();
      if (name.trim() === "" || !endOk || !usesOk) return;
      onMake({ name, expires: Math.floor(endsMs / 1000), ...(uses === null ? {} : { maxUses: uses }) });
    }}>
      <label className="om-group-form__field">
        <span>{c.name}</span>
        <input className="om-group-form__input" value={name} maxLength={64} onChange={(e) => { setName(e.target.value); }} />
      </label>
      <label className="om-group-form__field">
        <span>{c.ends}</span>
        <select className="om-group-form__input" value={lasts} onChange={(e) => { setLasts(e.target.value); }}>
          {LINK_LASTS.map((s) => <option key={s} value={String(s)}>{c.lasting(s)}</option>)}
          <option value="custom">{c.custom}</option>
        </select>
      </label>
      {lasts !== "custom" ? null : (
        <label className="om-group-form__field">
          <span>{c.customLabel}</span>
          <input type="datetime-local" className="om-group-form__input" value={custom} min={localValue(now())} max={localValue(now() + MAX_AHEAD_MS)} onChange={(e) => { setCustom(e.target.value); }} />
        </label>
      )}
      <label className="om-group-form__field">
        <span>{c.maxUses}</span>
        <input type="number" inputMode="numeric" min={1} step={1} className="om-group-form__input" value={max} aria-describedby={hint} onChange={(e) => { setMax(e.target.value); }} />
      </label>
      <Text as="p" size="sm" tone="secondary" id={hint}>{c.maxUsesHint}</Text>
      {join === 1 ? <Text as="p" size="sm">{c.approvalNote}</Text> : join === 2 ? null : <Text as="p" size="sm">{c.openNote}</Text>}
      {(detail.links?.length ?? 0) > 0 ? null : <Text as="p" size="sm">{c.olderNote}</Text>}
      <Button variant="secondary" onClick={onCancel}>{copy.members.cancel}</Button>
      <Button variant="primary" type="submit" disabled={busy || name.trim() === "" || !endOk || !usesOk}>{c.create}</Button>
    </form>
  );
}
