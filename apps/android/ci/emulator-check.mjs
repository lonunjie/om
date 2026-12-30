// SPDX-License-Identifier: MPL-2.0
// Smoke check of the Android host on a booted emulator (ADR-0355, ADR-0364), run by .github/workflows/android.yml:
// the first screen renders from the packaged bundle, the bridge is there, Back goes back and then leaves, and a file
// input opens the system picker, then first run goes as far as it can without a Beacon. It drives adb and the debug build's WebView devtools; screenshots and logcat go to OUT.
// Usage: node apps/android/ci/emulator-check.mjs <app-debug.apk> <out dir>
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { driver, walkSetup } from "../../web/ci/smoke-flow.mjs";

const [apk, out] = process.argv.slice(2);
if (!apk || !out) throw new Error("usage: emulator-check.mjs <apk> <out dir>");
mkdirSync(out, { recursive: true });
const APP = "app.omchat";
// The activity's class keeps the Java package (build.gradle `namespace`), which is not the app's package name.
const ACTIVITY = `${APP}/org.lonunjie.om.MainActivity`;

const adb = (...args) => execFileSync("adb", args, { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
const shell = (...args) => adb("shell", ...args).toString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (name) => writeFileSync(join(out, `${name}.png`), adb("exec-out", "screencap", "-p"));
const front = () => shell("dumpsys", "activity", "activities").split("\n").find((l) => /ResumedActivity/.test(l)) ?? "";

async function until(what, probe, ms = 60_000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { const v = await probe(); if (v) return v; } catch (e) { last = e; }
    if (Date.now() > end) throw new Error(`timed out: ${what}${last ? ` (${last.message})` : ""}`);
    await sleep(1000);
  }
}

/** One Runtime.evaluate on the app's page, on a fresh devtools connection each time, so a reload or a closed socket is retried. */
async function evaluate(expression) {
  const pid = shell("pidof", APP).trim();
  adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`);
  const page = (await (await fetch("http://127.0.0.1:9222/json", { signal: AbortSignal.timeout(10_000) })).json()).find((t) => t.type === "page");
  if (!page) throw new Error("no WebView page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let timer;
  try {
    const answer = await new Promise((ok, no) => {
      timer = setTimeout(() => no(new Error("devtools did not answer")), 15_000);
      ws.onerror = () => no(new Error("devtools socket"));
      ws.onclose = () => no(new Error("devtools closed"));
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) ok(m); };
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, userGesture: true } }));
    });
    return answer.result?.result?.value;
  } finally {
    clearTimeout(timer);
    ws.close();
  }
}

let failed;
let logcat;
try {
  adb("install", "-r", apk);
  adb("logcat", "-c");
  // Written as it happens, so it survives a device that stops answering.
  logcat = spawn("adb", ["logcat"], { stdio: ["ignore", openSync(join(out, "logcat.txt"), "w"), "inherit"] });
  console.log("installed");
  shell("am", "start", "-W", "-n", ACTIVITY);
  console.log("started");
  await until("the first screen", () => evaluate(`document.body.innerText.includes("Say hi")`), 120_000);
  await sleep(2000);
  shot("1-first-screen");
  shell("uiautomator", "dump", "/sdcard/ui.xml");
  writeFileSync(join(out, "first-screen.xml"), adb("exec-out", "cat", "/sdcard/ui.xml"));
  if (await evaluate("location.origin") !== "https://omchat.app") throw new Error("not the packaged origin");
  if (!await evaluate("typeof window.omHost?.postMessage === 'function'")) throw new Error("no host bridge");
  console.log("ok first screen and bridge");

  // The page starts below the status bar, not under it (Android 15+ draws apps edge to edge).
  const bounds = /class="android\.webkit\.WebView"[^>]*?bounds="\[\d+,(\d+)\]/.exec(shell("cat", "/sdcard/ui.xml"));
  if (!bounds) throw new Error("no WebView in the view dump");
  if (Number(bounds[1]) === 0) throw new Error("the page is under the status bar");
  console.log(`ok page starts at ${bounds[1]}px, below the status bar`);

  // The share sheet, which a WebView has none of: the host opens Android's (ADR-0364).
  await evaluate(`window.omHost.postMessage(JSON.stringify({ v: 1, id: 900001, op: "share.send", args: { title: "OM", url: "https://omchat.app/" } }))`);
  await until("the share sheet", () => /chooser|intentresolver/i.test(front()), 30_000);
  await sleep(5000);
  shot("1b-share-sheet");
  shell("input", "keyevent", "KEYCODE_BACK");
  await until("the app again", () => front().includes(APP), 15_000);
  console.log("ok share sheet");

  await evaluate(`history.pushState({}, "", "/ci-second-page")`);
  await sleep(1000);
  shell("input", "keyevent", "KEYCODE_BACK");
  await until("Back to return to the first page", () => evaluate("location.pathname === '/'"), 15_000);
  if (!front().includes(APP)) throw new Error("Back left the app too early");
  console.log("ok back");

  await evaluate(`{ const i = document.createElement("input"); i.type = "file"; document.body.append(i); i.click(); }`);
  await until("the system file picker", () => /documentsui/i.test(front()), 30_000);
  await sleep(10_000); // the picker is in front seconds before a software-drawn screen shows it
  shot("2-file-picker");
  console.log("ok file picker");
  shell("input", "keyevent", "KEYCODE_BACK");
  await until("the app again", () => front().includes(APP), 15_000);
  shot("3-after-picker");

  shell("input", "keyevent", "KEYCODE_BACK");
  await until("Back to leave the app", () => !front().includes(APP), 15_000);
  console.log("ok back leaves");

  // The same first run as the iOS Simulator check. No message: the packaged bundle has no Beacon to reach the test one with.
  shell("am", "start", "-W", "-n", ACTIVITY);
  const d = driver(evaluate);
  await d.see("^Say hi$");
  await d.noPasskeys();
  await d.click("^Say hi$");
  // The first screen is static HTML until the app has loaded, and a press before that does nothing: press again while it shows.
  await d.until("setup", async () => {
    if (await d.has("^Start new$") || await d.has("Your name") || await d.has("set up your Beacon|get you set up")) return true;
    await d.call("click", "^Say hi$");
    return false;
  }, 90_000);
  if (await d.has("^Start new$") || await d.has("Your name")) {
    await walkSetup(d, "Alice");
    console.log("ok first run to Chats");
  } else console.log("ok first run to the Beacon setup step");
  await sleep(3000);
  shot("4-after-first-run");
  const layout = await d.call("layout");
  console.log(`layout: ${JSON.stringify(layout)}`);
  if (layout.scrollsSidewaysBy > 0 || layout.controlsOffScreen.length > 0) throw new Error("layout does not fit the screen");
} catch (e) {
  failed = e;
  try { shot("failure"); } catch { /* the device is gone */ }
  try { console.log("page:", await evaluate("location.href + ' | ' + document.body.innerText.slice(0, 500)")); } catch (why) { console.log("page: not reachable:", why.message); }
} finally {
  logcat?.kill();
}
if (failed) { console.error(failed.message); process.exit(1); }
process.exit(0);
