// The page from the moment a profile is closed until this device forgets it (ADR-0377 decision 3). It says which step runs, asks before it
// goes on without having told everyone, and before it wipes the keys that could still delete something. A closed profile that was not
// finished (a reload, a closed tab) opens here again, so it can always be finished.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, FocusHeading, OnboardingFrame, Text } from "@om/ui";
import { closingCopy as c, onboardingCopy } from "../copy/en";
import { clearUp, handOver, worthRetrying, type ClosePorts, type CloseStep } from "./closeProfile";
import type { Unfinished } from "./leaving";

export interface ClosingProfileProps {
  readonly ports: ClosePorts;
  /** Wipes this device's copy; the page is gone afterwards. */
  readonly onReady: (u: Unfinished) => Promise<void>;
}

type State =
  | { readonly k: "working"; readonly step: CloseStep | "wiping" }
  | { readonly k: "untold" }
  | { readonly k: "stuck"; readonly left: Unfinished }
  | { readonly k: "wipe_failed" };

/** What could not be cleared up, one line each. */
export function unfinishedLines(u: Omit<Unfinished, "untold">): readonly string[] {
  const { failed, unread, unsure } = u.devices;
  return [
    ...(u.channels === null ? [c.left.channelsUnknown] : u.channels > 0 ? [c.left.channels(u.channels)] : []),
    ...(failed > 0 ? [c.left.devices(failed)] : []),
    ...(unread ? [c.left.devicesUnknown] : []),
    ...(unsure > 0 ? [c.left.devicesUnsure(unsure)] : []),
    ...(u.mailboxes > 0 ? [c.left.mailboxes(u.mailboxes)] : []),
  ];
}

export function ClosingProfile({ ports, onReady }: ClosingProfileProps) {
  const [state, setState] = useState<State>({ k: "working", step: "telling" });
  const mounted = useRef(true);
  const ran = useRef(false);
  const untold = useRef(false);

  const show = (s: State): void => { if (mounted.current) setState(s); };
  const wipe = useCallback((left: Unfinished): void => {
    show({ k: "working", step: "wiping" });
    onReady(left).catch(() => { show({ k: "wipe_failed" }); });
  }, [onReady]);
  const clear = useCallback(async (): Promise<void> => {
    const left = { ...await clearUp(ports, (step) => { show({ k: "working", step }); }), untold: untold.current };
    if (worthRetrying(left)) show({ k: "stuck", left }); else wipe(left);
  }, [ports, wipe]);
  const tell = useCallback(async (): Promise<void> => {
    show({ k: "working", step: "telling" });
    if (await handOver(ports)) { untold.current = await ports.unconnected().then((n) => n > 0, () => true); await clear(); } else show({ k: "untold" });
  }, [ports, clear]);

  useEffect(() => {
    mounted.current = true;
    if (!ran.current) { ran.current = true; void tell(); }
    return () => { mounted.current = false; };
  }, [tell]);

  return (
    <OnboardingFrame copy={onboardingCopy.frame} stepKey={`closing-${state.k}`}>
      <section className="om-onb__step" aria-labelledby="om-closing-h">
        <FocusHeading id="om-closing-h">{state.k === "untold" ? c.untold.heading : state.k === "stuck" ? c.stuck.heading : c.heading}</FocusHeading>
        {state.k === "working" ? <Text as="p" role="status">{c.steps[state.step]}</Text> : null}
        {state.k === "wipe_failed" ? <Text as="p" role="alert">{c.wipeFailed}</Text> : null}
        {state.k === "untold" ? (
          <>
            <Text as="p">{c.untold.body}</Text>
            <div className="om-onb__actions">
              <Button variant="primary" onClick={() => { void tell(); }}>{c.untold.wait}</Button>
              <Button variant="danger" onClick={() => { untold.current = true; void clear(); }}>{c.untold.go}</Button>
            </div>
          </>
        ) : null}
        {state.k === "stuck" ? (
          <>
            <ul className="om-settings__facts">{unfinishedLines(state.left).map((l) => <li key={l}>{l}</li>)}</ul>
            <Text as="p">{c.stuck.body}</Text>
            <div className="om-onb__actions">
              <Button variant="primary" onClick={() => { void clear(); }}>{c.stuck.again}</Button>
              <Button variant="danger" onClick={() => { wipe(state.left); }}>{c.stuck.go}</Button>
            </div>
          </>
        ) : null}
      </section>
    </OnboardingFrame>
  );
}
