// Settings > Delete this identity (ADR-0294). Core signs the identity's AccountRetirement and tells every contact; then the host
// retires its queues at the Home and wipes this device. It can't be undone, so the page says what happens, asks the person to
// tick that they understand, and only then offers the button. Core's own confirmation is minted on that press.
import { useEffect, useRef, useState } from "react";
import { Button, FocusHeading, Text, useLiveQuery, useOperation, type SettingsServices } from "@om/ui";
import { deleteIdentityCopy as c } from "../copy/en";

export interface DeleteIdentityProps {
  readonly services: SettingsServices;
  /** Runs once Core committed the retirement: retire the Home queues, then wipe this device's copy of the identity. */
  readonly onClosed: () => Promise<void>;
  /** This person is still on a friend's Beacon and has not finished setting up: nothing exists anywhere else. */
  readonly guest?: boolean;
}

export function DeleteIdentityScreen({ services, onClosed, guest = false }: DeleteIdentityProps) {
  const live = useLiveQuery(services, { kind: "GetDevices", ctx: services.ctx }, "delete-identity");
  const op = useOperation(services);
  const [understood, setUnderstood] = useState(false);
  const [wiping, setWiping] = useState<"no" | "yes" | "failed">("no");
  const started = useRef(false);
  const outcome = op.state.phase === "observing" ? op.state.outcome : null;

  useEffect(() => {
    if (outcome?.kind !== "Committed" || started.current) return;
    started.current = true;
    setWiping("yes");
    onClosed().catch(() => { setWiping("failed"); });
  }, [outcome, onClosed]);

  if (wiping !== "no") {
    return (
      <section className="om-lock" aria-labelledby="om-delete-h">
        <FocusHeading id="om-delete-h">{c.heading}</FocusHeading>
        <Text as="p" role="status">{wiping === "yes" ? c.wiping : c.wipeFailed}</Text>
      </section>
    );
  }
  if (live.status !== "ready") return <Text as="p" role="status">{live.status === "loading" ? c.loading : c.loadFailed}</Text>;
  const view = live.value.value;
  const accountId = view.accountId;
  const rejected = outcome?.kind === "Rejected" || op.state.phase === "failed";
  return (
    <section className="om-lock" aria-labelledby="om-delete-h">
      <FocusHeading id="om-delete-h">{c.heading}</FocusHeading>
      <Text as="p">{c.intro}</Text>
      {guest ? <Text as="p" role="note">{c.guestWarning}</Text> : null}
      <ul className="om-settings__facts">
        {c.facts.map((f) => <li key={f}>{f}</li>)}
      </ul>
      {view.canCloseIdentity !== true || accountId === undefined ? (
        <Text as="p" role="note">{c.notHere}</Text>
      ) : (
        <>
          <label className="om-check">
            <input type="checkbox" checked={understood} disabled={op.locked} onChange={(e) => { setUnderstood(e.target.checked); }} />
            <span>{c.understand}</span>
          </label>
          <Button variant="danger" disabled={!understood || op.locked} onClick={() => { void op.run("close-identity", { accountId }); }}>{c.action}</Button>
          {rejected ? <Text as="p" role="alert">{c.failed}</Text> : null}
        </>
      )}
    </section>
  );
}
