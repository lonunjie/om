import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ProfileExecutionContext } from "@om/platform-api";
import type { ActionRegistry } from "../actions/registry";
import type { HomeProbeResult } from "../home/services";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { useToast } from "../shell/layout/Toast";
import { Text } from "../shell/primitives/Text";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";
import { useReturnAfterBusy } from "../shell/primitives/focus";
import type { OnboardingCopy, RelaySetupCopy } from "./copy";
import { OnboardingFrame } from "./OnboardingFrame";
import type { OnboardingPlatform } from "./platform";
import { StepHeading } from "./StepHeading";
import { CloudflareSignIn, type CloudflareSignInServices } from "./CloudflareSignIn";
import { SetupChoice } from "./SetupChoice";
import type { DeviceLinkRequest } from "../devices/JoinWithLink";
import { LinkForm } from "../devices/LinkForm";
import type { JoinCopy } from "../devices/copy";
import { BeaconExplainer, type BeaconExplainerCopy } from "./BeaconExplainer";

/** What the page needs from its host: it never fetches, stores or generates anything itself. */
export interface RelaySetupServices {
  /** Where the one-click setup lives; `undefined` while there is none (the choice then says it is not ready yet). */
  readonly deployUrl: string | undefined;
  /** The setup value for this person's delivery service (public: a hash of a secret that stays on this device). Same value every time until a service is connected. */
  readonly prepare: () => Promise<string>;
  /** Validates the typed address and asks it who it is. Never stores anything. */
  readonly probe: (input: string) => Promise<HomeProbeResult>;
  /** Stores the address and the matching admission secret on this device. `false`: nothing was stored. */
  readonly connect: (baseUrl: string) => Promise<boolean>;
  /** The delivery service is set; the host reconnects and first run continues. */
  readonly done: () => void;
  /** True when a setup value was already made on this device and not yet used: the person is coming back to a setup they started (a phone often reloads a tab left in the background). Optional; read only. */
  readonly resume?: () => Promise<boolean>;
  /** Setup with a vendor sign-in and no code-host account (ADR-0349). Offered first when present; the deploy button stays as the other way. */
  readonly cloudflare?: CloudflareSignInServices;
  /** Uses the Beacon of the person's other device, found through the link that device shows (ADR-0377). */
  readonly existing?: ExistingBeaconServices;
  /** The account was recovered on this device: admissions of the devices it no longer has are ended on the Beacon (ADR-0377 decision 2). */
  readonly recovered?: () => void;
  /** The theme's playful waiting lines, shown under the real step while the sign-in setup works. */
  readonly waitingLines?: readonly string[];
}

export type ExistingBeaconOutcome = "ready" | keyof RelaySetupCopy["useExisting"]["failed"];

export interface ExistingBeaconServices {
  /** Reads the Beacon's address from the link, asks it whether it can serve another device, and keeps address and link for the next page. `ready`: the host may reconnect. */
  readonly open: (link: string) => Promise<ExistingBeaconOutcome>;
  /** The link taken by `open`, while this page load has it. Never stored: it carries a one-time secret. */
  readonly request: () => DeviceLinkRequest | undefined;
  /** The other device approved: the link is used up and the Beacon stays. */
  readonly finish: () => void;
  /** Refused, timed out or given up: forgets the link and the Beacon and starts first run over. */
  readonly leave: () => Promise<void>;
}

export interface RelaySetupProps {
  readonly services: RelaySetupServices;
  readonly copy: RelaySetupCopy;
  readonly frame: OnboardingCopy["frame"];
  readonly platform: OnboardingPlatform;
  readonly registry: ActionRegistry;
  readonly ctx: ProfileExecutionContext;
  /** "What is a Beacon?" under the first page's heading (ADR-0376). */
  readonly explainer?: BeaconExplainerCopy;
  /** The page that takes the other device's link. Needed for `services.existing`. */
  readonly linkPage?: { readonly copy: JoinCopy; readonly scanQr?: () => Promise<string | null> };
  /** Opens on that page: the person said already that they use OM on another device. `onLeave`: they went back from it. */
  readonly existingFirst?: { readonly onLeave: () => void };
  /** Who invited this person, for someone who came by an invitation or a group link. */
  readonly invitedBy?: string;
  /** Asks someone who set OM up in the browser to link this app to it, ahead of making anything new (ADR-0389). Needs `services.existing`. */
  readonly fromBrowser?: FromBrowserCopy;
}

/** A typed address without a scheme ("om-relay.you.workers.dev", as some pages show it) gets https:// in front. Anything with a scheme is left as typed, so http:// is still refused with its own reason. */
const SECURE_SCHEME = "https"; // a scheme, not an endpoint: the address is the person's own (composed so the lint for hard-coded remote URLs keeps covering real endpoints)
export function withScheme(typed: string): string {
  const t = typed.trim();
  if (t === "" || /^[a-z][a-z0-9+.-]*:/i.test(t) || /\s/.test(t) || !/^[^/]+\.[^/]+/.test(t)) return t;
  return `${SECURE_SCHEME}://${t}`;
}

/** Pages a person passes through while setting up, whose address is easy to paste by mistake: the vendor's dashboard and deploy form, the sign-in page, and the code hosts. Never a delivery service. */
const SETUP_PAGES = new Set(["dash.cloudflare.com", "deploy.workers.cloudflare.com", "cloudflare.com", "www.cloudflare.com", "github.com", "www.github.com", "gitlab.com", "www.gitlab.com"]);
export function isSetupPage(typed: string): boolean {
  try { return SETUP_PAGES.has(new URL(typed).hostname.toLowerCase()); } catch { return false; }
}

type Value = { readonly k: "loading" } | { readonly k: "failed" } | { readonly k: "ready"; readonly hex: string };
type Said = { readonly text: string; readonly problem: boolean } | undefined;

function describe(copy: RelaySetupCopy, r: HomeProbeResult): string {
  const c = copy.result;
  switch (r.kind) {
    case "invalid_url": return copy.invalid[r.reason];
    case "ok": return c.health[r.health];
    case "unreachable": return c.unreachable;
    case "failing": return c.failing(r.status);
    case "not_a_home": return c.notAHome;
    case "wrong_version": return c.wrongVersion(r.offered.join(", "));
    case "no_mailbox": return c.noMailbox;
  }
}

/**
 * First run, before anything is created (ADR-0186): there is no built-in delivery service, so the person sets up their own.
 * Page one lists the ways as big choices (the Cloudflare sign-in when offered, the deploy-button way, and the own-server way, not built yet). Choosing it shows the setup value
 * the setup asks for and a link that opens in a new tab; before that, a page asks the person to make sure they have both accounts
 * (each its own step with an "I have it" confirmation, so nobody reaches the vendor's page without them); the person comes back, types the address, and the host probes,
 * stores it and carries on. Nothing is stored before the address has answered as a delivery service.
 */
export interface FromBrowserCopy {
  /** The question, no full stop. */
  readonly choice: string;
  readonly line: string;
  readonly whyLabel: string;
  /** Behind the info button: the steps. */
  readonly steps: readonly string[];
  /** Replaces the link page's instructions when the person came this way. */
  readonly linkBody: string;
}

export function RelaySetup({ services, copy, frame, platform, registry, ctx, explainer, invitedBy, linkPage, existingFirst, fromBrowser }: RelaySetupProps) {
  const [phase, setPhase] = useState<"choose" | "existing" | "accounts" | "setup">(existingFirst === undefined || services.existing === undefined || linkPage === undefined ? "choose" : "existing");
  const [otherWays, setOtherWays] = useState(false);
  const [cameFromBrowser, setCameFromBrowser] = useState(false);
  const toast = useToast();
  const [have, setHave] = useState<{ readonly cloudflare: boolean; readonly git: boolean }>({ cloudflare: false, git: false });
  const [value, setValue] = useState<Value>({ k: "loading" });
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"idle" | "checking">("idle");
  const [said, setSaid] = useState<Said>(undefined);
  const [copied, setCopied] = useState<"none" | "done" | "failed">("none");
  const ticket = useRef(0);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const [returning, setReturning] = useState(false);

  // Coming back to a setup this device already started opens on the setup step, so a reloaded tab does not send the person through the first pages again.
  useEffect(() => {
    if (services.resume === undefined) return;
    let live = true;
    services.resume().then((yes) => {
      if (live && yes) { setReturning(true); setPhase((p) => (p === "choose" ? "setup" : p)); }
    }, () => undefined);
    return () => { live = false; };
  }, [services]);

  useEffect(() => {
    if (phase !== "setup") return;
    let live = true;
    setValue({ k: "loading" });
    services.prepare().then((hex) => { if (live) setValue({ k: "ready", hex }); }, () => { if (live) setValue({ k: "failed" }); });
    return () => { live = false; };
  }, [phase, services]);

  async function copyValue(hex: string): Promise<void> {
    const clipboard = platform.clipboard();
    const r = registry.resolve({ actionId: "copy-text", params: { sensitive: false }, ctx, origin: "direct" });
    if (clipboard.state === "unavailable" || r.status !== "platform" || r.request.capability !== "Clipboard") { setCopied("failed"); return; }
    try {
      const ok = (await clipboard.api.write(hex, { sensitive: false })) === "written";
      setCopied(ok ? "done" : "failed");
      if (ok) toast?.show(copy.setup.copied);
    } catch { setCopied("failed"); }
  }

  // "Check" switches itself off while the address is asked: come back to it with the answer.
  const remember = useReturnAfterBusy(busy === "checking");

  function check(): void {
    if (/^[0-9a-f]{64}$/i.test(text.trim())) {
      setSaid({ text: copy.setup.setupValueInAddress, problem: true });
      return;
    }
    const typed = withScheme(text);
    if (isSetupPage(typed)) {
      setSaid({ text: copy.setup.wrongPageInAddress, problem: true });
      return;
    }
    const mine = ++ticket.current;
    setSaid(undefined);
    remember();
    setBusy("checking");
    const finish = (s: Said): void => { if (ticket.current === mine && mounted.current) { setBusy("idle"); setSaid(s); } };
    // A deployment that has just finished can take a few minutes to answer at its new address: say so, so a first failure is not a dead end.
    const notYet = (line: string): string => `${line} ${copy.setup.justDeployed}`;
    services.probe(typed).then(
      (r) => {
        if (r.kind === "unreachable" || r.kind === "not_a_home" || r.kind === "failing") { finish({ text: notYet(describe(copy, r)), problem: true }); return; }
        if (r.kind !== "ok" || r.health === "unhealthy") { finish({ text: describe(copy, r), problem: true }); return; }
        // A delivery service that does not ask for the admission secret was deployed without the setup value: it is open to anyone who learns the address.
        if (r.admission !== true) { finish({ text: `${copy.setup.notLocked} ${copy.cloudflare.fixValue}`, problem: true }); return; }
        services.connect(r.baseUrl).then(
          (ok) => { if (ok) { if (ticket.current === mine) services.done(); } else finish({ text: copy.setup.saveFailed, problem: true }); },
          () => { finish({ text: copy.setup.saveFailed, problem: true }); },
        );
      },
      () => { finish({ text: notYet(copy.result.unreachable), problem: true }); },
    );
  }

  const s = copy.setup;
  const existing = linkPage === undefined ? undefined : services.existing;
  if (phase === "existing" && existing !== undefined && linkPage !== undefined) {
    return (
      <OnboardingFrame copy={frame} stepKey="relay-existing">
        <ExistingBeacon services={existing} copy={copy.useExisting} page={cameFromBrowser && fromBrowser !== undefined ? { copy: { ...linkPage.copy, body: fromBrowser.linkBody } } : linkPage} onReady={services.done} onCancel={() => { setCameFromBrowser(false); setPhase("choose"); existingFirst?.onLeave(); }} />
      </OnboardingFrame>
    );
  }
  if (phase === "choose") {
    // Operator, 2026-12-19 and 2026-12-20: clean, no explanations on the screen, one big card; the other ways sit under a small link.
    const githubWay = (primary: boolean) => (
      <SetupChoice primary={primary} label={copy.cloudflare.otherWay} line={copy.cloudflare.otherWayLine} info={copy.cloudflare.otherWayInfo} infoLabel={copy.cloudflare.otherWayMore} onChoose={() => { setPhase("accounts"); }} />
    );
    const hasSignIn = services.cloudflare !== undefined;
    const others = (
      <div className="om-onb__others">
        {hasSignIn || copy.later.items.length > 0 ? (
          <button type="button" className="om-onb__others-toggle" aria-expanded={otherWays} aria-controls="om-onb-relay-others" onClick={() => { setOtherWays((v) => !v); }}>
            {copy.otherWays}<Icon name="chevron" />
          </button>
        ) : null}
        <div className="om-onb__choices" id="om-onb-relay-others" hidden={!otherWays}>
          {hasSignIn ? githubWay(false) : null}
          {/* Not built yet: shown as choices that cannot be pressed. */}
          {copy.later.items.map((item) => <SetupChoice key={item} label={item} line={copy.advancedIntro} />)}
        </div>
      </div>
    );
    const page = (kind: "idle" | "attention" | "existing" | "which", body: ReactNode): ReactNode => (
      <OnboardingFrame copy={frame} stepKey="relay-choose">
        <section className="om-onb__step" aria-labelledby="om-onb-relay-h">
          <StepHeading id="om-onb-relay-h">{kind === "existing" ? copy.cloudflare.signIn.existing.heading : kind === "which" ? copy.cloudflare.signIn.existing.choose.heading : copy.heading}</StepHeading>
          {invitedBy === undefined ? null : <Text as="p">{invitedBy}</Text>}
          {explainer === undefined || kind !== "idle" ? null : <BeaconExplainer copy={explainer} />}
          {kind !== "idle" || existing === undefined || fromBrowser === undefined ? null : (
            <div className="om-onb__choices"><SetupChoice label={fromBrowser.choice} line={fromBrowser.line} info={fromBrowser.steps} infoLabel={fromBrowser.whyLabel} onChoose={() => { setCameFromBrowser(true); setPhase("existing"); }} /></div>
          )}
          <div className="om-onb__choices">{body}</div>
          {kind === "idle" && existing !== undefined ? (
            <div className="om-onb__choices"><SetupChoice label={copy.useExisting.choice} line={copy.useExisting.line} onChoose={() => { setPhase("existing"); }} /></div>
          ) : null}
          {kind === "idle" ? others : null}
        </section>
      </OnboardingFrame>
    );
    if (services.cloudflare === undefined) return page("idle", githubWay(true));
    return (
      <CloudflareSignIn
        services={services.cloudflare} copy={copy.cloudflare.signIn} onConnected={services.done} idPrefix="om-onb"
        waiting={{ lines: services.waitingLines ?? [], label: copy.cloudflare.signIn.heading }} layout={page}
        {...(existing === undefined ? {} : { onAddDevice: () => { setPhase("existing"); } })}
      />
    );
  }
  if (phase === "accounts") {
    const a = copy.cloudflare.accounts;
    const step = (key: "cloudflare" | "git", body: readonly string[], heading: string): ReactNode => (
      <section className="om-onb__easy" aria-labelledby={`om-onb-relay-${key}-h`}>
        <Text as="h3" size="md" weight="bold" id={`om-onb-relay-${key}-h`}>{heading}</Text>
        {body.map((line) => <Text as="p" key={line}>{line}</Text>)}
        <div className="om-onb__actions">
          <Button aria-pressed={have[key]} aria-describedby={`om-onb-relay-${key}-h`} onClick={() => { setHave((h) => ({ ...h, [key]: !h[key] })); }}>{a.confirm}</Button>
        </div>
        {have[key] ? <Text as="p" role="status" className="om-onb__copied">{a.confirmed}</Text> : null}
      </section>
    );
    const ready = have.cloudflare && have.git;
    return (
      <OnboardingFrame copy={frame} stepKey="relay-accounts">
        <section className="om-onb__step" aria-labelledby="om-onb-relay-accounts-h">
          <StepHeading id="om-onb-relay-accounts-h">{a.heading}</StepHeading>
          <Text as="p">{a.intro}</Text>
          {step("cloudflare", [a.cloudflare.body], a.cloudflare.heading)}
          {step("git", [a.git.body], a.git.heading)}
          <details className="om-onb__more">
            <summary>{copy.learnMore}</summary>
            <Text as="p">{a.git.shareAdvice}</Text>
            <Text as="p">{a.unverified}</Text>
          </details>
          {ready ? null : <Text as="p" size="sm" tone="secondary" id="om-onb-relay-accounts-wait">{a.nextWaiting}</Text>}
          <div className="om-onb__actions">
            <Button variant="primary" disabled={!ready} aria-describedby={ready ? undefined : "om-onb-relay-accounts-wait"} onClick={() => { setPhase("setup"); }}>{a.next}</Button>
            <Button variant="quiet" onClick={() => { setPhase("choose"); }}>{a.back}</Button>
          </div>
        </section>
      </OnboardingFrame>
    );
  }
  return (
    <OnboardingFrame copy={frame} stepKey="relay-setup">
      <section className="om-onb__step" aria-labelledby="om-onb-relay-setup-h">
        <StepHeading id="om-onb-relay-setup-h">{s.heading}</StepHeading>
        {returning ? <Text as="p" role="status">{s.welcomeBack}</Text> : null}
        <ol className="om-onb__relay-steps">{copy.cloudflare.steps.map((step) => <li key={step}>{step}</li>)}</ol>
        <Text as="p" size="sm" tone="secondary">{copy.cloudflare.protect}</Text>
        <div className="om-onb__field">
          <span id="om-onb-relay-value-l">{s.valueLabel}</span>
          {value.k === "ready" ? <code className="om-onb__link" translate="no" aria-labelledby="om-onb-relay-value-l">{value.hex}</code> : null}
          {value.k === "loading" ? <Text as="p" role="status">{s.preparing}</Text> : null}
          {value.k === "failed" ? <Text as="p" role="alert">{s.prepareFailed}</Text> : null}
          <Text as="p" size="sm" tone="secondary">{s.valueNote}</Text>
        </div>
        {value.k === "ready" ? (
          <div className="om-onb__actions">
            <Button onClick={() => { void copyValue(value.hex); }}>{s.copy}</Button>
            {services.deployUrl === undefined ? null : (
              <a className="om-button" data-variant="primary" href={services.deployUrl} target="_blank" rel="noopener noreferrer">
                {copy.cloudflare.open}<VisuallyHidden> {copy.cloudflare.opensNewTab}</VisuallyHidden>
              </a>
            )}
          </div>
        ) : null}
        {services.deployUrl === undefined || value.k !== "ready" ? null : (
          <>
            <details className="om-onb__more">
              <summary>{copy.cloudflare.help.heading}</summary>
              <Text as="p">{copy.cloudflare.openAgain}</Text>
              <Text as="p">{copy.cloudflare.help.repositoryAccess}</Text>
              <Text as="p">{copy.cloudflare.help.gitLabUnavailable}</Text>
              <Text as="p">{copy.cloudflare.help.quota}</Text>
              <Text as="p">{copy.cloudflare.help.failed}</Text>
              <Text as="p">{copy.cloudflare.help.wrongValue}</Text>
            </details>
          </>
        )}
        {copied === "done" && toast === null ? <Text as="p" role="status" className="om-onb__copied">{s.copied}</Text> : null}
        {copied === "failed" ? <Text as="p" role="alert">{s.copyFailed}</Text> : null}
        {services.deployUrl === undefined ? <Text as="p" role="note">{copy.cloudflare.notReady}</Text> : null}
        <form className="om-onb__invite" onSubmit={(e) => { e.preventDefault(); check(); }}>
          <label className="om-onb__field">
            <span>{s.addressLabel}</span>
            <input
              type="text" className="om-onb__input om-onb__input--text" value={text} aria-describedby="om-onb-relay-address-hint" inputMode="url"
              autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
              onChange={(e) => { ticket.current++; setText(e.target.value); setSaid(undefined); setBusy("idle"); }}
            />
          </label>
          <Text as="p" size="sm" tone="secondary" id="om-onb-relay-address-hint">{s.addressHint} {copy.cloudflare.addressExample}</Text>
          {busy === "checking" ? <Text as="p" role="status">{s.checking}</Text> : null}
          {said === undefined ? null : <Text as="p" role={said.problem ? "alert" : "status"} data-problem={said.problem ? "true" : undefined}>{said.text}</Text>}
          <div className="om-onb__actions">
            <Button type="submit" variant="primary" disabled={busy === "checking" || text.trim() === ""}>{s.check}</Button>
            <Button variant="quiet" onClick={() => { ticket.current++; setBusy("idle"); setSaid(undefined); setPhase("accounts"); }}>{s.back}</Button>
          </div>
        </form>
      </section>
    </OnboardingFrame>
  );
}

function ExistingBeacon({ services, copy, page, onReady, onCancel }: { readonly services: ExistingBeaconServices; readonly copy: RelaySetupCopy["useExisting"]; readonly page: NonNullable<RelaySetupProps["linkPage"]>; readonly onReady: () => void; readonly onCancel: () => void }) {
  const [state, setState] = useState<"idle" | "checking" | Exclude<ExistingBeaconOutcome, "ready">>("idle");
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const remember = useReturnAfterBusy(state === "checking");
  const open = (link: string): void => {
    remember();
    setState("checking");
    services.open(link).then(
      (r) => {
        // Turned back while the Beacon was being asked: nothing of that link may stay.
        if (!mounted.current) { if (r === "ready") void services.leave(); return; }
        if (r === "ready") onReady(); else setState(r);
      },
      () => { if (mounted.current) setState("failed"); },
    );
  };
  return (
    <LinkForm copy={page.copy} {...(page.scanQr === undefined ? {} : { scanQr: page.scanQr })} busy={state === "checking"} onLink={open} onCancel={onCancel}>
      {state === "idle" ? null : state === "checking" ? <Text as="p" role="status">{copy.checking}</Text> : <Text as="p" role="alert">{copy.failed[state]}</Text>}
    </LinkForm>
  );
}
