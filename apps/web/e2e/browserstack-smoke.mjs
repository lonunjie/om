// SPDX-License-Identifier: MPL-2.0
// Smoke check of a deployed OM web app on BrowserStack Automate, run by .github/workflows/browserstack.yml: real iPhone
// Safari, real Android Chrome and desktop Safari, Edge, Chrome and Firefox, over plain W3C WebDriver (no package needed).
// A released build carries no Beacon address (ADR-0186), so the check stops before anything is set up: an iPhone browser at
// the Home Screen step (ADR-UIUX-0029), the others at the screen that asks for a Beacon. No identity, profile, queue,
// mailbox or invitation is made; the site only serves its own files to a browser BrowserStack clears afterwards.
// Usage: node apps/web/e2e/browserstack-smoke.mjs <target> [https url]
//   BROWSERSTACK_USERNAME, BROWSERSTACK_ACCESS_KEY: required. Never printed.
//   OM_WEBDRIVER_URL: another WebDriver server instead of BrowserStack (a local one needs no keys).
import { driver } from "../ci/smoke-flow.mjs";

// Device, system and browser names as BrowserStack's Selenium docs and samples give them (read 2027-01-01).
const TARGETS = {
  "iphone-safari": { browserName: "safari", device: { deviceName: "iPhone 15", osVersion: "17", realMobile: "true" } },
  "android-chrome": { browserName: "chrome", device: { deviceName: "Samsung Galaxy S23", osVersion: "13.0", realMobile: "true" } },
  "mac-safari": { browserName: "Safari", device: { os: "OS X", osVersion: "Sonoma" } },
  "windows-edge": { browserName: "Edge", device: { os: "Windows", osVersion: "11" } },
  "windows-chrome": { browserName: "Chrome", device: { os: "Windows", osVersion: "11" } },
  "windows-firefox": { browserName: "Firefox", device: { os: "Windows", osVersion: "11" } },
};

const [name, url = "https://omchat.app"] = process.argv.slice(2);
const target = TARGETS[name];
if (!target) throw new Error(`usage: browserstack-smoke.mjs <${Object.keys(TARGETS).join("|")}> [https url]`);
if (new URL(url).protocol !== "https:") throw new Error("the address must be https: the app needs a secure context");

const { BROWSERSTACK_USERNAME: user, BROWSERSTACK_ACCESS_KEY: key, OM_WEBDRIVER_URL: other, GITHUB_RUN_NUMBER: run, GITHUB_SHA: sha } = process.env;
if (!other && (!user || !key)) throw new Error("set BROWSERSTACK_USERNAME and BROWSERSTACK_ACCESS_KEY");
const HUB = other ?? "https://hub-cloud.browserstack.com/wd/hub";
const auth = other ? {} : { authorization: `Basic ${Buffer.from(`${user}:${key}`).toString("base64")}` };

async function wd(method, path, body) {
  const res = await fetch(`${HUB}${path}`, { method, headers: { "content-type": "application/json", ...auth }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(300_000) });
  const text = await res.text();
  let value;
  try { value = JSON.parse(text).value; } catch { throw new Error(`${path}: HTTP ${res.status} ${text.slice(0, 200)}`); }
  if (!res.ok) throw new Error(`${path}: ${value?.error} ${value?.message}`);
  return value;
}

let session;
let d;
let failed;
const execute = (script) => wd("POST", `${session}/execute/sync`, { script, args: [] });
const findings = [];
const layout = async (where) => {
  const l = await d.call("layout");
  console.log(`layout ${where}: ${JSON.stringify(l)}`);
  if (l.scrollsSidewaysBy > 0 || l.controlsOffScreen.length > 0) findings.push(`${where}: ${JSON.stringify(l)}`);
};
try {
  const made = await wd("POST", "/session", { capabilities: { alwaysMatch: {
    browserName: target.browserName,
    ...(target.device.realMobile ? {} : { browserVersion: "latest" }),
    ...(other ? {} : { "bstack:options": { ...target.device, projectName: "OM", buildName: `web smoke ${run ?? "local"} ${sha?.slice(0, 8) ?? ""}`.trim(), sessionName: name, local: "false" } }),
  } } });
  session = `/session/${made.sessionId}`;
  console.log(name, made.capabilities.browserName, made.capabilities.browserVersion ?? "", "at", url);
  d = driver((expression) => execute(`return ${expression};`));
  await wd("POST", `${session}/url`, { url });
  await d.see("^Say hi$", 90_000);
  await layout("first screen");

  // The first screen is static HTML until the app has loaded, and a press before that does nothing: press again while it shows.
  // The headings of both the released and the next app are listed, as the address may serve either.
  const homeScreen = "^(Put OM on your Home Screen|Add OM to your Home Screen first)$";
  const beacon = "set up your Beacon";
  await d.until("the screen after Say hi", async () => {
    if (name === "iphone-safari") { if (await d.has(homeScreen)) return true; }
    else {
      if (await d.has(beacon)) return true;
      // An Android browser may first offer the Home Screen; this stays in the browser.
      if (await d.call("click", "^(Not now|Continue in the browser anyway)$")) return false;
    }
    await d.call("click", "^Say hi$");
    return false;
  }, 90_000);
  await layout(name === "iphone-safari" ? "Home Screen step" : "Beacon step");
  console.log(`ok ${name === "iphone-safari" ? "Home Screen step" : "Beacon step"}`);
  if (findings.length > 0) throw new Error(`layout findings:\n${findings.join("\n")}`);
} catch (e) {
  failed = e;
  console.error(e.message);
  if (d) try { console.log("page:", await d.call("describe")); } catch (why) { console.log("page: not reachable:", why.message); }
} finally {
  if (session) {
    // The dashboard's own pass or fail; the job's result is the exit code below either way.
    const status = { action: "setSessionStatus", arguments: { status: failed ? "failed" : "passed", reason: (failed?.message ?? "ok").slice(0, 250) } };
    if (!other) await execute(`browserstack_executor: ${JSON.stringify(status)}`).catch((e) => console.log("status not recorded:", e.message));
    await wd("DELETE", session).catch(() => undefined);
  }
}
process.exit(failed ? 1 : 0);
