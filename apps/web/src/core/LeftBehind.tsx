// After a profile was deleted (ADR-0377 decision 3): what is still there, and "Remove my Beacon too". Shown until the person is done with
// it, also when they come back from the Cloudflare sign-in. It says "removed" only after the account no longer lists the Beacon.
import { useEffect, useRef, useState } from "react";
import { Button, FocusHeading, InfoMore, OnboardingFrame, Text } from "@om/ui";
import { leftBehindCopy as c, onboardingCopy } from "../copy/en";
import { unfinishedLines } from "./ClosingProfile";
import { relayAddress } from "./cloudflareInstall";
import type { BeaconUse, Leaving, LeftBehind as Left, RemovalOutcome } from "./leaving";

type Failure = Extract<RemovalOutcome, { kind: "failed" }>;
type State =
  | { readonly k: "ask" }
  | { readonly k: "confirm" }
  | { readonly k: "working"; readonly what: "opening" | "removing" }
  | { readonly k: "failed"; readonly why: Failure }
  /** The person is done with the offer (or there was none): what is left and how to remove it. */
  | { readonly k: "summary"; readonly revokeFailed?: boolean };

export function LeftBehind({ leaving, left: first, onDone }: { readonly leaving: Leaving; readonly left: Left; readonly onDone: () => void }) {
  const [left, setLeft] = useState(first);
  const [removal] = useState(() => (left.whose === "mine" && left.othersHere === 0 && left.removed !== true ? leaving.removal?.(left.baseUrl) : undefined));
  const [state, setState] = useState<State>(() => (removal === undefined ? { k: "summary" } : removal.isReturn() ? { k: "working", what: "removing" } : removal.startPending() ? { k: "working", what: "opening" } : { k: "ask" }));
  /** `undefined`: still asking. */
  const [use, setUse] = useState<BeaconUse | undefined>();
  const ran = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const failed = (reason: Failure["reason"]): void => { if (mounted.current) setState({ k: "failed", why: { kind: "failed", reason, revokeFailed: false } }); };
  const start = (): void => {
    if (removal === undefined) return;
    setState({ k: "working", what: "opening" });
    removal.start().then((ok) => { if (!ok) failed("start"); }, () => { failed("start"); });
  };
  useEffect(() => {
    if (ran.current || removal === undefined) return;
    ran.current = true;
    void leaving.look().then((u) => { if (mounted.current) setUse(u ?? { whose: "mine", guests: null, devices: null }); });
    if (removal.isReturn()) {
      removal.finish(() => undefined).then((o) => {
        if (!mounted.current) return;
        if (o.kind === "removed") { setLeft((l) => ({ ...l, removed: true })); setState({ k: "summary", revokeFailed: o.revokeFailed }); } else setState({ k: "failed", why: o });
      }, () => { failed("unknown"); });
    } else if (removal.startPending()) start();
  }, [removal, leaving]);

  const gone = left.removed === true;
  const name = relayAddress(left.baseUrl)?.scriptName;
  const mine = left.whose === "mine";
  // With the Beacon gone, whatever was still on it is gone too.
  const lines = [
    ...(left.copyHere ? [c.left.copyHere] : []),
    ...(left.untold ? [c.left.untold] : []),
    ...(left.friendUntold ? [c.left.friend] : []),
    ...(gone ? [] : unfinishedLines(left)),
    ...(gone || left.whose === "friend" ? [] : [left.othersHere > 0 ? c.left.beaconInUse(left.baseUrl) : mine ? c.left.beacon(left.baseUrl) : c.left.shared(left.baseUrl)]),
    ...left.backups.map((b) => c.left.backup(b)),
  ];
  const byHand = left.backups.length > 0 || (!gone && left.whose !== "friend" && left.othersHere === 0);
  const guests = use === undefined ? c.checking : use.whose !== "mine" || use.guests === null ? c.guestsUnknown : use.guests > 0 ? c.guests(use.guests) : c.nobody;
  const heading = state.k === "confirm" ? c.confirm.heading : gone ? c.removedHeading : c.heading;

  return (
    <OnboardingFrame copy={onboardingCopy.frame} stepKey={`left-${state.k}`}>
      <section className="om-onb__step" aria-labelledby="om-left-h">
        <FocusHeading id="om-left-h">{heading}</FocusHeading>
        {state.k === "ask" ? (
          <>
            {[...(left.copyHere ? [c.left.copyHere] : []), ...(left.untold ? [c.left.untold] : []), ...unfinishedLines(left)].map((l) => <Text as="p" key={l}>{l}</Text>)}
            <Text as="p">{c.still}</Text>
            <Text as="p" role="status">{guests}</Text>
            <div className="om-onb__actions">
              <Button variant="danger" disabled={use === undefined} onClick={() => { setState({ k: "confirm" }); }}>{c.remove}</Button>
              <Button variant="quiet" onClick={() => { setState({ k: "summary" }); }}>{c.keep}</Button>
            </div>
          </>
        ) : null}
        {state.k === "confirm" ? (
          <>
            <InfoMore line={c.confirm.body} more={removal?.asksForCalls === true ? [...c.confirm.more, c.confirm.calls] : c.confirm.more} label={c.confirm.info} />
            <Text as="p">{guests}</Text>
            {left.devices.ended > 0 ? <Text as="p">{c.confirm.devices}</Text> : null}
            <div className="om-onb__actions">
              <Button variant="danger" onClick={start}>{c.confirm.yes}</Button>
              <Button variant="quiet" onClick={() => { setState({ k: "ask" }); }}>{c.confirm.no}</Button>
            </div>
          </>
        ) : null}
        {state.k === "working" ? <Text as="p" role="status">{state.what === "opening" ? c.opening : c.removing}</Text> : null}
        {state.k === "failed" ? (
          <>
            <Text as="p" role="alert">{c.failed[state.why.reason]}</Text>
            {state.why.detail === undefined ? null : <details className="om-onb__details"><summary>{c.details}</summary><Text as="p" size="sm" tone="secondary" translate="no" className="om-onb__details-text">{state.why.detail}</Text></details>}
            {state.why.revokeFailed ? <Text as="p" role="note">{onboardingCopy.relay.cloudflare.signIn.revokeFailed}</Text> : null}
            <div className="om-onb__actions">
              <Button variant="primary" onClick={start}>{c.again}</Button>
              <Button variant="quiet" onClick={() => { setState({ k: "summary" }); }}>{c.stop}</Button>
            </div>
          </>
        ) : null}
        {state.k === "summary" ? (
          <>
            {lines.length === 0 ? <Text as="p" role="status">{c.nothing}</Text> : (
              <>
                <Text as="h3" size="md" weight="bold">{c.leftHeading}</Text>
                <ul className="om-settings__facts">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
              </>
            )}
            {byHand ? <InfoMore line={c.byHand} more={c.byHandSteps(gone ? undefined : name)} label={c.byHandInfo} /> : null}
            {state.revokeFailed === true ? <Text as="p" role="note">{onboardingCopy.relay.cloudflare.signIn.revokeFailed}</Text> : null}
            <div className="om-onb__actions">
              <Button variant="primary" onClick={() => { leaving.clear(); onDone(); }}>{c.done}</Button>
              {removal !== undefined && !gone ? <Button variant="quiet" onClick={() => { setState({ k: "ask" }); }}>{c.back}</Button> : null}
            </div>
          </>
        ) : null}
      </section>
    </OnboardingFrame>
  );
}
