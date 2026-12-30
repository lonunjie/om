// SPDX-License-Identifier: MPL-2.0
// Smoke check in real Mobile Safari on a booted iOS Simulator, run by .github/workflows/ios-simulator.yml over Apple's
// own safaridriver: the Home Screen step, first run, a message through the local test Beacon, and layout.
// Needs the relay-e2e build served on 4177 and the test Beacon on 8788.
// Usage: node apps/web/ci/ios-simulator-check.mjs <simulator udid> <out dir>
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { driver, sendMessage, walkSetup } from "./smoke-flow.mjs";

const [udid, out] = process.argv.slice(2);
if (!udid || !out) throw new Error("usage: ios-simulator-check.mjs <udid> <out dir>");
mkdirSync(out, { recursive: true });
const APP = "http://localhost:4177/";
const WD = "http://127.0.0.1:4444";

async function wd(method, path, body) {
  const res = await fetch(`${WD}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(240_000) });
  const { value } = await res.json();
  if (!res.ok) throw new Error(`${path}: ${value?.error} ${value?.message}`);
  return value;
}

let session;
let d;
// Not execFileSync: a blocked event loop misses safaridriver closing an idle connection, and the next call reuses it ("fetch failed").
const shot = async (name) => { await promisify(execFile)("xcrun", ["simctl", "io", udid, "screenshot", join(out, `${name}.png`)]); };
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
  await d.noPasskeys();
  await shot("1-first-screen");
  await layout("first screen");

  await d.click("^Say hi$");
  await d.see("^Add OM to your Home Screen first$");
  await shot("2-home-screen-step");
  await layout("Home Screen step");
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
  await d.click("^Continue in the browser anyway$");
  await walkSetup(d, "Alice");
  await shot("3-chats");
  await layout("empty Chats");
  console.log("ok first run");
  await sendMessage(d, async (name) => { await shot(`4-${name}`); await layout(`chat, ${name}`); });
  console.log("ok message sent and received");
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
