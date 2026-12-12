import { useEffect, useRef, useState } from "react";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import "../devices/devices.css";
import type { HomeCopy } from "./copy";
import type { MediaChoiceResult, MediaChoiceServices, MediaChoiceState } from "./services";

export interface MediaAllowanceProps {
  readonly media: MediaChoiceServices;
  readonly copy: HomeCopy["media"];
}

type Read = { readonly k: "loading" } | { readonly k: "failed" } | { readonly k: "ok"; readonly state: MediaChoiceState };
type Saving = "none" | "saving" | "saved" | "failed";

const gb = (bytes: number): string => (Math.round(bytes / 100_000_000) / 10).toLocaleString("en", { maximumFractionDigits: 1 });
const whole = /^\d{1,5}$/;

/**
 * Settings > Message delivery: what happens to calls once the delivery service's free monthly allowance is used up (ADR-0304 rule 4).
 * Only the person who set the service up sees it (the host offers `media` only with that device's setup secret). Ending large calls is the
 * default; paying is billed to the account that runs the service and stops at the whole-dollar limit typed here.
 */
export function MediaAllowance({ media, copy }: MediaAllowanceProps) {
  const [read, setRead] = useState<Read>({ k: "loading" });
  const [hidden, setHidden] = useState(false);
  const [choice, setChoice] = useState<"end" | "pay">("end");
  const [limit, setLimit] = useState("");
  const [saving, setSaving] = useState<Saving>("none");
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const take = (r: MediaChoiceResult): boolean => {
    if (!live.current) return false;
    if (r.kind === "unavailable") { setHidden(true); return false; }
    if (r.kind === "failed") return false;
    setRead({ k: "ok", state: r.state });
    setChoice(r.state.pastAllowance);
    setLimit(r.state.pastAllowance === "pay" ? String(r.state.monthlyLimitUsd) : "");
    return true;
  };
  const load = (): void => {
    setRead({ k: "loading" });
    media.read().then((r) => { if (!take(r) && live.current && r.kind === "failed") setRead({ k: "failed" }); }, () => { if (live.current) setRead({ k: "failed" }); });
  };
  // Read once per services object.
  useEffect(() => { load(); }, [media]);

  if (hidden) return null;

  const amount = whole.test(limit) ? Number(limit) : NaN;
  const limitOk = Number.isInteger(amount) && amount >= 1 && amount <= media.maxUsd;
  const current = read.k === "ok" ? read.state : undefined;
  const unchanged = current !== undefined && current.pastAllowance === choice && (choice === "end" || current.monthlyLimitUsd === amount);
  const canSave = current !== undefined && saving !== "saving" && !unchanged && (choice === "end" || limitOk);

  const save = (): void => {
    if (!canSave) return;
    setSaving("saving");
    media.save(choice === "end" ? { pastAllowance: "end", monthlyLimitUsd: 0 } : { pastAllowance: "pay", monthlyLimitUsd: amount }).then(
      (r) => { if (live.current) setSaving(take(r) ? "saved" : "failed"); },
      () => { if (live.current) setSaving("failed"); },
    );
  };
  const pick = (v: "end" | "pay"): void => { setChoice(v); setSaving("none"); };

  return (
    <section className="om-settings__group om-home__media" aria-labelledby="om-home-media-h">
      <Text as="h2" size="lg" weight="bold" id="om-home-media-h">{copy.heading}</Text>
      <Text as="p">{copy.intro}</Text>
      {read.k === "loading" ? <Text as="p" role="status">{copy.loading}</Text> : null}
      {read.k === "failed" ? (
        <div className="om-settings__step">
          <Text as="p" role="alert">{copy.readFailed}</Text>
          <div className="om-settings__actions"><Button onClick={load}>{copy.retry}</Button></div>
        </div>
      ) : null}
      {current === undefined ? null : (
        <form className="om-settings__form" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <Text as="p" role="status">{copy.used(gb(current.usedBytes), gb(current.budgetBytes))} {copy.resets(current.resetsAt)}</Text>
          <fieldset className="om-settings__radios">
            <legend>{copy.choiceLabel}</legend>
            <label className="om-settings__radio">
              <input type="radio" name="om-home-media" value="end" checked={choice === "end"} onChange={() => { pick("end"); }} aria-describedby="om-home-media-end" />
              <span className="om-settings__radio-text"><span>{copy.end}</span><Text as="span" size="sm" tone="secondary" id="om-home-media-end">{copy.endHint}</Text></span>
            </label>
            <label className="om-settings__radio">
              <input type="radio" name="om-home-media" value="pay" checked={choice === "pay"} onChange={() => { pick("pay"); }} aria-describedby="om-home-media-pay" />
              <span className="om-settings__radio-text"><span>{copy.pay}</span><Text as="span" size="sm" tone="secondary" id="om-home-media-pay">{copy.payHint(media.gbPerUsd)}</Text></span>
            </label>
          </fieldset>
          {choice === "pay" ? (
            <div className="om-settings__field">
              <label htmlFor="om-home-media-limit-input">{copy.limitLabel}</label>
              <input
                id="om-home-media-limit-input" type="text" inputMode="numeric" className="om-settings__input" value={limit} autoComplete="off"
                aria-invalid={limit !== "" && !limitOk} aria-describedby="om-home-media-limit"
                onChange={(e) => { setLimit(e.target.value.trim()); setSaving("none"); }}
              />
              <Text as="span" size="sm" tone="secondary" id="om-home-media-limit">{limit !== "" && !limitOk ? copy.limitInvalid(media.maxUsd) : copy.limitHint(media.maxUsd)}</Text>
            </div>
          ) : null}
          <div className="om-settings__actions">
            <Button type="submit" variant="primary" disabled={!canSave}>{saving === "saving" ? copy.saving : copy.save}</Button>
          </div>
          {saving === "saved" ? <Text as="p" role="status">{copy.saved}</Text> : null}
          {saving === "failed" ? <Text as="p" role="alert">{copy.saveFailed}</Text> : null}
        </form>
      )}
    </section>
  );
}
