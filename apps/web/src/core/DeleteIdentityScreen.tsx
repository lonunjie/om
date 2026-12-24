// Settings > Delete this identity (ADR-0294). Core signs the identity's AccountRetirement and tells every contact; then the host
// clears up on the Beacon and wipes this device (ClosingProfile, ADR-0377 decision 3). It can't be undone, so the page says what happens,
// also to the person's channels, other devices and Beacon, asks them to tick that they understand, and only then offers the button. Core's
// own confirmation is minted on that press.
import { useEffect, useRef, useState } from "react";
import { Button, FocusHeading, Text, useLiveQuery, useOperation, type SettingsServices } from "@om/ui";
import { deleteIdentityCopy as c } from "../copy/en";
import type { BeaconUse } from "./leaving";

export interface DeleteIdentityProps {
  readonly services: SettingsServices;
  /** Runs once Core committed the retirement; the host then clears up and shows its own page. */
  readonly onClosed: () => void;
  /** How many channels this profile owns. */
  readonly ownChannels?: number;
  /** Other profiles on this device. */
  readonly othersHere?: number;
  /** Who uses the person's Beacon, asked when the page opens. */
  readonly beaconUse?: () => Promise<BeaconUse | undefined>;
  /** This person is still on a friend's Beacon and has not finished setting up: nothing exists anywhere else. */
  readonly guest?: boolean;
}

export function DeleteIdentityScreen({ services, onClosed, guest = false, ownChannels = 0, othersHere = 0, beaconUse }: DeleteIdentityProps) {
  const live = useLiveQuery(services, { kind: "GetDevices", ctx: services.ctx }, "delete-identity");
  const op = useOperation(services);
  const [understood, setUnderstood] = useState(false);
  const [closed, setClosed] = useState(false);
  const [use, setUse] = useState<BeaconUse | undefined>();
  const started = useRef(false);
  const outcome = op.state.phase === "observing" ? op.state.outcome : null;

  useEffect(() => {
    if (outcome?.kind !== "Committed" || started.current) return;
    started.current = true;
    setClosed(true);
    onClosed();
  }, [outcome, onClosed]);

  useEffect(() => {
    if (beaconUse === undefined) return;
    let live = true;
    beaconUse().then((u) => { if (live) setUse(u); }, () => undefined);
    return () => { live = false; };
  }, [beaconUse]);

  if (closed) {
    return (
      <section className="om-lock" aria-labelledby="om-delete-h">
        <FocusHeading id="om-delete-h">{c.heading}</FocusHeading>
        <Text as="p" role="status">{c.wiping}</Text>
      </section>
    );
  }
  if (live.status !== "ready") return <Text as="p" role="status">{live.status === "loading" ? c.loading : c.loadFailed}</Text>;
  const view = live.value.value;
  const accountId = view.accountId;
  const facts = [
    ...c.facts,
    ...(ownChannels > 0 ? [c.channels(ownChannels)] : []),
    ...(use?.whose === "mine" && othersHere === 0 && (use.devices ?? 0) > 0 ? [c.devices] : []),
    ...(use === undefined || use.whose === "friend" ? [] : othersHere > 0 ? [c.beaconInUse] : use.whose === "shared" ? [c.beaconShared] : [c.beaconMine]),
    ...(use?.whose === "mine" && othersHere === 0 && (use.guests ?? 0) > 0 ? [c.beaconGuests(use.guests ?? 0)] : []),
  ];
  const rejected = outcome?.kind === "Rejected" || op.state.phase === "failed";
  return (
    <section className="om-lock" aria-labelledby="om-delete-h">
      <FocusHeading id="om-delete-h">{c.heading}</FocusHeading>
      <Text as="p">{c.intro}</Text>
      {guest ? <Text as="p" role="note">{c.guestWarning}</Text> : null}
      <ul className="om-settings__facts">
        {facts.map((f) => <li key={f}>{f}</li>)}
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
