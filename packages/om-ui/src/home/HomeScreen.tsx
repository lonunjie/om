import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import "../devices/devices.css";
import type { HomeCopy } from "./copy";
import { describeProbe as describe } from "./describe";
import { MediaAllowance } from "./MediaAllowance";
import { MoreServices } from "./MoreServices";
import type { HomeProbeResult, HomeSettingsServices } from "./services";

export interface HomeScreenProps {
  readonly services: HomeSettingsServices;
  readonly copy: HomeCopy;
  /** How often the in-memory list of lost mailboxes is re-read. */
  readonly refreshMs?: number;
  /** What a delivery service is and what it can and cannot see, shown under the current service (the host supplies the Core-backed facts). */
  readonly facts?: ReactNode;
  /** Puts text on the clipboard (the host knows how); `false` when it could not. Without it the setup value for a backup is shown to select by hand. */
  readonly copyText?: (text: string) => Promise<boolean>;
  /** False when the host shows `MoreServices` elsewhere, for example in its Settings page's "More" fold (ADR-UIUX-0019). Default true. */
  readonly showMore?: boolean;
  /** What there is to do or watch now (repair, update, today's free use), shown right under the state line. */
  readonly actions?: ReactNode;
  /** Changes when something was done to the Beacon (an update, a repair): it is asked again, so the old answer never stays. */
  readonly probeKey?: number;
}

type Checked = { readonly k: "idle" } | { readonly k: "checking" } | { readonly k: "done"; readonly result: HomeProbeResult };
type Saved = "none" | "chosen" | "cleared" | "failed";

/** An unhealthy Home cannot take messages now, so it is never offered for saving; a degraded or unknown one is, with its state shown. */
const savable = (r: HomeProbeResult): r is Extract<HomeProbeResult, { kind: "ok" }> => r.kind === "ok" && r.health !== "unhealthy";

/**
 * Settings > Your Beacon. On top: one line saying how it is, and what there is to do. Everything else (what it is, its address,
 * its facts, choosing another) waits behind one heading (ADR-UIUX-0019), open while no Beacon is set.
 * To choose one, the user types an address, the host asks that address who it is, and only then can it be chosen. A choice takes effect on reconnect, and there is deliberately no way to arrive here pre-filled from a link.
 */
export function HomeScreen({ services, copy, refreshMs = 4000, facts, copyText, showMore = true, actions, probeKey = 0 }: HomeScreenProps) {
  const { current } = services;
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<Checked>({ k: "idle" });
  const [saved, setSaved] = useState<Saved>("none");
  const [showAddress, setShowAddress] = useState(false);
  const [now, setNow] = useState<Checked>(current.baseUrl === undefined ? { k: "idle" } : { k: "checking" });
  const [lost, setLost] = useState<readonly string[]>(() => services.lostMailboxes());
  const ticket = useRef(0);

  // While the one in use cannot be reached, it is asked again by itself, and the line says so as soon as it answers.
  const down = now.k === "done" && (now.result.kind === "unreachable" || now.result.kind === "failing");
  useEffect(() => {
    if (!down || current.baseUrl === undefined) return;
    let live = true;
    const t = setInterval(() => { services.probe(current.baseUrl as string).then((r) => { if (live) setNow({ k: "done", result: r }); }, () => undefined); }, refreshMs * 4);
    return () => { live = false; clearInterval(t); };
  }, [down, services, current.baseUrl, refreshMs]);

  // Ask the Home in use how it is doing, so a Home that has become unreachable or degraded is visible here.
  useEffect(() => {
    if (current.baseUrl === undefined) return;
    let live = true;
    setNow({ k: "checking" });
    services.probe(current.baseUrl).then((r) => { if (live) setNow({ k: "done", result: r }); }, () => { if (live) setNow({ k: "done", result: { kind: "unreachable" } }); });
    return () => { live = false; };
  }, [services, current.baseUrl, probeKey]);

  useEffect(() => {
    const read = (): void => { setLost((prev) => { const next = services.lostMailboxes(); return prev.length === next.length && prev.every((p, i) => p === next[i]) ? prev : next; }); };
    read();
    const t = setInterval(read, refreshMs);
    return () => { clearInterval(t); };
  }, [services, refreshMs]);

  const check = (): void => {
    const mine = ++ticket.current;
    setSaved("none");
    setChecked({ k: "checking" });
    services.probe(text).then(
      (result) => { if (ticket.current === mine) setChecked({ k: "done", result }); },
      () => { if (ticket.current === mine) setChecked({ k: "done", result: { kind: "unreachable" } }); },
    );
  };
  const edit = (value: string): void => { ticket.current++; setText(value); setChecked({ k: "idle" }); setSaved("none"); };
  const choose = (baseUrl: string): void => {
    void services.save(baseUrl).then((ok) => { setSaved(ok ? "chosen" : "failed"); }, () => { setSaved("failed"); });
  };
  const forget = (): void => {
    void services.clear().then((ok) => { setSaved(ok ? "cleared" : "failed"); }, () => { setSaved("failed"); });
  };

  const result = checked.k === "done" ? checked.result : undefined;
  const same = result?.kind === "ok" && result.baseUrl === current.baseUrl;
  // With a backup in the list the two single-service controls below would drop or replace more than the person sees; moving is done in Advanced.
  const several = (services.more?.services.length ?? 0) > 1;
  const nowText = now.k === "done" ? describe(copy, now.result) : undefined;
  const said = result === undefined ? undefined : describe(copy, result);

  const state = current.baseUrl === undefined ? { text: copy.none, problem: false }
    : now.k !== "done" ? { text: copy.checkingCurrent, problem: false }
    : now.result.kind === "ok" && now.result.health === "healthy" ? { text: copy.working, problem: false }
    : down ? { text: copy.unreachableNow, problem: true }
    : describe(copy, now.result);

  return (
    <section className="om-settings om-home" aria-labelledby="om-home-h">
      <Text as="p" size="lg" weight="bold" className="om-home__state" role={state.problem ? "alert" : "status"} data-problem={state.problem ? "true" : undefined}>{state.text}</Text>

      {actions}

      {lost.length === 0 ? null : (
        <section className="om-settings__group" aria-labelledby="om-home-lost-h" data-problem="true">
          <Text as="h2" size="lg" weight="bold" id="om-home-lost-h">{copy.lost.heading}</Text>
          <Text as="p">{copy.lost.body(lost.length)}</Text>
          <ul className="om-settings__list">
            {lost.map((m) => <li key={m}>{copy.lost.item(m.slice(0, 8))}</li>)}
          </ul>
        </section>
      )}

      <details className="om-settings-more om-home__about" open={current.baseUrl === undefined ? true : undefined}>
        <summary className="om-settings-more__summary"><Text as="h1" size="md" weight="bold" id="om-home-h">{copy.heading}</Text><Icon name="chevron" size={20} /></summary>
        <Text as="p" tone="secondary">{copy.intro}</Text>

        {current.baseUrl === undefined ? null : (
          <section className="om-settings__group" aria-labelledby="om-home-now-h">
            <Text as="h2" size="md" weight="bold" id="om-home-now-h">{copy.currentHeading}</Text>
            <div className="om-home__address">
              <Button variant="quiet" className="om-home__address-toggle" aria-expanded={showAddress} aria-controls="om-home-address" onClick={() => { setShowAddress((v) => !v); }}>{showAddress ? copy.hideAddress : copy.showAddress}</Button>
              <Text as="p" id="om-home-address" hidden={!showAddress} className="om-settings__name">{copy.address(current.baseUrl)}</Text>
            </div>
            <Text as="p" size="sm" tone="secondary">{current.source === "chosen" ? copy.source.chosen : copy.source.default}</Text>
            {nowText === undefined || state.problem ? null : <Text as="p" size="sm" tone="secondary">{nowText.text}</Text>}
            {current.source === "chosen" && !several ? (
              <div className="om-settings__actions">
                <Button onClick={forget}>{current.hasDefault ? copy.useDefault : copy.disconnect}</Button>
              </div>
            ) : null}
          </section>
        )}

        {facts === undefined ? null : <div className="om-settings__group om-home__facts">{facts}</div>}

        {/* Most people never change their Beacon: the form waits behind its own heading (open while none is set). */}
        {several ? null : <details className="om-settings-more om-home__change" open={current.baseUrl === undefined ? true : undefined}>
          <summary className="om-settings-more__summary"><Text as="h2" size="md" weight="bold" id="om-home-change-h">{copy.changeHeading}</Text><Icon name="chevron" size={20} /></summary>
          <Text as="p">{copy.changeBody}</Text>
          <form className="om-settings__form" onSubmit={(e) => { e.preventDefault(); check(); }}>
            <label className="om-settings__field">
              <span>{copy.urlLabel}</span>
              <input
                type="text" className="om-settings__input" value={text} aria-describedby="om-home-url-hint" inputMode="url"
                autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
                onChange={(e) => { edit(e.target.value); }}
              />
            </label>
            <Text as="p" size="sm" tone="secondary" id="om-home-url-hint">{copy.urlHint}</Text>
            <div className="om-settings__actions">
              <Button type="submit" variant="primary" disabled={checked.k === "checking" || text.trim() === ""}>{copy.check}</Button>
            </div>
          </form>

          {checked.k === "checking" ? <Text as="p" role="status">{copy.checking}</Text> : null}
          {result === undefined || said === undefined ? null : (
            <div className="om-settings__step">
              <Text as="p" role={said.problem ? "alert" : "status"} data-problem={said.problem ? "true" : undefined}>{said.text}</Text>
              {same ? <Text as="p">{copy.alreadyUsing}</Text> : null}
              {savable(result) && !same && saved === "none" ? (
                <>
                  {current.baseUrl === undefined ? null : <Text as="p" className="om-devices__warning">{copy.changeWarning}</Text>}
                  <div className="om-settings__actions">
                    <Button variant="primary" onClick={() => { choose(result.baseUrl); }}>{result.health === "healthy" ? copy.useThis : copy.useAnyway}</Button>
                  </div>
                </>
              ) : null}
            </div>
          )}
        </details>}
      </details>

      {services.media === undefined ? null : <MediaAllowance media={services.media} copy={copy.media} />}

      {services.more === undefined || !showMore ? null : <MoreServices services={services} more={services.more} copy={copy} {...(copyText === undefined ? {} : { copyText })} />}

      {saved === "failed" ? <Text as="p" role="alert">{copy.saveFailed}</Text> : null}
      {saved === "chosen" || saved === "cleared" ? (
        <div className="om-settings__step">
          <Text as="p" role="status">{saved === "chosen" ? copy.saved : copy.cleared}</Text>
          <div className="om-settings__actions"><Button variant="primary" onClick={services.reconnect}>{copy.reconnect}</Button></div>
        </div>
      ) : null}
    </section>
  );
}
