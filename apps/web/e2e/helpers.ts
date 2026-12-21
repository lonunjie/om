import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, type Page } from "@playwright/test";

const axeSource = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

/** Loads axe into the page through the automation protocol: WebKit enforces the page's Trusted Types policy even with bypassCSP, which rejects a script tag. */
export async function injectAxe(page: Page): Promise<void> {
  await page.evaluate(`${readFileSync(axeSource, "utf8")}\n;undefined`);
}

export const BUNDLE_URL = "http://localhost:4175";

/** Browsers without an authenticator UI hang on credentials.create; make it fail so the vault falls back to the device key. */
export async function noPasskeys(page: Page): Promise<void> {
  await page.addInitScript(() => {
    navigator.credentials.create = () => Promise.reject(new DOMException("no authenticator", "NotAllowedError"));
  });
}

/** The deploy-button way, a choice card (operator, 2026-12-19). */
export const OWN_RELAY_CHOICE = /^Set up with Cloudflare and GitHub$/;

/** "Set up my own, free" opens a page asking for the two accounts first: press "I have it" for both and continue (2026-11-14, D30). */
export async function chooseOwnRelay(page: Page): Promise<void> {
  // The Cloudflare + GitHub way sits behind the quiet "Other ways" link (operator, 2026-12-21).
  const other = page.getByRole("button", { name: "Other ways" });
  if ((await other.count()) > 0 && (await other.getAttribute("aria-expanded")) === "false") await other.click();
  await page.getByRole("button", { name: OWN_RELAY_CHOICE }).click();
  await expect(page.getByRole("heading", { name: "Before you start" })).toBeVisible();
  for (const b of await page.getByRole("button", { name: "I have it" }).all()) await b.click();
  await page.getByRole("button", { name: "Continue" }).click();
}

export interface OnboardOptions { readonly passphrase?: string; readonly stopAt?: "protected" | "invite"; readonly name?: string }

/** Walks first run on the dev harness. Returns how long the "Next: Secure your identity" step took (Argon2id shows up here). */
export async function onboard(page: Page, o: OnboardOptions = {}): Promise<{ readonly lockMs: number }> {
  await page.goto("/");
  await page.getByRole("button", { name: "Say hi" }).click();
  return walkSetup(page, o);
}

/** Builds with a delivery service open first run on two equal choices (deviation D24); pick "Start new" when they are there. */
export async function startNew(page: Page): Promise<void> {
  const choice = page.getByRole("button", { name: "Start new" });
  const name = page.getByLabel("Your name");
  await expect(choice.or(name)).toBeVisible();
  if (await choice.isVisible()) await choice.click();
}

/** The setup steps after the landing page: one tap on "Next: Secure your identity" lands on the empty Chats list, whose invite buttons are the first thing shown. */
export async function walkSetup(page: Page, o: OnboardOptions = {}): Promise<{ readonly lockMs: number }> {
  await startNew(page);
  if (o.passphrase !== undefined) {
    await page.getByText("More options").click();
    await page.getByLabel("Also add a password of my own").check();
    await page.getByLabel("Password", { exact: true }).fill(o.passphrase);
    await page.getByLabel("Type it again").fill(o.passphrase);
  }
  await page.getByLabel("Your name").fill(o.name ?? "Tester");
  const t0 = Date.now();
  await page.getByRole("button", { name: "Next: Secure your identity" }).click();
  // With a second identity the previous person's Chats (which also has this heading) is still on screen until setup finishes: wait for the new name to be the current one.
  const who = o.name ?? "Tester";
  const identities = page.getByRole("list", { name: "Identities" });
  if ((await identities.count()) > 0) await expect(identities.getByRole("button", { name: `${who} (current)` })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Invite someone to chat" })).toBeVisible({ timeout: 60_000 });
  const lockMs = Date.now() - t0;
  // Setup ends at once on the empty Chats list, which carries the invite buttons (there is no second setup page). `stopAt` is kept
  // so callers that want the invite screen read the same; "protected" no longer has a first-run page to open (see the handoff).
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();
  return { lockMs };
}

/** The optional safety-code flow, from the "Save my safety code" reminder at the top of Settings (the reminder card is the first thing in Settings). */
export async function saveSafetyCode(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Save my safety code" }).click();
  const items = page.getByRole("list", { name: "Safety code" }).getByRole("listitem");
  await expect(items.first()).toBeVisible();
  const groups = (await items.allTextContents()).map((t) => t.replace(/^Group \d+ of \d+:?\s*/, "").trim());
  await page.getByRole("button", { name: "I wrote it down" }).click();
  const boxes = page.getByRole("textbox");
  for (let i = 0; i < (await boxes.count()); i++) {
    const box = boxes.nth(i);
    const label = await box.evaluate((el) => el.closest("label")?.textContent ?? "");
    const n = Number(/(\d+)/.exec(label)?.[1]);
    await box.fill(groups[n - 1] ?? "");
  }
  await page.getByRole("button", { name: "Confirm" }).click();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save my safety code" })).toHaveCount(0);
}

/** A further identity in the same browser: Settings > Profile > Add another profile, then the same setup steps as a first run. */
export async function addIdentity(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: /open your profile/ }).click();
  await page.getByRole("button", { name: /Add another profile/ }).click();
}

/**
 * After a reload every identity is behind its vault. A key kept in this browser opens by itself; a vault that wants a click
 * shows "Open my chats". Either way, finish when the app proper (its Settings button) is up.
 */
export async function reopen(page: Page, timeout = 30_000): Promise<void> {
  const settings = page.getByRole("button", { name: "Settings" });
  const unlock = page.getByRole("button", { name: "Open my chats", exact: true });
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    if (await settings.isVisible()) return;
    if (await unlock.isVisible()) await unlock.click({ timeout: 2_000 }).catch(() => undefined); // it may have unlocked by itself meanwhile
    await page.waitForTimeout(200);
  }
  await expect(settings).toBeVisible({ timeout: 1_000 });
}
