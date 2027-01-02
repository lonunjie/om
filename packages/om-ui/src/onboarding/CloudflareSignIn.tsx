import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../shell/primitives/Button";
import { Loader } from "../shell/primitives/Loader";
import { Text } from "../shell/primitives/Text";
import { SetupChoice } from "./SetupChoice";

/** The steps of a sign-in setup, in order, so the page can say what is happening. */
export type CloudflareSetupStep = "signing_in" | "release" | "deploying" | "checking" | "saving";

/**
 * What a person who already has an OM Beacon in the signed-in account picked: add this device to that OM, get it back on the same
 * Beacon, delete that Beacon and start over, or make another because someone else uses the account (ADR-0377 decision 2).
 */
export type ExistingChoice = "link" | "recover" | "start_over" | "separate";

/** The two choices that change a Beacon that is there already. */
export type ReplaceAction = "recover" | "start_over";
/** A Beacon by the names the vendor shows. No `script`: the account has several and none was named. */
export interface NamedBeacon { readonly account: string; readonly script?: string }

/** Why a sign-in setup stopped. Nothing is stored on this device in any of these cases. */
export type CloudflareSetupFailure =
  | "declined" // the person did not allow it on the vendor's page
  | "refused" // the vendor's page refused OM's request without asking the person (OM's client registration does not match it)
  | "expired" // the sign-in was too old, from another tab, or not this tab's
  | "sign_in" // the vendor did not hand back a sign-in
  | "blocked" // this page could not reach the vendor at all (a browser that refuses it)
  | "release" // the signed delivery-service files could not be fetched or did not verify
  | "no_account"
  | "no_free_name"
  | "wrong_account" // an update (ADR-0358): the sign-in is not for the account the Beacon is in
  | "cannot_update" // an update: this Beacon cannot take the release safely, so nothing was changed
  | "not_confirmed" // the sign-in was for another account or Beacon than the one confirmed before, and the person said no to it
  | "same_account" // a backup: the sign-in is for the account the main Beacon is in (ADR-0377 decision 5)
  | "calls_refused" // help for calls (ADR-0381): the account did not give it, so nothing was changed
  | "storage_refused" // files on the Beacon (ADR-0425): no bucket, for example R2 is not turned on; nothing was changed
  | "maybe_changed" // recovery or "start over": the answer was lost, so the Beacon may or may not have changed
  | "deleted_not_made" // "start over": the old Beacon is gone and the new one was not finished
  | "deploy"
  | "save"
  | "start"; // the sign-in page could not be opened

export type CloudflareSetupOutcome =
  /** Stored on this device. `revokeFailed`: the permission could not be handed back; the person is told where to remove it. `callsOff`: the account did not give the help for calls (ADR-0381). */
  | { readonly kind: "connected"; readonly revokeFailed: boolean; readonly callsOff?: boolean }
  | { readonly kind: "choose_account"; readonly accounts: readonly { readonly id: string; readonly name: string }[] }
  /** Recovery or "start over" in an account with several Beacons: the person says which. `changedAt`: when each was last changed (ms), where the vendor says. */
  | { readonly kind: "choose_beacon"; readonly action: ReplaceAction; readonly accountId: string; readonly scripts: readonly string[]; readonly changedAt?: Readonly<Record<string, number>> }
  /**
   * Recovery or "start over", but this sign-in is not for what the person confirmed before it. Nothing was changed: both are named and the
   * person is asked again. `before` is left out when it is not known.
   */
  | { readonly kind: "confirm_other"; readonly action: ReplaceAction; readonly accountId: string; readonly script: string; readonly here: NamedBeacon & { readonly script: string }; readonly before?: NamedBeacon }
  /**
   * The account already has an OM Beacon this device did not make, so nothing was made: the person says what they meant.
   * `guest`: this device already has its own new OM, which cannot be added to another one.
   */
  | { readonly kind: "existing"; readonly guest: boolean; readonly revokeFailed: boolean }
  /** Set up, but it did not answer yet (a new address can take a minute or two). The permission is already handed back. */
  | { readonly kind: "not_answering"; readonly baseUrl: string; readonly revokeFailed: boolean }
  /** `detail`: what the vendor's page said, already made safe to show (no codes or tokens), offered under "Details" for a bug report. */
  | { readonly kind: "failed"; readonly reason: CloudflareSetupFailure; readonly revokeFailed: boolean; readonly detail?: string };

/**
 * Setup with a vendor sign-in and no code-host account (ADR-0349). The page never fetches, stores or signs anything: the host
 * opens the sign-in page, finishes the return, verifies the signed release, deploys it into the person's own account, hands the
 * permission back and stores the address only after it answered as a delivery service that asks for this device's setup value.
 */
export interface CloudflareSignInServices {
  /** Opens the vendor's sign-in page in this tab. `false`: it could not be opened. */
  readonly start: () => Promise<boolean>;
  /** True when this page load is the return from that sign-in page: the page then finishes the setup at once. */
  readonly isReturn: () => boolean;
  /** True when the page just reloaded into a newer version of the app for a sign-in the person already pressed: the block starts it again by itself. */
  readonly startPending?: () => boolean;
  /** The sign-in also asks to set up help for calls, so the page says so before it (ADR-0381). */
  readonly asksForCalls?: boolean;
  /** This build asks for file storage too (ADR-0425). */
  readonly asksForStorage?: boolean;
  /** Finishes the return (no `accountId`) or carries on after the person chose an account, or one of its Beacons; `confirmed` after `confirm_other`. */
  readonly finish: (progress: (step: CloudflareSetupStep) => void, accountId?: string, scriptName?: string, confirmed?: boolean, deleteAll?: readonly string[]) => Promise<CloudflareSetupOutcome>;
  /** The person said no at `confirm_other`: hands the permission back, changes nothing. */
  readonly decline?: () => Promise<CloudflareSetupOutcome>;
  /** Asks a just-made delivery service again and stores it if it answers. No sign-in is needed. */
  readonly check: (baseUrl: string, progress: (step: CloudflareSetupStep) => void) => Promise<CloudflareSetupOutcome>;
  /** Remembers the choice over the next sign-in, which then makes a Beacon without asking again. */
  readonly choose?: (choice: ExistingChoice) => void;
  /** The choice made before that sign-in, while it is fresh. */
  readonly chosen?: () => ExistingChoice | undefined;
  readonly forgetChoice?: () => void;
}

/** "You already use OM". */
export interface ExistingBeaconCopy {
  readonly heading: string;
  readonly body: string;
  readonly addHint: string;
  readonly add: string;
  readonly lost: string;
  readonly startOver: string;
  readonly separate: string;
  readonly guestBody: string;
  readonly guestFinish: string;
  /** Closes this new OM and links the device to the one the person already has (ADR-0377 decision 4). */
  readonly guestUseExisting: string;
  /** Asked before the old setup value ends, and before anything is deleted: each says what is lost. */
  readonly confirm: Readonly<Record<ReplaceAction, { readonly heading: string; readonly body: string; readonly yes: string; readonly no: string }>>;
  /** The account has several Beacons: which one is meant, one card each (ADR-UIUX-0028). */
  readonly choose: {
    readonly heading: string;
    readonly body: Readonly<Record<ReplaceAction, string>>;
    /** A card's first line: when that Beacon was last changed, else its place in the list. */
    readonly changed: (at: number) => string;
    readonly nth: (n: number) => string;
    /** What pressing the card does to that Beacon. */
    readonly pick: Readonly<Record<ReplaceAction, string>>;
    /** Hands the permission back and changes nothing. */
    readonly back: string;
    /** Every one of them deleted and a new one made (ADR-0454): the button, then what is asked before it happens. */
    readonly all: { readonly button: string; readonly heading: string; readonly body: string; readonly yes: string; readonly no: string };
  };
  /** The button that acts on a named Beacon says what happens to it. */
  readonly act: Readonly<Record<ReplaceAction, (script: string) => string>>;
  /** The sign-in is for another account or Beacon than the one confirmed. */
  readonly other: {
    readonly heading: string;
    readonly body: (here: NamedBeacon & { readonly script: string }, before?: NamedBeacon) => string;
    readonly no: string;
  };
}

/** Wording. Lives in the vendor group of the copy, the only place a vendor may be named (ADR-0186 decision 2). */
export interface CloudflareSignInCopy {
  /** Names the block for screen readers; the button already says it, so it is not shown. */
  readonly heading: string;
  /** Behind the info button: what happens. */
  readonly intro: string;
  /** The choice's one short line (operator, 2026-12-20: clean cards, no technical lines on them). */
  readonly line: string;
  /** ADR-0130 rule 2: the permission covers every Worker in the account, never described as limited to OM. Behind the info button, before the sign-in (Cloudflare's own page lists it again before the person allows it). */
  readonly permission: string;
  /** Behind the info button, when the sign-in also asks for this: what help for calls is, and where it stops. */
  readonly calls: string;
  /** After setup, when the account did not give it. */
  readonly callsOff: string;
  /** Said with the permission where file storage is asked for. */
  readonly storage: string;
  /** Behind the info button: the free account, and to stop if payment details are asked. */
  readonly account: string;
  /** Accessible name of the info button. */
  readonly learnMore: string;
  readonly start: string;
  readonly opening: string;
  readonly steps: Readonly<Record<CloudflareSetupStep, string>>;
  readonly chooseHeading: string;
  readonly chooseIntro: string;
  readonly use: (name: string) => string;
  readonly notAnswering: string;
  readonly address: (baseUrl: string) => string;
  readonly checkAgain: string;
  readonly failed: Readonly<Record<CloudflareSetupFailure, string>>;
  readonly revokeFailed: string;
  readonly ready: string;
  readonly continue: string;
  readonly again: string;
  /** After a failure: back to the choices (the page the person started from). */
  readonly back: string;
  /** Opens what the vendor's page said, for a bug report. */
  readonly details: string;
  readonly existing: ExistingBeaconCopy;
}

export interface CloudflareSignInProps {
  readonly services: CloudflareSignInServices;
  readonly copy: CloudflareSignInCopy;
  /** The address is stored; the host carries on (first run reconnects; Settings shows "added"). */
  readonly onConnected: () => void;
  /** "Add this device" without another sign-in: the host opens the page that takes the other device's link (ADR-0377). */
  readonly onAddDevice?: () => void;
  /** "Use my existing OM instead", for someone still on a friend's Beacon whose account has a Beacon already (ADR-0377 decision 4). */
  readonly onUseExisting?: () => void;
  /** Unique id prefix: the block can appear on two screens. */
  readonly idPrefix: string;
  /** The person already pressed a button elsewhere that asked for this sign-in: it starts at once, and `onStarted` says it was taken. */
  readonly startNow?: boolean | undefined;
  readonly onStarted?: (() => void) | undefined;
  /**
   * First run: the page owns the whole screen. While the setup works it shows the loading screen (the live mark, the real step and these
   * playful lines) instead of the page, so nothing else stays beside it; `layout` wraps every other state (the card itself when idle,
   * an answer that needs the person when not) in the page. Left out (Settings), the block stays inline with a plain status line.
   */
  readonly waiting?: { readonly lines: readonly string[]; readonly label: string; readonly overlay?: boolean };
  readonly layout?: (kind: "idle" | "attention" | "existing" | "which", body: ReactNode) => ReactNode;
}

type State =
  | { readonly k: "idle" }
  | { readonly k: "working"; readonly step: CloudflareSetupStep | "opening" }
  | { readonly k: "choose"; readonly accounts: readonly { readonly id: string; readonly name: string }[] }
  | { readonly k: "not_answering"; readonly baseUrl: string; readonly revokeFailed: boolean }
  | { readonly k: "existing"; readonly guest: boolean; readonly revokeFailed: boolean; readonly confirm?: ReplaceAction }
  | { readonly k: "choose_beacon"; readonly action: ReplaceAction; readonly accountId: string; readonly scripts: readonly string[]; readonly changedAt?: Readonly<Record<string, number>>; readonly confirmAll?: boolean }
  | { readonly k: "confirm_other"; readonly ask: Extract<CloudflareSetupOutcome, { readonly kind: "confirm_other" }> }
  | { readonly k: "ready_with_note"; readonly revokeFailed: boolean; readonly callsOff: boolean }
  | { readonly k: "failed"; readonly reason: CloudflareSetupFailure; readonly revokeFailed: boolean; readonly detail?: string };

export function CloudflareSignIn({ services, copy, onConnected, idPrefix, waiting, layout, onAddDevice, onUseExisting, startNow, onStarted }: CloudflareSignInProps) {
  const [state, setState] = useState<State>(() => (services.isReturn() ? { k: "working", step: "signing_in" } : startNow === true || services.startPending?.() === true ? { k: "working", step: "opening" } : { k: "idle" }));
  const mounted = useRef(true);
  const ran = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const progress = (step: CloudflareSetupStep): void => { if (mounted.current) setState({ k: "working", step }); };
  const settle = (p: Promise<CloudflareSetupOutcome>): void => {
    p.then(
      (o) => {
        if (!mounted.current) return;
        switch (o.kind) {
          case "connected": if (o.revokeFailed || o.callsOff === true) setState({ k: "ready_with_note", revokeFailed: o.revokeFailed, callsOff: o.callsOff === true }); else onConnected(); return;
          case "choose_account": setState({ k: "choose", accounts: o.accounts }); return;
          case "choose_beacon": setState({ k: "choose_beacon", action: o.action, accountId: o.accountId, scripts: o.scripts, ...(o.changedAt === undefined ? {} : { changedAt: o.changedAt }) }); return;
          case "confirm_other": setState({ k: "confirm_other", ask: o }); return;
          case "existing": setState({ k: "existing", guest: o.guest, revokeFailed: o.revokeFailed }); return;
          case "not_answering": setState({ k: "not_answering", baseUrl: o.baseUrl, revokeFailed: o.revokeFailed }); return;
          case "failed": setState({ k: "failed", reason: o.reason, revokeFailed: o.revokeFailed, ...(o.detail === undefined ? {} : { detail: o.detail }) });
        }
      },
      () => { if (mounted.current) setState({ k: "failed", reason: "deploy", revokeFailed: false }); },
    );
  };

  // The return from the sign-in page is finished once, as soon as the page shows.
  useEffect(() => {
    if (startNow === true) onStarted?.();
    if (ran.current) return;
    if (services.isReturn()) { ran.current = true; settle(services.finish(progress)); return; }
    // Pressed already, here or before the page reloaded into a newer version: carry on without a second press.
    if (startNow === true || services.startPending?.() === true) { ran.current = true; start(); }
  }, [services, startNow]);

  // Set up but silent: OM asks again by itself, quietly, so nobody has to. "Check now" stays for the impatient.
  const asked = useRef(0);
  useEffect(() => {
    if (state.k !== "not_answering") { if (state.k !== "working") asked.current = 0; return; }
    if (asked.current >= 40) return;
    const url = state.baseUrl;
    let live = true;
    const timer = setTimeout(() => {
      asked.current += 1;
      services.check(url, () => undefined).then(
        (o) => {
          if (!live || !mounted.current) return;
          settle(Promise.resolve(o));
        },
        () => { if (live && mounted.current) setState({ ...state }); },
      );
    }, 5_000);
    return () => { live = false; clearTimeout(timer); };
  }, [state, services]);

  // Back from the sign-in page can bring this page back as it was left, still "opening": offer the button again.
  useEffect(() => {
    const restored = (e: Event): void => {
      if ((e as PageTransitionEvent).persisted) setState((s) => (s.k === "working" && s.step === "opening" ? { k: "idle" } : s));
    };
    globalThis.addEventListener("pageshow", restored);
    return () => { globalThis.removeEventListener("pageshow", restored); };
  }, []);

  function start(): void {
    setState({ k: "working", step: "opening" });
    services.start().then(
      (ok) => { if (!ok && mounted.current) setState({ k: "failed", reason: "start", revokeFailed: false }); },
      () => { if (mounted.current) setState({ k: "failed", reason: "start", revokeFailed: false }); },
    );
  }

  const pick = (choice: ExistingChoice): void => { services.choose?.(choice); start(); };
  const h = `${idPrefix}-cf-h`;
  const startButton = (label: string) => <Button variant="primary" onClick={start}>{label}</Button>;
  if (state.k === "working" && waiting !== undefined) {
    return <Loader label={waiting.label} status={state.step === "opening" ? copy.opening : copy.steps[state.step]} lines={waiting.lines} start={0} overlay={waiting.overlay} />;
  }
  const body = (
    <section className="om-onb__easy" aria-labelledby={h} data-cloudflare-signin="" data-state={state.k}>
      <h3 id={h} className="om-visually-hidden">{copy.heading}</h3>
      {state.k === "idle" ? (
        <SetupChoice primary label={copy.start} line={copy.line} info={[copy.intro, copy.permission, ...(services.asksForCalls === true ? [copy.calls] : []), ...(services.asksForStorage === true ? [copy.storage] : []), copy.account]} infoLabel={copy.learnMore} onChoose={() => { services.forgetChoice?.(); start(); }} />
      ) : null}
      {state.k === "working" ? <Text as="p" role="status">{state.step === "opening" ? copy.opening : copy.steps[state.step]}</Text> : null}
      {state.k === "choose" ? (
        <>
          <Text as="p">{copy.chooseIntro}</Text>
          <ul className="om-onb__accounts" aria-label={copy.chooseHeading}>
            {state.accounts.map((a) => (
              <li key={a.id}><Button onClick={() => { setState({ k: "working", step: "deploying" }); settle(services.finish(progress, a.id)); }}>{copy.use(a.name)}</Button></li>
            ))}
          </ul>
        </>
      ) : null}
      {state.k === "choose_beacon" && state.confirmAll === true ? (
        <>
          <Text as="h3" size="md" weight="bold">{copy.existing.choose.all.heading}</Text>
          <ul className="om-onb__beacon-names" aria-label={copy.existing.choose.all.heading}>
            {state.scripts.map((name) => <li key={name} className="om-onb__beacon-name" translate="no">{name}</li>)}
          </ul>
          <Text as="p" role="status">{copy.existing.choose.all.body}</Text>
          <div className="om-onb__actions"><Button variant="danger" onClick={() => { const { accountId, scripts } = state; setState({ k: "working", step: "deploying" }); settle(services.finish(progress, accountId, undefined, undefined, scripts)); }}>{copy.existing.choose.all.yes}</Button></div>
          <div className="om-onb__actions"><Button variant="quiet" onClick={() => { setState({ ...state, confirmAll: false }); }}>{copy.existing.choose.all.no}</Button></div>
        </>
      ) : null}
      {state.k === "choose_beacon" && state.confirmAll !== true ? (
        <>
          {layout === undefined ? <Text as="h3" size="md" weight="bold">{copy.existing.choose.heading}</Text> : null}
          <Text as="p" role="status">{copy.existing.choose.body[state.action]}</Text>
          <ul className="om-onb__accounts" aria-label={copy.existing.choose.heading}>
            {[...state.scripts].sort((x, y) => (state.changedAt?.[y] ?? 0) - (state.changedAt?.[x] ?? 0)).map((name, i) => {
              const at = state.changedAt?.[name];
              return (
                <li key={name}>
                  <button type="button" className="om-onb__beacon" data-danger={state.action === "start_over" ? "" : undefined}
                    onClick={() => { setState({ k: "working", step: "deploying" }); settle(services.finish(progress, state.accountId, name)); }}>
                    <span className="om-onb__beacon-when">{at === undefined ? copy.existing.choose.nth(i + 1) : copy.existing.choose.changed(at)}</span>{" "}
                    <span className="om-onb__beacon-name" translate="no">{name}</span>{" "}
                    <span className="om-onb__beacon-act">{copy.existing.choose.pick[state.action]}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="om-onb__actions"><Button variant="danger" onClick={() => { setState({ ...state, confirmAll: true }); }}>{copy.existing.choose.all.button}</Button></div>
          {services.decline === undefined ? null : (
            <div className="om-onb__actions"><Button variant="quiet" onClick={() => {
              const no = services.decline;
              if (no === undefined) return;
              setState({ k: "working", step: "checking" });
              // Nothing was changed, so this is a plain way back; only a permission that could not be handed back is worth saying.
              no().then((o) => { if (!mounted.current) return; if (o.kind === "failed" && !o.revokeFailed) setState({ k: "idle" }); else settle(Promise.resolve(o)); },
                () => { if (mounted.current) setState({ k: "idle" }); });
            }}>{copy.existing.choose.back}</Button></div>
          )}
        </>
      ) : null}
      {state.k === "confirm_other" ? (
        <>
          <Text as="h3" size="md" weight="bold">{copy.existing.other.heading}</Text>
          <Text as="p" role="status">{copy.existing.other.body(state.ask.here, state.ask.before)}</Text>
          <Text as="p">{copy.existing.confirm[state.ask.action].body}</Text>
          <div className="om-onb__actions"><Button variant={state.ask.action === "start_over" ? "danger" : "primary"} onClick={() => { const { accountId, script } = state.ask; setState({ k: "working", step: "deploying" }); settle(services.finish(progress, accountId, script, true)); }}>{copy.existing.act[state.ask.action](state.ask.script)}</Button></div>
          {services.decline === undefined ? null : <div className="om-onb__actions"><Button variant="quiet" onClick={() => { const no = services.decline; if (no !== undefined) settle(no()); }}>{copy.existing.other.no}</Button></div>}
        </>
      ) : null}
      {state.k === "existing" && state.confirm !== undefined ? (
        <>
          <Text as="h3" size="md" weight="bold">{copy.existing.confirm[state.confirm].heading}</Text>
          <Text as="p" role="status">{copy.existing.confirm[state.confirm].body}</Text>
          <div className="om-onb__actions"><Button variant={state.confirm === "start_over" ? "danger" : "primary"} onClick={() => { pick(state.confirm ?? "recover"); }}>{copy.existing.confirm[state.confirm].yes}</Button></div>
          <div className="om-onb__actions"><Button variant="quiet" onClick={() => { setState({ k: "existing", guest: state.guest, revokeFailed: state.revokeFailed }); }}>{copy.existing.confirm[state.confirm].no}</Button></div>
        </>
      ) : null}
      {state.k === "existing" && state.confirm === undefined ? (
        <>
          {layout === undefined ? <Text as="h3" size="md" weight="bold">{copy.existing.heading}</Text> : null}
          <Text as="p" role="status">{state.guest ? copy.existing.guestBody : copy.existing.body}</Text>
          {state.guest ? (
            <>
              {onUseExisting === undefined ? null : <div className="om-onb__actions"><Button variant="primary" onClick={onUseExisting}>{copy.existing.guestUseExisting}</Button></div>}
              <div className="om-onb__actions"><Button variant={onUseExisting === undefined ? "primary" : "quiet"} onClick={() => { pick("separate"); }}>{copy.existing.guestFinish}</Button></div>
            </>
          ) : (
            <>
              <div className="om-onb__group-actions">
                <Text as="p" size="sm" tone="secondary">{copy.existing.addHint}</Text>
                <div className="om-onb__actions"><Button variant="primary" onClick={() => { if (onAddDevice === undefined) pick("link"); else onAddDevice(); }}>{copy.existing.add}</Button></div>
              </div>
              <div className="om-onb__group-actions">
                <div className="om-onb__actions"><Button variant="quiet" onClick={() => { setState({ ...state, confirm: "recover" }); }}>{copy.existing.lost}</Button></div>
                <div className="om-onb__actions"><Button variant="quiet" onClick={() => { setState({ ...state, confirm: "start_over" }); }}>{copy.existing.startOver}</Button></div>
                <div className="om-onb__actions"><button type="button" className="om-onb__others-toggle" onClick={() => { pick("separate"); }}>{copy.existing.separate}</button></div>
              </div>
            </>
          )}
          {state.revokeFailed ? <Text as="p" role="note">{copy.revokeFailed}</Text> : null}
        </>
      ) : null}
      {state.k === "not_answering" ? (
        <>
          <Text as="p" role="status">{copy.notAnswering}</Text>
          <Text as="p" size="sm" tone="secondary" translate="no">{copy.address(state.baseUrl)}</Text>
          {state.revokeFailed ? <Text as="p" role="note">{copy.revokeFailed}</Text> : null}
          <div className="om-onb__actions">
            <Button variant="primary" onClick={() => { const url = state.baseUrl; setState({ k: "working", step: "checking" }); settle(services.check(url, progress)); }}>{copy.checkAgain}</Button>
          </div>
        </>
      ) : null}
      {state.k === "ready_with_note" ? (
        <>
          <Text as="p" role="status">{copy.ready}</Text>
          {state.callsOff ? <Text as="p" role="note">{copy.callsOff}</Text> : null}
          {state.revokeFailed ? <Text as="p" role="note">{copy.revokeFailed}</Text> : null}
          <div className="om-onb__actions"><Button variant="primary" onClick={onConnected}>{copy.continue}</Button></div>
        </>
      ) : null}
      {state.k === "failed" ? (
        <>
          <Text as="p" role="alert">{copy.failed[state.reason]}</Text>
          {state.detail === undefined ? null : (
            <details className="om-onb__details">
              <summary>{copy.details}</summary>
              <Text as="p" size="sm" tone="secondary" translate="no" className="om-onb__details-text">{state.detail}</Text>
            </details>
          )}
          {state.revokeFailed ? <Text as="p" role="note">{copy.revokeFailed}</Text> : null}
          {/* Trying again cannot help when this browser cannot reach the vendor at all; the other way is right below. */}
          {state.reason === "blocked" ? null : <div className="om-onb__actions">{startButton(copy.again)}</div>}
          {layout === undefined ? null : <div className="om-onb__actions"><Button variant="quiet" onClick={() => { setState({ k: "idle" }); }}>{copy.back}</Button></div>}
        </>
      ) : null}
    </section>
  );
  return layout === undefined ? body : layout(state.k === "idle" ? "idle" : state.k === "existing" ? "existing" : state.k === "choose_beacon" ? "which" : "attention", body);
}
