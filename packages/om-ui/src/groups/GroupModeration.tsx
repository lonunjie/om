import { useEffect, useId, useState } from "react";
import type { GroupDetailView, GroupLimit, GroupMemberView, GroupRoomSetting } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { runGroupAction } from "./services";
import "./groups.css";

// Pause, limits, block and slow mode (ADR-0371). Core says what a person may do (`canPause` and so on); a control it does not allow
// is not here. Pause and limits end by an admin's device, not by a clock, so every end is said as "about".

/** The ends offered for a pause or a limit, in seconds. */
export const UNTIL_CHOICES = [3_600, 86_400, 604_800] as const;
export const SLOW_MODE_CHOICES = [10, 30, 60, 300, 900, 3_600] as const;
export const GROUP_LIMITS: readonly GroupLimit[] = ["post", "upload", "react", "links"];
const MAX_AHEAD_MS = 366 * 86_400_000;

/** Whether, and how, this member is paused or limited, as everyone in the group may see it. */
export function moderationLines(copy: GroupsCopy, p: GroupMemberView): readonly string[] {
  const m = copy.moderation;
  const out: string[] = [];
  if (p.pausedUntil != null) out.push(m.pausedUntil(m.about(p.pausedUntil * 1000)));
  if ((p.limits?.length ?? 0) > 0) out.push(m.limited((p.limits ?? []).map((l) => m.limit[l]), p.limitsUntil == null ? null : m.about(p.limitsUntil * 1000)));
  return out;
}

/** A local date and time as a `datetime-local` value. */
const localValue = (ms: number): string => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

type Length = string;
/** How long: one of the offered lengths, a time of the person's own, or (for limits) until somebody lifts it. Seconds, or null for no end. */
function UntilPicker({ copy, lifted, value, custom, onValue, onCustom, now }: {
  readonly copy: GroupsCopy; readonly lifted: boolean; readonly value: Length; readonly custom: string; readonly onValue: (v: Length) => void; readonly onCustom: (v: string) => void; readonly now: () => number;
}) {
  const m = copy.moderation;
  const id = useId();
  return (
    <>
      <label className="om-group-form__field" htmlFor={id}>
        <span>{m.length}</span>
        <select id={id} className="om-group-form__input" value={value} onChange={(e) => { onValue(e.target.value); }}>
          {lifted ? <option value="0">{m.untilLifted}</option> : null}
          {UNTIL_CHOICES.map((s) => <option key={s} value={String(s)}>{m.span(s)}</option>)}
          <option value="custom">{m.custom}</option>
        </select>
      </label>
      {value !== "custom" ? null : (
        <label className="om-group-form__field">
          <span>{m.customLabel}</span>
          <input type="datetime-local" className="om-group-form__input" value={custom} min={localValue(now())} max={localValue(now() + MAX_AHEAD_MS)} onChange={(e) => { onCustom(e.target.value); }} />
        </label>
      )}
    </>
  );
}
/** The end chosen in seconds; null for no end; undefined when the time typed is not ahead. */
function endOf(value: Length, custom: string, now: number): number | null | undefined {
  if (value === "0") return null;
  const ms = value === "custom" ? new Date(custom).getTime() : now + Number(value) * 1000;
  return Number.isFinite(ms) && ms > now && ms <= now + MAX_AHEAD_MS ? Math.floor(ms / 1000) : undefined;
}

export function PauseForm({ copy, account, name, busy, onCancel, onSave, now = Date.now }: {
  readonly copy: GroupsCopy; readonly account: string; readonly name: string; readonly busy: boolean;
  readonly onCancel: () => void; readonly onSave: (setting: GroupRoomSetting) => void; readonly now?: () => number;
}) {
  const m = copy.moderation;
  const [value, setValue] = useState<Length>(String(UNTIL_CHOICES[0]));
  const [custom, setCustom] = useState("");
  const until = endOf(value, custom, now());
  return (
    <div role="group" aria-label={m.pauseAsk(name)} tabIndex={-1} className="om-request__confirm">
      <Text as="p">{m.pauseAsk(name)}</Text>
      <UntilPicker copy={copy} lifted={false} value={value} custom={custom} onValue={setValue} onCustom={setCustom} now={now} />
      <Text as="p" size="sm" tone="secondary">{m.pauseNote}</Text>
      <Text as="p" size="sm" tone="secondary">{m.everyoneSees}</Text>
      <Button variant="secondary" onClick={onCancel}>{copy.members.cancel}</Button>
      <Button variant="danger" disabled={busy || until == null} onClick={() => { if (until != null) onSave({ timeout: { account, until: endOf(value, custom, now()) ?? until } }); }}>{m.pause}</Button>
    </div>
  );
}

export function LimitsForm({ copy, person, name, busy, onCancel, onSave, now = Date.now }: {
  readonly copy: GroupsCopy; readonly person: GroupMemberView; readonly name: string; readonly busy: boolean;
  readonly onCancel: () => void; readonly onSave: (setting: GroupRoomSetting) => void; readonly now?: () => number;
}) {
  const m = copy.moderation;
  const held = person.limits ?? [];
  const [limits, setLimits] = useState<readonly GroupLimit[]>(held);
  // Limits that already end some time start from that end: saving another one must not make them last until lifted.
  const [ends] = useState(() => (person.limitsUntil != null && person.limitsUntil * 1000 > now() ? person.limitsUntil : null));
  const heldText = ends === null ? "" : localValue(ends * 1000);
  const [value, setValue] = useState<Length>(ends === null ? "0" : "custom");
  const [custom, setCustom] = useState(heldText);
  const until = limits.length === 0 ? null : ends !== null && value === "custom" && custom === heldText ? ends : endOf(value, custom, now());
  return (
    <div role="group" aria-label={m.limitsAsk(name)} tabIndex={-1} className="om-request__confirm">
      <Text as="p">{m.limitsAsk(name)}</Text>
      <fieldset className="om-group-form__people">
        <legend>{m.limitsLegend}</legend>
        {GROUP_LIMITS.map((l) => (
          <label key={l} className="om-group-form__person">
            <input type="checkbox" checked={limits.includes(l)} onChange={(e) => { setLimits(e.target.checked ? GROUP_LIMITS.filter((x) => x === l || limits.includes(x)) : limits.filter((x) => x !== l)); }} />
            <span>{m.cannot[l]}</span>
          </label>
        ))}
      </fieldset>
      {limits.length === 0 ? null : <UntilPicker copy={copy} lifted value={value} custom={custom} onValue={setValue} onCustom={setCustom} now={now} />}
      {limits.includes("links") ? <Text as="p" size="sm" tone="secondary">{m.linksNote}</Text> : null}
      <Text as="p" size="sm" tone="secondary">{m.everyoneSees}</Text>
      <Button variant="secondary" onClick={onCancel}>{copy.members.cancel}</Button>
      <Button variant="primary" disabled={busy || until === undefined || (limits.length === 0 && held.length === 0)}
        onClick={() => { onSave({ limits: { account: person.account, limits, ...(until == null ? {} : { until }) } }); }}>{m.saveLimits}</Button>
    </div>
  );
}

/** Slow mode and the list of blocked people, on the group's Safety page. Nothing is shown that Core does not report. */
export function ModerationSettings({ services, copy, detail, label, onChanged }: {
  readonly services: ConversationServices; readonly copy: GroupsCopy; readonly detail: GroupDetailView;
  /** The name of an account as the lists show it. */
  readonly label: (account: string) => string; readonly onChanged: () => void;
}) {
  const m = copy.moderation;
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (setting: GroupRoomSetting): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, "group-room-setting", { conversationId: detail.summary.conversationId, setting });
    setBusy(false);
    if (r.ok) onChanged(); else setProblem(copy.refused(r.refused));
  };
  const slow = detail.slowMode ?? null;
  const choices = slow === null || (SLOW_MODE_CHOICES as readonly number[]).includes(slow) ? SLOW_MODE_CHOICES : [...SLOW_MODE_CHOICES, slow].sort((a, b) => a - b);
  const blocked = detail.blocked ?? [];
  return (
    <>
      {detail.canSlowMode !== true && slow === null ? null : (
        <section className="om-group-settings__row" aria-label={m.slowTitle}>
          <Text as="h3" size="md" weight="bold">{m.slowTitle}</Text>
          <Text as="p">{slow === null ? m.slowOff : m.slowOn(slow)}</Text>
          {detail.canSlowMode !== true ? null : (
            <>
              <label htmlFor={id}>{m.slowLabel}</label>{" "}
              <select id={id} value={String(slow ?? 0)} aria-busy={busy} onChange={(e) => { if (busy) return; const s = Number(e.target.value); void run({ slow_mode: s === 0 ? null : s }); }}>
                <option value="0">{m.off}</option>
                {choices.map((s) => <option key={s} value={String(s)}>{m.span(s)}</option>)}
              </select>
            </>
          )}
        </section>
      )}
      {blocked.length === 0 ? null : (
        <section aria-label={m.blockedHeading}>
          <Text as="h3" size="md" weight="bold">{m.blockedHeading}</Text>
          <ul className="om-group-members__list">
            {blocked.map((b) => {
              const name = b.display ?? label(b.account);
              return (
                <li key={b.account} className="om-group-members__row">
                  <span className="om-group-members__who">
                    <bdi className="om-group-members__name">{name}</bdi>
                    {b.until === null ? null : <span className="om-group-members__sub">{m.until(m.about(b.until * 1000))}</span>}
                  </span>
                  {b.canUnblock ? <Button variant="secondary" disabled={busy} aria-label={m.unblockLabel(name)} onClick={() => { void run({ ban: { account: b.account, banned: false } }); }}>{m.unblock}</Button> : null}
                </li>
              );
            })}
          </ul>
          <Text as="p" size="sm" tone="secondary">{m.everyoneSees}</Text>
        </section>
      )}
      {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
    </>
  );
}

/** Seconds left before this person may send again, counting down; 0 when they may. */
export function useSecondsLeft(nextMs: number | null | undefined): number {
  const [, setTick] = useState(0);
  const left = nextMs == null ? 0 : Math.max(0, Math.ceil((nextMs - Date.now()) / 1000));
  useEffect(() => {
    if (left === 0) return;
    const t = setTimeout(() => { setTick((n) => n + 1); }, 1000);
    return () => { clearTimeout(t); };
  });
  return left;
}
