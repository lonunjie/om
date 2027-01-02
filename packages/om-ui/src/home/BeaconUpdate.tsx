import { useEffect, useRef, useState } from "react";
import { CloudflareSignIn, type CloudflareSignInCopy, type CloudflareSignInServices } from "../onboarding/CloudflareSignIn";
import { Text } from "../shell/primitives/Text";

export interface BeaconUpdateServices {
  /** True when a newer signed release exists than the one the Beacon runs. Asked when the page opens, never in the background. */
  readonly available: () => Promise<boolean>;
  /** The vendor sign-in that carries the update out; `connected` means the Beacon itself confirmed the new release. */
  readonly signIn: CloudflareSignInServices;
}
export interface BeaconUpdateCopy {
  readonly heading: string;
  readonly body: string;
  readonly done: string;
  /** What is said over the whole screen while it works, from the press until the Beacon answers. */
  readonly working: string;
  readonly signIn: CloudflareSignInCopy;
}

export interface BeaconUpdateProps {
  readonly services: BeaconUpdateServices;
  readonly copy: BeaconUpdateCopy;
  readonly idPrefix?: string;
  /** The person came here for this card from an alert: it is on the page at once, so nothing grows above where they were put. */
  readonly asked?: boolean | undefined;
  /** The alert's button was the press: the sign-in opens without a second one. `onStarted` says it was taken. */
  readonly startNow?: boolean | undefined;
  readonly onStarted?: (() => void) | undefined;
  /** The Beacon confirmed what was done: whatever was read from it before is old. */
  readonly onDone?: (() => void) | undefined;
}

/**
 * Settings > Your Beacon: "Update your Beacon" (ADR-0358), and with its own services and words "Repair your Beacon". Shows nothing while the Beacon is up to date or cannot be asked: no badge, no
 * bar, no pressure. The page never fetches, verifies or deploys anything itself; the host does.
 */
export function BeaconUpdate({ services, copy, idPrefix = "om-beacon-update", asked = false, startNow = false, onStarted, onDone }: BeaconUpdateProps) {
  const [state, setState] = useState<"hidden" | "offer" | "done">(() => (asked || startNow || services.signIn.isReturn() || services.signIn.startPending?.() === true ? "offer" : "hidden"));
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (state !== "hidden") return;
    services.available().then((yes) => { if (live.current && yes) setState("offer"); }, () => { /* not known: nothing is offered */ });
  }, [services]);
  useEffect(() => { if (asked || startNow) setState((s) => (s === "hidden" ? "offer" : s)); }, [asked, startNow]);

  if (state === "hidden") return null;
  return (
    <section className="om-settings__group" aria-labelledby={`${idPrefix}-h`}>
      {/* Once done, the result is the heading: "A new version is ready" over "up to date" would say two things. */}
      {state === "done" ? <div role="status"><Text as="h2" size="lg" weight="bold" id={`${idPrefix}-h`}>{copy.done}</Text></div> : (
        <>
          <Text as="h2" size="lg" weight="bold" id={`${idPrefix}-h`}>{copy.heading}</Text>
          <Text as="p">{copy.body}</Text>
          <CloudflareSignIn services={services.signIn} copy={copy.signIn} idPrefix={idPrefix} startNow={startNow} onStarted={onStarted} onConnected={() => { setState("done"); onDone?.(); }} waiting={{ label: copy.working, lines: [copy.working], overlay: true }} />
        </>
      )}
    </section>
  );
}
