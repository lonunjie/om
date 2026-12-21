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
  readonly signIn: CloudflareSignInCopy;
}

/**
 * Settings > Your Beacon: "Update your Beacon" (ADR-0358), and with its own services and words "Repair your Beacon". Shows nothing while the Beacon is up to date or cannot be asked: no badge, no
 * bar, no pressure. The page never fetches, verifies or deploys anything itself; the host does.
 */
export function BeaconUpdate({ services, copy, idPrefix = "om-beacon-update" }: { readonly services: BeaconUpdateServices; readonly copy: BeaconUpdateCopy; readonly idPrefix?: string }) {
  const [state, setState] = useState<"hidden" | "offer" | "done">(() => (services.signIn.isReturn() || services.signIn.startPending?.() === true ? "offer" : "hidden"));
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (state !== "hidden") return;
    services.available().then((yes) => { if (live.current && yes) setState("offer"); }, () => { /* not known: nothing is offered */ });
  }, [services]);

  if (state === "hidden") return null;
  return (
    <section className="om-settings__group" aria-labelledby={`${idPrefix}-h`}>
      <Text as="h2" size="lg" weight="bold" id={`${idPrefix}-h`}>{copy.heading}</Text>
      {state === "done" ? <Text as="p" role="status">{copy.done}</Text> : (
        <>
          <Text as="p">{copy.body}</Text>
          <CloudflareSignIn services={services.signIn} copy={copy.signIn} idPrefix={idPrefix} onConnected={() => { setState("done"); }} />
        </>
      )}
    </section>
  );
}
