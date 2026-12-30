import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConfiguredApp } from "./core/ConfiguredApp";
import { OneWindow, browserWindowTurn } from "./core/OneWindow";
import { watchInviteAddress } from "./invite/pendingInvite";
import { watchTestLinkAddress } from "./review/link";
import { watchOpenedLink } from "./install/openedLink";
import { watchGroupLinkAddress } from "./invite/pendingGroupLink";
import { watchChannelAddress } from "./channels/pendingChannel";
import { browserSignInStore, routeSignInReturn } from "./core/cloudflareSetup";
import { applyWhenIdle, registerServiceWorker } from "./sw/register";
import { startDiagLog, diagLog } from "./core/diagLog";
import { appVersion } from "./core/HelpScreen";
import { announceMountedStatuses, setFileSaver } from "@om/ui";
import { hostFileSaver } from "./core/hostSave";
import { revealOnExpand } from "./core/revealOnExpand";
import { hostBridge } from "@om/web-platform";
import { appReturnUrl } from "./core/appReturn";
import { handleDriveReturn } from "./pool/google";
import { DriveReturnScreen } from "./pool/DriveReturnScreen";
import { AppReturnScreen } from "./core/AppReturnScreen";
import "./landing/landing.css";

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");

// The local diagnostic log (Settings > Help and about): start-up, going on or off line, uncaught errors. Never sent.
startDiagLog(diagLog, appVersion());

// Status lines that appear with their words are said through a region that was there before them.
announceMountedStatuses();

// Whatever a press opens comes into view (ADR-UIUX-0024).
revealOnExpand();

// Google's answer to a Drive sign-in (ADR-0428): handed to the window that asked, or offered back to the Android app.
const driveBack = handleDriveReturn(location.href, hostBridge() !== undefined, (url) => { history.replaceState(history.state, "", url); });

// An invitation link opened in this tab: read the token from the address fragment before anything renders.
// The whole link is remembered first, for an iPhone that has to carry it to the Home Screen app (ADR-UIUX-0029).
watchOpenedLink();
watchInviteAddress();
watchTestLinkAddress(window, import.meta.env.VITE_OM_ALLOW_LOOPBACK_RELAY === "1");
watchGroupLinkAddress();
watchChannelAddress();
// Back from the Cloudflare sign-in started in Settings (ADR-0349): reopen Settings > Message delivery, where the setup finishes.
const signInStore = browserSignInStore();
if (signInStore !== undefined) routeSignInReturn(signInStore, location, (url) => { history.replaceState(history.state, "", url); });

// Production: the real Core over the device vault, connected to the Home named by configuration (a stored choice, else the
// build default VITE_OM_RELAY_URL). With none configured the app says so ("Not connected to a provider") and queues
// locally; it never fakes a provider. The landing page opens the first run.
// Statically dead in a plain production build (DEV is false, the flags are unset), so the harness and the e2e
// loopback are never bundled.
if (driveBack?.kind === "window") {
  createRoot(root).render(<StrictMode><DriveReturnScreen /></StrictMode>);
  window.close();
} else if (driveBack?.kind === "app") {
  createRoot(root).render(<StrictMode><AppReturnScreen href={driveBack.url} /></StrictMode>);
} else if (import.meta.env.DEV || import.meta.env.VITE_OM_DEV_HARNESS === "1") {
  void import("./dev/main.dev").then((m) => { m.mountDev(root); });
} else if (import.meta.env.VITE_OM_SCOPE_ENGINES === "1") {
  // Engineering build only (ADR-0299): the scoped services over the engineering Core. Refused in any non-dev build (vite.config.ts).
  void import("./dev/main.engineering").then((m) => m.mountEngineering(root));
} else if (import.meta.env.VITE_OM_E2E_CORE === "1") {
  void import("./dev/main.e2e-core").then((m) => { m.mountE2eCore(root); });
} else {
  setFileSaver(hostFileSaver());
  const back = appReturnUrl(window.location.href, hostBridge() !== undefined);
  void registerServiceWorker({ onUpdateReady: (apply) => { applyWhenIdle(apply); } });
  const turn = back === undefined ? browserWindowTurn() : undefined;
  createRoot(root).render(
    <StrictMode>
      {turn === undefined ? <AppReturnScreen href={back ?? ""} /> : <OneWindow turn={turn}><ConfiguredApp banner={import.meta.env.VITE_OM_ALLOW_LOOPBACK_RELAY === "1" ? <div className="om-dev-banner" role="note">E2E LOCAL RELAY, NOT PRODUCTION (OM-E2E-LOOPBACK-RELAY-NOT-FOR-PRODUCTION).</div> : undefined} pollMs={import.meta.env.VITE_OM_ALLOW_LOOPBACK_RELAY === "1" ? 400 : undefined} /></OneWindow>}
    </StrictMode>,
  );
}
