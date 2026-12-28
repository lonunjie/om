// SPDX-License-Identifier: MPL-2.0
// Settings > Chats and storage > Your own storage (ADR-0419): turn it on, add places, see how many copies each file has, and
// get the files back on a new device. It says "2 copies" or "Only 1 copy", never that one copy is safe.
import { useEffect, useState, useSyncExternalStore, type SyntheticEvent } from "react";
import { Button, Text } from "@om/ui";
import { storagePoolCopy as c } from "../copy/en";
import { DEFAULT_CAP, type PlaceProblem, type PoolPlace, type PoolService } from "../pool/service";
import { amount } from "./SettingsInfo";

type Problem = keyof typeof c.problems;

/** A change that has no problem of its own to report. */
const done = (what: Promise<void>): Promise<null> => what.then(() => null);

function Field({ id, label, value, onChange, type = "text" }: { readonly id: string; readonly label: string; readonly value: string; readonly onChange: (v: string) => void; readonly type?: "text" | "password" }) {
  return (
    <div className="om-onb__field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="om-onb__input" type={type} autoComplete="off" spellCheck={false} autoCapitalize="none" value={value} onChange={(e) => { onChange(e.target.value); }} />
    </div>
  );
}

/** What the person typed in "Use at most (GB)", in bytes; 0 (refused) for anything else. */
const capBytes = (typed: string): number => (/^\d{1,6}(\.\d+)?$/.test(typed.trim()) ? Math.round(Number(typed) * 1e9) : 0);
const DEFAULT_GB = String(DEFAULT_CAP / 1e9);

/** The fields of an S3-compatible store, and the button that uses them. `capped`: ask how much may be written there. */
function S3Form({ action, busy, capped, onPlace }: { readonly action: string; readonly busy: boolean; readonly capped?: boolean; readonly onPlace: (place: PoolPlace) => void }) {
  const [address, setAddress] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecret] = useState("");
  const [region, setRegion] = useState("");
  const [cap, setCap] = useState(DEFAULT_GB);
  const submit = (e: SyntheticEvent): void => {
    e.preventDefault();
    onPlace({ kind: "s3", address, accessKeyId, secretAccessKey, ...(region.trim() === "" ? {} : { region }), ...(capped === true ? { cap: capBytes(cap) } : {}) });
  };
  return (
    <form className="om-lock__panel" onSubmit={submit}>
      <Field id="om-pool-address" label={c.s3.address} value={address} onChange={setAddress} />
      <Field id="om-pool-key" label={c.s3.accessKey} value={accessKeyId} onChange={setAccessKeyId} />
      <Field id="om-pool-secret" label={c.s3.secretKey} value={secretAccessKey} onChange={setSecret} type="password" />
      <Field id="om-pool-region" label={c.s3.region} value={region} onChange={setRegion} />
      {capped === true ? <Field id="om-pool-s3-cap" label={c.cap} value={cap} onChange={setCap} /> : null}
      <Text as="p" size="sm" tone="secondary">{c.s3.note}</Text>
      <div className="om-onb__actions"><Button type="submit" disabled={busy}>{action}</Button></div>
    </form>
  );
}

export function StoragePoolScreen({ pool }: { readonly pool: PoolService }) {
  const { view, busy, failed, full, signedOut, drive } = useSyncExternalStore(pool.subscribe, pool.getSnapshot, pool.getSnapshot);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [key, setKey] = useState("");
  const [back, setBack] = useState("");
  const [driveCap, setDriveCap] = useState(DEFAULT_GB);
  useEffect(() => { void pool.resume(); }, [pool]);

  const run = (what: Promise<PlaceProblem | Problem | null | undefined>): void => {
    setProblem(null);
    void what.then((p) => { if (p) setProblem(p); }, () => { setProblem("unreachable"); });
  };
  const turnOn = (e: SyntheticEvent): void => {
    e.preventDefault();
    const typed = key;
    setKey("");
    run(pool.turnOn(view?.needsRecoveryKey === true ? typed : undefined));
  };

  const problemLine = problem === null ? null : <p role="alert" data-code={problem}>{c.problems[problem]}</p>;
  if (view === null) return null;
  return (
    <section className="om-lock om-pool" aria-labelledby="om-pool-h">
      <Text as="h2" size="lg" weight="bold" id="om-pool-h">{c.heading}</Text>
      {!view.on ? (
        <>
          <Text as="p">{c.intro}</Text>
          <form className="om-lock__panel" onSubmit={turnOn}>
            {view.needsRecoveryKey ? <Field id="om-pool-recovery" label={c.recoveryKey} value={key} onChange={setKey} /> : null}
            <div className="om-onb__actions"><Button type="submit" variant="primary" disabled={busy}>{c.turnOn}</Button></div>
          </form>
          <details>
            <summary>{c.back.summary}</summary>
            <Field id="om-pool-back" label={c.back.secret} value={back} onChange={setBack} />
            <Button disabled={busy || back.trim() === ""} onClick={() => { run(pool.join(back, { kind: "beacon" })); }}>{c.back.beacon}</Button>
            {drive ? <Button disabled={busy || back.trim() === ""} onClick={() => { run(pool.join(back, { kind: "drive" })); }}>{c.drive.back}</Button> : null}
            <details>
              <summary>{c.s3.summary}</summary>
              <S3Form action={c.back.action} busy={busy || back.trim() === ""} onPlace={(place) => { run(pool.join(back, place)); }} />
            </details>
          </details>
          {problemLine}
        </>
      ) : (
        <>
          {view.code === null ? null : (
            <div className="om-lock__panel" role="group" aria-labelledby="om-pool-code-h">
              <Text as="h3" size="md" weight="bold" id="om-pool-code-h">{c.code.heading}</Text>
              <p className="om-pool__code"><code>{view.code.join(" ")}</code></p>
              <Button disabled={busy} onClick={() => { run(done(pool.codeSaved())); }}>{c.code.done}</Button>
            </div>
          )}
          <Text as="h3" size="md" weight="bold">{c.places.heading}</Text>
          <ul className="om-pool__list">
            {view.stores.map((s) => {
              const name = s.store === 1 ? c.places.beacon : s.label;
              const state = s.store === 4 && !drive ? c.drive.elsewhere : signedOut.includes(s.storeId) ? c.drive.signedOut : full.includes(s.storeId) ? c.places.full : failed.includes(s.storeId) ? c.places.unreachable : null;
              return (
                <li key={s.storeId}>
                  <span>{name}</span>
                  {state === null ? null : <span role="status"> {state}</span>}
                  {signedOut.includes(s.storeId) ? <Button disabled={busy} aria-label={c.drive.signInNamed} onClick={() => { run(pool.signInAgain(s.storeId)); }}>{c.drive.signIn}</Button> : null}
                  <Button variant="quiet" disabled={busy} aria-label={c.places.removeNamed(name)} onClick={() => { run(done(pool.removeStore(s.storeId))); }}>{c.places.remove}</Button>
                </li>
              );
            })}
          </ul>
          {view.stores.length < 2 ? <Text as="p" size="sm" role="note">{c.places.needTwo}</Text> : null}
          {view.stores.some((s) => s.store === 1) ? null : (
            <>
              <Button disabled={busy} onClick={() => { run(pool.addStore({ kind: "beacon" })); }}>{c.places.useBeacon}</Button>
              <Text as="p" size="sm" tone="secondary">{c.places.beaconNote}</Text>
            </>
          )}
          {!drive || view.stores.some((s) => s.store === 4) ? null : (
            <div className="om-lock__panel">
              <Field id="om-pool-drive-cap" label={c.cap} value={driveCap} onChange={setDriveCap} />
              <Button disabled={busy} onClick={() => { run(pool.addStore({ kind: "drive", cap: capBytes(driveCap) })); }}>{c.drive.use}</Button>
              <Text as="p" size="sm" tone="secondary">{c.drive.note}</Text>
            </div>
          )}
          <details>
            <summary>{c.s3.summary}</summary>
            <S3Form action={c.s3.add} busy={busy} capped onPlace={(place) => { run(pool.addStore(place)); }} />
          </details>
          {problemLine}
          <Text as="h3" size="md" weight="bold">{c.files.heading}</Text>
          {view.files.length === 0 ? <Text as="p" size="sm">{c.files.none}</Text> : null}
          <ul className="om-pool__list">
            {view.files.map((f) => (
              <li key={f.fileId}>
                <span>{f.name === "" ? c.files.unnamed : f.name}</span>
                <span> {amount(f.size)}</span>
                <span> {c.files.copies(f.copies)}</span>
                <Button variant="quiet" disabled={busy} aria-label={c.files.removeNamed(f.name === "" ? c.files.unnamed : f.name)} onClick={() => { run(done(pool.forget(f.fileId))); }}>{c.places.remove}</Button>
              </li>
            ))}
          </ul>
          {busy ? <p role="status">{c.working}</p> : null}
          <details>
            <summary>{c.off.summary}</summary>
            <Text as="p" size="sm">{c.off.note}</Text>
            <Button disabled={busy} onClick={() => { run(done(pool.turnOff())); }}>{c.off.action}</Button>
          </details>
        </>
      )}
    </section>
  );
}
