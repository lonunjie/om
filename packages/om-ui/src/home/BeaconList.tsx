import { useEffect, useRef, useState } from "react";
import { Icon } from "../shell/primitives/icons";
import type { CloudflareSetupFailure, CloudflareSetupStep, CloudflareSignInCopy } from "../onboarding/CloudflareSignIn";
import { SetupChoice } from "../onboarding/SetupChoice";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";

/** One Beacon in the signed-in account. `use` set: it is never offered for removal. `unsure`: OM cannot tell whether it is in use. */
export interface ListedBeacon {
  readonly name: string;
  readonly changedAt?: number;
  /** Where files it stored would be (ADR-0425). Removal leaves that behind, and the person is told. */
  readonly files?: string;
  readonly use?: "main" | "backup" | "unsure";
}
export type BeaconListOutcome =
  /** `mainElsewhere`: the Beacon this profile uses is not in this account. */
  | { readonly kind: "listed"; readonly beacons: readonly ListedBeacon[]; readonly mainElsewhere: boolean }
  | { readonly kind: "choose_account"; readonly accounts: readonly { readonly id: string; readonly name: string }[] }
  | { readonly kind: "failed"; readonly reason: CloudflareSetupFailure; readonly revokeFailed: boolean; readonly detail?: string };

/** The Beacons of the person's vendor account (ADR-0470). The host signs in, reads and deletes; this block only shows and asks. */
export interface BeaconListServices {
  readonly asksForCalls?: boolean;
  readonly start: () => Promise<boolean>;
  readonly startPending: () => boolean;
  readonly isReturn: () => boolean;
  readonly finish: (progress: (s: CloudflareSetupStep) => void, accountId?: string) => Promise<BeaconListOutcome>;
  /** Deletes one Beacon of the last list. `unknown`: it may or may not be gone. */
  readonly remove: (name: string) => Promise<"removed" | "unknown" | "failed">;
  /** Hands the permission back. `true` when it could not be. */
  readonly done: () => Promise<boolean>;
}

export interface BeaconListCopy {
  readonly heading: string;
  readonly signIn: CloudflareSignInCopy;
  readonly count: (n: number) => string;
  readonly use: Readonly<Record<NonNullable<ListedBeacon["use"]>, string>>;
  readonly mainElsewhere: string;
  readonly remove: (name: string) => string;
  readonly confirm: { readonly heading: (name: string) => string; readonly body: string; readonly files: (bucket: string) => string; readonly yes: string; readonly no: string };
  readonly removing: string;
  readonly removed: (name: string) => string;
  readonly unknown: (name: string) => string;
  readonly notRemoved: (name: string) => string;
  readonly done: string;
}

type Note = { readonly name: string; readonly files?: string; readonly result: "removed" | "unknown" | "failed" };
type State =
  | { readonly k: "idle"; readonly revokeFailed?: boolean }
  | { readonly k: "working"; readonly step: CloudflareSetupStep | "opening" }
  | { readonly k: "choose"; readonly accounts: readonly { readonly id: string; readonly name: string }[] }
  | { readonly k: "listed"; readonly beacons: readonly ListedBeacon[]; readonly mainElsewhere: boolean; readonly asking?: string; readonly removing?: string; readonly note?: Note }
  | { readonly k: "failed"; readonly reason: CloudflareSetupFailure; readonly revokeFailed: boolean };

/** Settings > Your Beacon: how many Beacons the account has, which is in use, and removing the extra ones. */
export function BeaconList({ services, copy }: { readonly services: BeaconListServices; readonly copy: BeaconListCopy }) {
  const [state, setState] = useState<State>(() => (services.isReturn() ? { k: "working", step: "signing_in" } : { k: "idle" }));
  const mounted = useRef(true);
  const ran = useRef(false);
  // Rarely needed, so it is one closed row; open when the person is in the middle of signing in (ADR-UIUX-0019).
  const [startsOpen] = useState(() => services.isReturn() || services.startPending());
  // Leaving the page ends the permission too.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; void services.done(); }; }, [services]);

  const progress = (step: CloudflareSetupStep): void => { if (mounted.current) setState({ k: "working", step }); };
  const settle = (p: Promise<BeaconListOutcome>): void => {
    p.then(
      (o) => {
        if (!mounted.current) { void services.done(); return; }
        if (o.kind === "listed") setState({ k: "listed", beacons: o.beacons, mainElsewhere: o.mainElsewhere });
        else if (o.kind === "choose_account") setState({ k: "choose", accounts: o.accounts });
        else setState({ k: "failed", reason: o.reason, revokeFailed: o.revokeFailed });
      },
      () => { if (mounted.current) setState({ k: "failed", reason: "deploy", revokeFailed: false }); },
    );
  };
  const start = (): void => {
    setState({ k: "working", step: "opening" });
    const failed = (): void => { if (mounted.current) setState({ k: "failed", reason: "start", revokeFailed: false }); };
    services.start().then((ok) => { if (!ok) failed(); }, failed);
  };
  useEffect(() => {
    if (ran.current) return;
    if (services.isReturn()) { ran.current = true; settle(services.finish(progress)); return; }
    if (services.startPending()) { ran.current = true; start(); }
  }, [services]);

  const remove = (list: Extract<State, { k: "listed" }>, name: string): void => {
    const { beacons, mainElsewhere } = list;
    const files = beacons.find((b) => b.name === name)?.files;
    setState({ k: "listed", beacons, mainElsewhere, removing: name });
    const after = (result: Note["result"]): void => {
      if (mounted.current) setState({ k: "listed", beacons: result === "removed" ? beacons.filter((b) => b.name !== name) : beacons, mainElsewhere, note: { name, result, ...(files === undefined ? {} : { files }) } });
    };
    services.remove(name).then(after, () => { after("unknown"); });
  };
  const close = (): void => {
    void services.done().then((revokeFailed) => { if (mounted.current) setState({ k: "idle", revokeFailed }); });
  };

  const s = copy.signIn;
  return (
    <details className="om-settings-more" open={startsOpen ? true : undefined}>
      <summary className="om-settings-more__summary"><Text as="h2" size="md" weight="bold" id="om-beacon-list-h">{copy.heading}</Text><Icon name="chevron" size={20} /></summary>
      <div className="om-settings__group">
      {state.k === "idle" ? (
        <>
          <SetupChoice label={s.start} line={s.line} info={[s.intro, s.permission, s.account]} infoLabel={s.learnMore} onChoose={start} />
          {state.revokeFailed === true ? <Text as="p" role="alert">{s.revokeFailed}</Text> : null}
        </>
      ) : null}
      {state.k === "working" ? <Text as="p" role="status">{state.step === "opening" ? s.opening : s.steps[state.step]}</Text> : null}
      {state.k === "choose" ? (
        <>
          <Text as="p">{s.chooseIntro}</Text>
          <ul className="om-onb__accounts" aria-label={s.chooseHeading}>
            {state.accounts.map((a) => (
              <li key={a.id}><Button onClick={() => { setState({ k: "working", step: "checking" }); settle(services.finish(progress, a.id)); }}>{s.use(a.name)}</Button></li>
            ))}
          </ul>
        </>
      ) : null}
      {state.k === "listed" ? (
        <>
          <Text as="p" role="status">{copy.count(state.beacons.length)}</Text>
          {state.mainElsewhere ? <Text as="p">{copy.mainElsewhere}</Text> : null}
          <ul className="om-settings__list">
            {state.beacons.map((b) => (
              <li key={b.name}>
                <div translate="no" className="om-onb__beacon-name">{b.name}</div>
                {b.changedAt === undefined ? null : <Text as="p" size="sm" tone="secondary">{s.existing.choose.changed(b.changedAt)}</Text>}
                {b.use !== undefined ? <Text as="p" size="sm" weight="bold">{copy.use[b.use]}</Text>
                  : state.asking === b.name ? (
                    <div className="om-settings__step">
                      <Text as="h3" size="md" weight="bold">{copy.confirm.heading(b.name)}</Text>
                      <Text as="p" role="alert">{copy.confirm.body}</Text>
                      {b.files === undefined ? null : <Text as="p" size="sm">{copy.confirm.files(b.files)}</Text>}
                      <div className="om-settings__actions">
                        <Button variant="danger" onClick={() => { remove(state, b.name); }}>{copy.confirm.yes}</Button>
                        <Button variant="quiet" onClick={() => { setState({ k: "listed", beacons: state.beacons, mainElsewhere: state.mainElsewhere }); }}>{copy.confirm.no}</Button>
                      </div>
                    </div>
                  ) : state.removing === b.name ? <Text as="p" role="status">{copy.removing}</Text> : (
                    <Button disabled={state.removing !== undefined} onClick={() => { setState({ k: "listed", beacons: state.beacons, mainElsewhere: state.mainElsewhere, asking: b.name }); }}>{copy.remove(b.name)}</Button>
                  )}
              </li>
            ))}
          </ul>
          {state.note?.result === "removed" && state.note.files !== undefined ? <Text as="p" size="sm">{copy.confirm.files(state.note.files)}</Text> : null}
          {state.note === undefined ? null : (
            <Text as="p" role={state.note.result === "removed" ? "status" : "alert"}>
              {state.note.result === "removed" ? copy.removed(state.note.name) : state.note.result === "unknown" ? copy.unknown(state.note.name) : copy.notRemoved(state.note.name)}
            </Text>
          )}
          <div className="om-settings__actions"><Button variant="primary" disabled={state.removing !== undefined} onClick={close}>{copy.done}</Button></div>
        </>
      ) : null}
      {state.k === "failed" ? (
        <>
          <Text as="p" role="alert">{s.failed[state.reason]}</Text>
          {state.revokeFailed ? <Text as="p" role="alert">{s.revokeFailed}</Text> : null}
          <div className="om-settings__actions"><Button variant="primary" onClick={start}>{s.again}</Button></div>
        </>
      ) : null}
      </div>
    </details>
  );
}
