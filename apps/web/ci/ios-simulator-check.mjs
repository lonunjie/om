// SPDX-License-Identifier: MPL-2.0
// Smoke check in real Mobile Safari on a booted iOS Simulator, run by .github/workflows/ios-simulator.yml over Apple's
// own safaridriver: Say hi, the Home Screen step (the last one an iPhone browser gets, ADR-UIUX-0029), Copy my invite on an
// invitation, the manifest and layout. Needs the relay-e2e build served on 4177.
// Usage: node apps/web/ci/ios-simulator-check.mjs <simulator udid> <out dir>
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { driver } from "./smoke-flow.mjs";

const [udid, out] = process.argv.slice(2);
if (!udid || !out) throw new Error("usage: ios-simulator-check.mjs <udid> <out dir>");
mkdirSync(out, { recursive: true });
const APP = "http://localhost:4177/";
const WD = "http://127.0.0.1:4444";
// A made-up invitation from "Alice": this step only reads its shape and her name, and carries the link whole.
const INVITE = `${APP}#invite/${"A".repeat(22)}~${"B".repeat(32)}~QWxpY2U`;

async function wd(method, path, body) {
  const res = await fetch(`${WD}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(240_000) });
  const { value } = await res.json();
  if (!res.ok) throw new Error(`${path}: ${value?.error} ${value?.message}`);
  return value;
}

let session;
let d;
// Not execFileSync: a blocked event loop misses safaridriver closing an idle connection, and the next call reuses it ("fetch failed").
const run = promisify(execFile);
const shot = async (name) => { await run("xcrun", ["simctl", "io", udid, "screenshot", join(out, `${name}.png`)]); };
const findings = [];
const layout = async (where) => {
  const l = await d.call("layout");
  console.log(`layout ${where}: ${JSON.stringify(l)}`);
  if (l.scrollsSidewaysBy > 0 || l.controlsOffScreen.length > 0) findings.push(`${where}: ${JSON.stringify(l)}`);
};
let failed;
try {
  // On a just booted Simulator, safaridriver now and then gives up before Safari has started; a second try finds it running.
  const open = () => wd("POST", "/session", { capabilities: { alwaysMatch: { browserName: "safari", platformName: "iOS", "safari:useSimulator": true, "safari:deviceUDID": udid } } });
  let made;
  for (let n = 1; !made; n++) made = await open().catch((e) => { if (n === 3) throw e; console.log("Safari did not start, trying again:", e.message); });
  session = `/session/${made.sessionId}`;
  console.log("Safari", made.capabilities.browserVersion, "on iOS", made.capabilities["safari:platformVersion"] ?? "?");
  d = driver((expression) => wd("POST", `${session}/execute/sync`, { script: `return ${expression};`, args: [] }));
  await wd("POST", `${session}/url`, { url: APP });
  await d.see("^Say hi$", 90_000);
  await shot("1-first-screen");
  await layout("first screen");

  // The first screen is static HTML until the app has loaded, and a press before that does nothing: press again while it shows.
  await d.until("the Home Screen step", async () => {
    if (await d.has("^Put OM on your Home Screen$")) return true;
    await d.call("click", "^Say hi$");
    return false;
  }, 90_000);
  for (const text of ["Three taps and you\u2019re in", "Tap Share, or \u22ef then Share", "Pick Add to Home Screen", "Open OM and say hi"]) await d.seeText(text);
  const noWayPast = async () => {
    for (const re of ["Continue in the browser", "^Not now$", "^Start new$", "^Let's chat$", "Your name"]) {
      if (await d.has(re)) findings.push(`an iPhone browser must go no further than the Home Screen step, but it shows ${re}`);
    }
  };
  await noWayPast();
  await shot("2-home-screen-step");
  await layout("Home Screen step");
  await d.click("^Why the Home Screen$");
  await d.seeText("Your iPhone keeps Safari and the app apart");
  // What Safari reads when a person adds the page to the Home Screen. The Share sheet itself cannot be driven from here.
  const meta = await d.until("manifest", async () => {
    await wd("POST", `${session}/execute/sync`, { script: `
      const icon = document.querySelector('link[rel="apple-touch-icon"]')?.href ?? "";
      const manifest = document.querySelector('link[rel="manifest"]')?.href ?? "";
      Promise.all([fetch(manifest).then((r) => r.json()), icon ? fetch(icon).then((r) => r.status) : 0])
        .then(([m, status]) => { window.__ciMeta = { display: m.display, name: m.name, touchIcon: status }; });`, args: [] });
    return wd("POST", `${session}/execute/sync`, { script: "return window.__ciMeta;", args: [] });
  });
  console.log(`home screen metadata: ${JSON.stringify(meta)}`);
  if (meta.display !== "standalone" || meta.touchIcon !== 200) findings.push(`home screen metadata: ${JSON.stringify(meta)}`);
  console.log("ok Home Screen step");

  // An invitation opened in the browser goes to the same step, with a Copy to carry it into the Home Screen app.
  await wd("POST", `${session}/url`, { url: INVITE });
  await wd("POST", `${session}/refresh`, {}); // the link is held for the tab, so a reload keeps it
  await d.see("^Put OM on your Home Screen$", 90_000);
  await d.seeText("Alice invited you");
  await d.seeText("First, grab your invite");
  await noWayPast();
  await shot("3-invited");
  await layout("invited");
  // WebDriver's own click, not a scripted one: Safari only lets a person's press write to the clipboard.
  const button = await wd("POST", `${session}/element`, { using: "xpath", value: "//button[normalize-space(.)='Copy my invite']" });
  const id = Object.values(button)[0];
  // A just booted Safari shows its own tip over the bottom of the page, and the first press only dismisses it: keep the
  // button clear of it and press again. Count the presses that reach the page, to tell the tip apart from a broken button.
  await wd("POST", `${session}/execute/sync`, { script: "window.__ciTaps = 0; arguments[0].addEventListener('click', () => { window.__ciTaps++; }, true); arguments[0].scrollIntoView({ block: 'start' });", args: [button] });
  let copied = false;
  for (let press = 1; press <= 3 && !copied; press++) {
    await wd("POST", `${session}/element/${id}/click`, {});
    copied = await d.see("^Got it, now add OM$", 10_000).then(() => true, () => false);
  }
  if (copied) {
    await d.until("the invitation on the clipboard", async () => (await run("xcrun", ["simctl", "pbpaste", udid])).stdout === INVITE, 15_000);
  } else {
    const taps = await wd("POST", `${session}/execute/sync`, { script: "return window.__ciTaps;", args: [] });
    if (taps !== 0) throw new Error(`Copy my invite: ${taps} press(es) reached the page, but copying never settled`);
  }
  await shot("4-copied");
  console.log(copied ? "ok invitation copied" : "not covered: Safari's tip took the press");
  if (findings.length > 0) throw new Error(`layout or metadata findings:\n${findings.join("\n")}`);
} catch (e) {
  failed = e;
  try { await shot("failure"); } catch { /* the simulator is gone */ }
  try { console.log("page:", await d.call("describe")); } catch (why) { console.log("page: not reachable:", why.message); }
  writeFileSync(join(out, "failure.txt"), `${e.stack}\n`);
} finally {
  if (session) await wd("DELETE", session).catch(() => undefined);
}
if (failed) { console.error(failed.message, failed.cause ?? ""); process.exit(1); }
process.exit(0);
