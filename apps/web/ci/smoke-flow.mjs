// SPDX-License-Identifier: MPL-2.0
// First run and a message, driven by script inside the page, so the iOS Simulator check (WebDriver) and the Android
// emulator check (WebView devtools) share it. Clicks and typing are scripted: not touch, and no on-screen keyboard.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs in the page. Finds visible controls by their accessible-name approximation (label, aria-label or text).
const PAGE = (op, a, b) => {
  const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const name = (e) => (e.getAttribute("aria-label") || e.textContent || "").replace(/\s+/g, " ").trim();
  const all = (sel) => [...document.querySelectorAll(sel)].filter(seen);
  const match = (e) => new RegExp(a).test(name(e));
  const controls = () => all('button, summary, [role="button"], [role="option"], [role="switch"], h1, h2, h3').filter(match);
  if (op === "has") return controls().length > 0 || all("label, a, [role=log] *").some(match);
  if (op === "text") return document.body.innerText.includes(a);
  if (op === "click") {
    const e = controls().find((c) => !/^H\d$/.test(c.tagName) && !c.disabled) ?? all("a, label").find(match);
    e?.click();
    return Boolean(e);
  }
  if (op === "fill") {
    const label = all("label").find(match);
    const e = label?.control ?? label?.querySelector("input, textarea") ?? all("input, textarea, [contenteditable=true]").find((c) => new RegExp(a, "i").test(c.getAttribute("aria-label") || c.placeholder || ""));
    if (!e) return false;
    e.focus();
    const proto = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(e, b);
    e.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  if (op === "chat") {
    const e = all('[role="option"]').find(match);
    e?.click();
    return Boolean(e);
  }
  if (op === "inviteLink") return document.querySelector("figure[data-invite-link]")?.dataset.inviteLink ?? "";
  if (op === "otherIdentity") {
    const e = all('[aria-label="Identities"] button:not([aria-current])')[0];
    e?.click();
    // On a phone the identities wait behind your photo at the top of Chats (ADR-UIUX-0023): open that and look again.
    if (!e) all('button.om-me[aria-haspopup="dialog"]')[0]?.click();
    return Boolean(e);
  }
  if (op === "layout") {
    const wide = document.documentElement.scrollWidth - window.innerWidth;
    const out = all("button, input, textarea").filter((e) => { const r = e.getBoundingClientRect(); return r.right > window.innerWidth + 1 || r.left < -1; });
    return { viewport: `${window.innerWidth}x${window.innerHeight}`, scrollsSidewaysBy: Math.max(0, wide), controlsOffScreen: out.map((e) => name(e) || e.tagName).slice(0, 8) };
  }
  if (op === "describe") return `${location.href} | ${document.body.innerText.replace(/\s+/g, " ").slice(0, 600)}`;
  return null;
};

/** `evaluate(expression)` returns the value of a JavaScript expression in the app's page. */
export function driver(evaluate) {
  const call = (op, a = "", b = "") => evaluate(`(${PAGE.toString()})(${JSON.stringify(op)}, ${JSON.stringify(a)}, ${JSON.stringify(b)})`);
  async function until(what, probe, ms = 60_000) {
    const end = Date.now() + ms;
    let last;
    for (;;) {
      try { const v = await probe(); if (v) return v; } catch (e) { last = e; }
      if (Date.now() > end) throw new Error(`timed out: ${what}${last ? ` (${last.message})` : ""}`);
      await sleep(500);
    }
  }
  return {
    call,
    until,
    has: (re) => call("has", re),
    see: (re, ms) => until(`to see ${re}`, () => call("has", re), ms),
    seeText: (text, ms) => until(`to see "${text}"`, () => call("text", text), ms),
    click: (re, ms) => until(`to click ${re}`, () => call("click", re), ms),
    fill: (label, value, ms) => until(`to fill ${label}`, () => call("fill", label, value), ms),
    /** Browsers with no authenticator hang on credentials.create under automation; fail it so the vault uses the device key. */
    noPasskeys: () => evaluate(`(navigator.credentials && (navigator.credentials.create = () => Promise.reject(new DOMException("no authenticator", "NotAllowedError"))), true)`),
  };
}

/** From "Say hi" (or a new profile) to the empty Chats list. */
export async function walkSetup(d, name) {
  await d.until("setup", async () => await d.has("^Start new$") || d.has("Your name"), 90_000);
  await d.call("click", "^Start new$");
  await d.fill("Your name", name);
  await d.click("^Protect my chats$");
  await d.see("^Invite someone to chat$", 120_000);
}

/** Two profiles in one browser: one invites, the other accepts, and a message goes through the build's Beacon. */
export async function sendMessage(d, shot) {
  const text = "hello from the simulator";
  await d.click("^Show my QR$");
  const link = await d.until("the invite link", () => d.call("inviteLink"));
  // Closes the sheet if it covers the list; harmless otherwise.
  await d.call("click", "^(Close|Done|Back to chats)$");
  await d.click("(^|, )Settings");
  await d.click("open your profile");
  await d.click("Add another profile");
  await walkSetup(d, "Bob");
  await d.click("^Have an invite\\?$");
  await d.fill("Invitation link", link);
  await d.click("^Accept invitation$");
  await d.see("(^|, )Settings");
  await sleep(5000);
  await d.until("the first profile", () => d.call("otherIdentity"));
  // Added automatically by default (ADR-0361); the chat shows once the request has arrived.
  await d.until("the chat", () => d.call("chat", "Bob"), 90_000);
  await sleep(3000);
  await d.fill("message", text);
  await d.click("^Send");
  await d.seeText(text);
  await shot("sent");
  await d.click("^(Back to chats|Chats)$");
  await d.until("the second profile", () => d.call("otherIdentity"));
  await d.until("the chat", () => d.call("chat", "Alice"), 90_000);
  await d.seeText(text, 90_000);
  await shot("received");
}
