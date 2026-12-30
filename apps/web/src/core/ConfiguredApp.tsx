// RealApp with its provider resolved from configuration (see providerConfig.ts). Until the choice is known nothing starts,
// so the Core is never opened first against "no provider" and then switched. No provider configured: RealApp gets `null`
// and shows the "Not connected to a provider" state. Settings > Your Home saves a choice; `reconnect` re-resolves it,
// which restarts the Core against the new Home (the identities are locked again, so the user unlocks once more).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { browserVaultEnv } from "@om/web-platform";
import { Text } from "@om/ui";
import { createWebDeviceVault } from "@om/web-platform";
import { testerCopy } from "../copy/en";
import { setPendingGroupLink, usePendingGroupLink } from "../invite/pendingGroupLink";
import { clearPendingInvite, usePendingInvite } from "../invite/pendingInvite";
import { groupLinkHost, inviteBeacon } from "../join/guest";
import { setPendingTestLink, testLinkFromFragment, usePendingTestLink } from "../review/link";
import { TesterFrame, TesterWait } from "../review/screens";
import { forgetTester, joinAsTester, onlyBeacon, readTester, testerEnded } from "../review/tester";
import { createProfileRegistry } from "./registry";
import { appStrings as t } from "../copy/en";
import { forgetAbandonedBeacon } from "./existingBeacon";
import { createLeaving } from "./leaving";
import { createHomeSettings } from "./homeSettings";
import { createHomesProviderFor, resolveHomeSet, type HomeSet, type HomesProvider, type ProviderChoice, type ProviderEnv } from "./providerConfig";
import { RealApp } from "./RealApp";
import { createRelaySetup } from "./relaySetup";
import { createJoinHost, setJoinHost } from "../join/host";
import { setGroupPassEnv, topUpPasses } from "../join/guest";
import { browserSignInHost } from "./cloudflareSetup";
import { updateBeforeLeaving } from "../sw/register";
import { TRUST_ROOT } from "../sw/trust-root";
import { browserAlerts, retireBrowserPush } from "./alertsHost";

type Resolved = { readonly k: "pending" } | { readonly k: "ready"; readonly provider: HomesProvider | null; readonly choice: ProviderChoice | null; readonly set: HomeSet | null; readonly env: ProviderEnv | undefined };

export function ConfiguredApp({ banner, pollMs }: { readonly banner?: ReactNode | undefined; readonly pollMs?: number | undefined }) {
  const [state, setState] = useState<Resolved>({ k: "pending" });
  const previousProvider = useRef<HomesProvider | null>(null);
  const [generation, setGeneration] = useState(0);
  const reconnect = useCallback(() => { setState({ k: "pending" }); setGeneration((g) => g + 1); }, []);
  useEffect(() => {
    const life = { live: true };
    void (async () => {
      const vault = browserVaultEnv("OM");
      let provider: HomesProvider | null = null;
      let choice: ProviderChoice | null = null;
      let set: HomeSet | null = null;
      let env: ProviderEnv | undefined;
      if (vault !== undefined) {
        env = {
          indexedDB: vault.indexedDB,
          buildUrl: import.meta.env.VITE_OM_RELAY_URL,
          allowLoopbackHttp: import.meta.env.VITE_OM_ALLOW_LOOPBACK_RELAY === "1",
        };
        const tester = readTester(); // a test account talks to its review Beacon alone (ADR-0461)
        if (tester !== null) env = { ...env, fetch: onlyBeacon(tester.beacon) };
        try {
          await forgetAbandonedBeacon(env);
          set = await resolveHomeSet(env);
          const main = set?.homes[0];
          choice = set === null || main === undefined ? null : { config: main.config, source: set.source };
          provider = set === null ? null : await createHomesProviderFor(env, set);
        } catch { provider = null; choice = null; set = null; } // an unreadable config store means "not configured", never a guess
      }
      if (life.live) {
        const previous = previousProvider.current;
        if (previous !== null && previous.baseUrl !== provider?.baseUrl) void retireBrowserPush(previous.push);
        previousProvider.current = provider;
        setState({ k: "ready", provider, choice, set, env });
      }
    })();
    return () => { life.live = false; };
  }, [generation]);
  // A replaced or unmounted provider closes its wake sockets and stops listening to the page.
  useEffect(() => () => { if (state.k === "ready") state.provider?.dispose(); }, [state]);
  const home = useMemo(
    () => (state.k === "ready" && state.env !== undefined ? createHomeSettings({ env: state.env, choice: state.choice, set: state.set, provider: state.provider, deployUrl: import.meta.env.VITE_OM_RELAY_DEPLOY_URL, reconnect, signIn: browserSignInHost(import.meta.env, TRUST_ROOT, updateBeforeLeaving) }) : undefined),
    [state, reconnect],
  );
  // Joining on an inviter's service, and keeping passes ready for our own invites (ADR-0354).
  useEffect(() => {
    if (state.k !== "ready" || state.env === undefined) { setJoinHost(undefined); void setGroupPassEnv(null); return; }
    setJoinHost(createJoinHost(state.env, reconnect));
    const main = state.choice?.config.baseUrl;
    if (main !== undefined && readTester() === null) { // a test account hands out no guest places
      const pool = { baseUrl: main, indexedDB: state.env.indexedDB, ...(state.env.fetch === undefined ? {} : { fetch: state.env.fetch }) };
      void topUpPasses(pool).then(() => setGroupPassEnv(pool)).catch(() => undefined);
    }
  }, [state, reconnect]);
  const relaySetup = useMemo(
    () => (state.k === "ready" && state.env !== undefined ? createRelaySetup({ env: state.env, baseUrl: state.choice?.config.baseUrl, deployUrl: import.meta.env.VITE_OM_RELAY_DEPLOY_URL, reconnect, signIn: browserSignInHost(import.meta.env, TRUST_ROOT, updateBeforeLeaving) }) : undefined),
    [state, reconnect],
  );
  const leaving = useMemo(
    () => (state.k === "ready" && state.env !== undefined ? createLeaving({ env: state.env, set: state.set, reconnect, signIn: browserSignInHost(import.meta.env, TRUST_ROOT, updateBeforeLeaving) }) : undefined),
    [state, reconnect],
  );
  // A push told the page to look (the service worker's opaque wake, ADR-0210): collect now, as a wake from the Home would.
  useEffect(() => {
    if (state.k !== "ready" || state.provider === null || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const p = state.provider;
    const on = (e: MessageEvent): void => { if ((e.data as { type?: unknown } | null)?.type === "om.sw/wake") p.nudge(); };
    navigator.serviceWorker.addEventListener("message", on);
    return () => { navigator.serviceWorker.removeEventListener("message", on); };
  }, [state]);
  const alerts = useMemo(() => {
    if (state.k !== "ready") return undefined;
    const p = state.provider;
    return (profileCount: () => number) => browserAlerts(p, profileCount);
  }, [state]);
  const tester = state.k === "ready" ? readTester() : null;
  const loopback = import.meta.env.VITE_OM_ALLOW_LOOPBACK_RELAY === "1";
  const testFragment = usePendingTestLink();
  const testLink = testFragment === null ? null : testLinkFromFragment(testFragment, loopback);
  // Whether the Beacon says this test account is over: asked at start, on coming back to the app and now and then.
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    if (state.k !== "ready" || state.env === undefined || tester === null) { setEnded(false); return; }
    const env = state.env, beacon = tester.beacon;
    const life = { live: true };
    const look = (): void => { if (document.visibilityState !== "hidden") void testerEnded(env, beacon).then((over) => { if (life.live && over) setEnded(true); }, () => undefined); };
    look();
    const timer = setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => { life.live = false; clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [state, tester?.beacon]);
  // A test account refuses an invitation or group link that names another Beacon (the fetch above could not reach it either).
  const invite = usePendingInvite();
  const groupLink = usePendingGroupLink();
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (tester === null) return;
    const other = (beacon: string | null | undefined): boolean => beacon != null && beacon !== tester.beacon;
    if (invite !== null && other(inviteBeacon(invite, loopback))) { clearPendingInvite(); setRefused(true); }
    if (groupLink !== null && other(groupLinkHost(groupLink, loopback)?.beacon)) { setPendingGroupLink(null); setRefused(true); }
  }, [tester?.beacon, invite, groupLink, loopback]);
  // A test link opened again while the account lives changes nothing.
  useEffect(() => { if (tester !== null && !ended && testFragment !== null) setPendingTestLink(null); }, [tester, ended, testFragment]);
  if (state.k === "pending") return <Text>{t.coreLoading}</Text>;
  if (testLink !== null && testFragment !== null && tester === null && state.env !== undefined) return <TesterStart key={testFragment} env={state.env} fragment={testFragment} link={testLink} chosen={state.choice?.source === "chosen"} onJoined={() => { setPendingTestLink(null); reconnect(); }} />;
  if (ended && tester !== null && state.env !== undefined) {
    const env = state.env;
    return <TesterFrame {...testerCopy.ended} onAction={() => {
      const vault = browserVaultEnv("OM");
      if (vault === undefined) return;
      void forgetTester(env, createWebDeviceVault(vault), createProfileRegistry(env.indexedDB)).then((done) => {
        if (!done) return;
        setPendingTestLink(tester.link);
        globalThis.location.reload();
      });
    }} />;
  }
  const notice = refused ? <>{banner}<p role="status" className="om-notice-bar">{testerCopy.outside}</p></> : banner;
  return <RealApp provider={state.provider} providerEnv={state.env} {...(notice === undefined ? {} : { banner: notice })} {...(pollMs === undefined ? {} : { pollMs })} {...(home === undefined ? {} : { home })} {...(alerts === undefined ? {} : { alerts })} {...(relaySetup === undefined ? {} : { relaySetup })} {...(leaving === undefined ? {} : { leaving })} />;
}

/** A test link on a device that has not used OM: make the account, with no setup screen. Anywhere else it changes nothing. */
function TesterStart({ env, link, fragment, chosen, onJoined }: { readonly env: ProviderEnv; readonly link: NonNullable<ReturnType<typeof testLinkFromFragment>>; readonly fragment: string; readonly chosen: boolean; readonly onJoined: () => void }) {
  const [state, setState] = useState<"working" | "gone" | "not_fresh">("working");
  const work = useCallback(async (): Promise<void> => {
    if (chosen || (await createProfileRegistry(env.indexedDB).list()).length > 0) { setState("not_fresh"); return; }
    const r = await joinAsTester(env, link, fragment);
    if (r === "unavailable") throw new Error("unavailable");
    if (r === "gone") setState("gone");
    else onJoined();
  }, [env, link, fragment, chosen, onJoined]);
  if (state === "gone") return <TesterFrame {...testerCopy.gone} />;
  if (state === "not_fresh") return <TesterFrame {...testerCopy.notFresh} onAction={() => { setPendingTestLink(null); }} />;
  return <TesterWait work={work} />;
}
