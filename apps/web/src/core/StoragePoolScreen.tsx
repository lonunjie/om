// SPDX-License-Identifier: MPL-2.0
// Settings > Chats and storage > Your own storage (ADR-0419): turn it on, add places, see how many copies each file has, and
// get the files back on a new device. It says "2 copies" or "Only 1 copy", never that one copy is safe.
import { useEffect, useState, useSyncExternalStore, type SyntheticEvent } from "react";
import { Button, NearbyConnect, Text } from "@om/ui";
import { storagePoolCopy as c } from "../copy/en";
import { downloadBytes } from "./backupServices";
import { hostFileSaver } from "./hostSave";
import { defaultDeviceCap } from "../pool/device";
import { DEFAULT_CAP, type PlaceProblem, type PoolPlace, type PoolService, type SavedFile } from "../pool/service";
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

/** Hand a kept file to the person: the system's file saver in the Android app, a download in a browser. */
async function saveFile(file: SavedFile): Promise<void> {
  const name = file.name === "" ? c.files.unnamed : file.name;
  const host = hostFileSaver();
  if (host) {
    await host({ name, bytes: file.parts });
    return;
  }
  const bytes = new Uint8Array(file.parts.reduce((n, p) => n + p.length, 0));
  file.parts.reduce((at, p) => { bytes.set(p, at); return at + p.length; }, 0);
  await downloadBytes(bytes, name);
}

export function StoragePoolScreen({ pool, save = saveFile, scanQr }: { readonly pool: PoolService; readonly save?: (file: SavedFile) => Promise<void>; readonly scanQr?: () => Promise<string | null> }) {
  const { view, busy, failed, full, signedOut, drive, device, linked } = useSyncExternalStore(pool.subscribe, pool.getSnapshot, pool.getSnapshot);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [key, setKey] = useState("");
  const [back, setBack] = useState("");
  const [driveCap, setDriveCap] = useState(DEFAULT_GB);
  /** What was typed; until then the cap in use, or the default. */
  const [deviceCap, setDeviceCap] = useState<string | null>(null);
  /** What was pressed once and waits for the second press. */
  const [sure, setSure] = useState<string | null>(null);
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
  const here = view.stores.find((s) => s.mine === true);
  const devices = new Set(view.stores.filter((s) => s.store === 3 || s.store === 5).map((s) => s.storeId));
  /** Some of the file is on no store and no other device. */
  const onlyHere = here !== undefined && view.files.some((f) => f.pieces.some((p) => p.stores.length === 1 && p.stores[0] === here.storeId));
  const onlyOn = (storeId: string): boolean => view.files.some((f) => f.pieces.some((p) => p.stores.length === 1 && p.stores[0] === storeId));
  const capShown = deviceCap ?? String((here?.cap ?? defaultDeviceCap(undefined)) / 1e9);
  /** A device may hold the only copy, so that removal is pressed twice. */
  const remove = (storeId: string): void => {
    if (devices.has(storeId) && onlyOn(storeId) && sure !== storeId) { setSure(storeId); return; }
    setSure(null);
    run(done(pool.removeStore(storeId)));
  };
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
              const isDevice = devices.has(s.storeId);
              const name = s.mine === true ? c.device.here : isDevice ? c.device.other(s.label) : s.store === 1 ? c.places.beacon : s.label;
              const state = s.store === 5 ? c.device.notCounted : s.store === 4 && !drive ? c.drive.elsewhere : signedOut.includes(s.storeId) ? c.drive.signedOut : full.includes(s.storeId) ? c.places.full : failed.includes(s.storeId) ? c.places.unreachable : null;
              return (
                <li key={s.storeId}>
                  <span>{name}</span>
                  {state === null ? null : <span role="status"> {state}</span>}
                  {signedOut.includes(s.storeId) ? <Button disabled={busy} aria-label={c.drive.signInNamed} onClick={() => { run(pool.signInAgain(s.storeId)); }}>{c.drive.signIn}</Button> : null}
                  <Button variant="quiet" disabled={busy} aria-label={c.places.removeNamed(name)} onClick={() => { remove(s.storeId); }}>{sure === s.storeId ? c.device.removeAnyway : c.places.remove}</Button>
                  {sure === s.storeId ? <span role="alert"> {c.device.onlyThere}</span> : null}
                </li>
              );
            })}
          </ul>
          {view.stores.filter((s) => s.store !== 5).length < 2 ? <Text as="p" size="sm" role="note">{c.places.needTwo}</Text> : null}
          {device === null ? null : here === undefined ? (
            <div className="om-lock__panel">
              <Field id="om-pool-device-cap" label={c.device.cap} value={capShown} onChange={setDeviceCap} />
              <Button disabled={busy} onClick={() => { run(pool.keepHere(capBytes(capShown))); }}>{c.device.keep}</Button>
              <Text as="p" size="sm" tone="secondary">{c.device.note}</Text>
            </div>
          ) : (
            <fieldset className="om-lock__panel">
              <legend>{c.device.keep}</legend>
              <label><input type="radio" name="om-pool-mode" disabled={busy} checked={device.mode === "all"} onChange={() => { run(done(pool.setDevice({ mode: "all" }))); }} /> {c.device.all}</label>
              <label><input type="radio" name="om-pool-mode" disabled={busy} checked={device.mode === "chosen"} onChange={() => { run(done(pool.setDevice({ mode: "chosen" }))); }} /> {c.device.chosen}</label>
              <label><input type="checkbox" disabled={busy} checked={device.anyNetwork} onChange={(e) => { run(done(pool.setDevice({ anyNetwork: e.target.checked }))); }} /> {c.device.anyNetwork}</label>
              <Field id="om-pool-device-cap" label={c.device.cap} value={capShown} onChange={setDeviceCap} />
              <Button disabled={busy || capBytes(capShown) === here.cap} onClick={() => { run(pool.keepHere(capBytes(capShown))); }}>{c.device.setCap}</Button>
              <Button variant="quiet" disabled={busy} onClick={() => { remove(here.storeId); }}>{sure === here.storeId ? c.device.removeAnyway : c.device.stop}</Button>
              {device.waiting ? <Text as="p" size="sm" role="status">{c.device.waiting}</Text> : null}
              {device.durable ? null : (
                <>
                  <Text as="p" size="sm" role="note">{c.device.clearable}</Text>
                  <Button disabled={busy} onClick={() => { run(done(pool.askToKeep())); }}>{c.device.ask}</Button>
                </>
              )}
            </fieldset>
          )}
          {pool.direct === undefined ? null : (
            <div className="om-lock__panel">
              <NearbyConnect link={scanQr === undefined ? pool.direct : { ...pool.direct, scanQr }} conversationId="" copy={c.direct.connect} />
              <Text as="p" size="sm" tone="secondary" {...(linked ? { role: "status" } : {})}>{linked ? c.direct.linked : c.direct.note}</Text>
            </div>
          )}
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
            {view.files.map((f) => {
              const name = f.name === "" ? c.files.unnamed : f.name;
              const elsewhere = f.pieces.some((p) => p.stores.length > 0 && p.stores.every((s) => devices.has(s) && s !== here?.storeId));
              const reachable = f.pieces.length > 0 && f.pieces.every((p) => view.stores.some((s) => p.stores.includes(s.storeId)
                && (s.mine === true || (devices.has(s.storeId) ? linked : !failed.includes(s.storeId) && !signedOut.includes(s.storeId)))));
              return (
                <li key={f.fileId}>
                  <span>{name}</span>
                  <span> {amount(f.size)}</span>
                  <span> {c.files.copies(f.copies)}</span>
                  {elsewhere ? <span> {c.device.elsewhere}</span> : null}
                  {here !== undefined && device?.mode === "chosen" ? (
                    <label><input type="checkbox" disabled={busy} checked={device.chosen.includes(f.fileId)} onChange={(e) => { run(done(pool.chooseFile(f.fileId, e.target.checked))); }} /> {c.device.keepOne}</label>
                  ) : null}
                  {reachable ? <Button variant="quiet" disabled={busy} aria-label={c.files.saveNamed(name)} onClick={() => { run(pool.read(f.fileId).then(async (got) => { if (!got) return "unreachable"; await save(got); return null; })); }}>{c.files.save}</Button> : null}
                  <Button variant="quiet" disabled={busy} aria-label={c.files.removeNamed(name)} onClick={() => { run(done(pool.forget(f.fileId))); }}>{c.places.remove}</Button>
                </li>
              );
            })}
          </ul>
          {busy ? <p role="status">{c.working}</p> : null}
          <details>
            <summary>{c.off.summary}</summary>
            <Text as="p" size="sm">{c.off.note}</Text>
            {sure === "off" ? <Text as="p" size="sm" role="alert">{c.device.onlyHere}</Text> : null}
            <Button disabled={busy} onClick={() => {
              if (onlyHere && sure !== "off") { setSure("off"); return; }
              setSure(null);
              run(done(pool.turnOff()));
            }}>{sure === "off" ? c.device.removeAnyway : c.off.action}</Button>
          </details>
        </>
      )}
    </section>
  );
}
