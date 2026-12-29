import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, type Locator, type Page } from "@playwright/test";

const axeSource = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

/** Loads axe into the page through the automation protocol: WebKit enforces the page's Trusted Types policy even with bypassCSP, which rejects a script tag. */
export async function injectAxe(page: Page): Promise<void> {
  await page.evaluate(`${readFileSync(axeSource, "utf8")}\n;undefined`);
}

export const BUNDLE_URL = "http://localhost:4175";

/** Browsers without an authenticator UI hang on credentials.create; make it fail so the vault falls back to the device key. */
export async function noPasskeys(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // A blank frame has no navigator.credentials, and in WebKit a throw here stops every later init script (the typing probe).
    const credentials = navigator.credentials as CredentialsContainer | undefined;
    if (credentials !== undefined) credentials.create = () => Promise.reject(new DOMException("no authenticator", "NotAllowedError"));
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

/** Walks first run on the dev harness. Returns how long the "Protect my chats" step took (Argon2id shows up here). */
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

/** The setup steps after the landing page: one tap on "Protect my chats" lands on the empty Chats list, whose invite buttons are the first thing shown. */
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
  await page.getByRole("button", { name: "Protect my chats" }).click();
  // With a second identity the previous person's Chats (which also has this heading) is still on screen until setup finishes: wait for the new name to be the current one.
  const who = o.name ?? "Tester";
  const identities = page.getByRole("list", { name: "Identities" });
  const me = page.getByRole("button", { name: new RegExp(`^${who}, Settings`) });
  await expect(identities.getByRole("button", { name: `${who} (current)` }).or(me).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Invite someone to chat" })).toBeVisible({ timeout: 60_000 });
  const lockMs = Date.now() - t0;
  // Setup ends at once on the empty Chats list, which carries the invite buttons (there is no second setup page). `stopAt` is kept
  // so callers that want the invite screen read the same; "protected" no longer has a first-run page to open (see the handoff).
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();
  return { lockMs };
}

/** The optional safety-code flow, from the "Save my safety code" reminder at the top of Settings (the reminder card is the first thing in Settings). */
export async function saveSafetyCode(page: Page): Promise<void> {
  await openSettings(page);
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
  await openSettings(page);
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save my safety code" })).toHaveCount(0);
}

/** The identities: on a phone they wait behind your photo at the top of Chats (ADR-UIUX-0023), elsewhere they are in the top bar. */
export async function identityList(page: Page): Promise<Locator> {
  const list = page.getByRole("list", { name: "Identities" });
  const photo = page.locator("button.om-me[aria-haspopup=dialog]");
  await expect(list.or(photo).first()).toBeVisible({ timeout: 60_000 });
  if (!(await list.isVisible())) await photo.click();
  return list;
}

/** Switches to the named identity, or to the one that is not current. */
export async function switchIdentity(page: Page, name?: string, exact = false): Promise<void> {
  const list = await identityList(page);
  await (name === undefined ? list.getByRole("button").and(page.locator(":not([aria-current])")) : list.getByRole("button", { name, exact })).click();
}

/** Settings, from the photo or the top bar; on a phone with several identities it is the last choice behind the photo. */
export async function openSettings(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  const sheet = page.getByRole("dialog", { name: "Switch profile" });
  if (await sheet.isVisible()) await sheet.getByRole("button", { name: "Settings" }).click();
}

/** A further identity in the same browser: Settings > Profile > Add another profile, then the same setup steps as a first run. */
export async function addIdentity(page: Page): Promise<void> {
  await openSettings(page);
  await page.getByRole("button", { name: /open your profile/ }).click();
  await page.getByRole("button", { name: /Add another profile/ }).click();
}

// A wide screen names the button that opens Settings "<name>, Settings"; the lower-case "Back to settings" on a phone is not it.
const settingsButton = (page: Page) => page.getByRole("button", { name: /(^|, )Settings/ });

/**
 * Presses one of a message's actions the way this screen offers it: its own button where the screen can hover; on a phone,
 * the menu that a tap on the message opens (ADR-UIUX-0021). For "React" the menu itself holds the choices.
 */
export async function pressMessageAction(button: Locator): Promise<void> {
  const page = button.page();
  const row = button.locator("xpath=ancestor::div[contains(concat(' ', @class, ' '), ' om-conv-view__row ')][1]");
  if (!(await page.evaluate(() => matchMedia("(hover: none)").matches))) {
    // Point at the message first: in a narrow window its buttons only take the pointer once it is pointed at, and they
    // float over the message above, so leave the last one before and after.
    await page.mouse.move(0, 0);
    await row.locator(".om-conv-view__bubble").hover();
    await button.click();
    await page.mouse.move(0, 0);
    return;
  }
  const action = (await button.getAttribute("aria-label"))?.split(":")[0] ?? "";
  // A tap while typing only puts the keyboard away, so put it away first.
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  await row.locator(".om-conv-view__bubble").tap({ position: { x: 12, y: 6 } });
  if (action !== "React") await page.getByRole("dialog", { name: "Message options" }).getByRole("button", { name: action, exact: true }).click();
}

/** The same for a channel post: its own button where the screen can hover, else the menu that a tap on the post opens. */
export async function pressPostAction(log: Locator, text: string, action: "Edit" | "Take back"): Promise<void> {
  const page = log.page();
  if (!(await page.evaluate(() => matchMedia("(hover: none)").matches))) { await log.getByRole("button", { name: action, exact: true }).click(); return; }
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  await log.locator(".om-conv-view__bubble").filter({ hasText: text }).tap({ position: { x: 12, y: 6 } });
  await page.getByRole("dialog", { name: "Post" }).getByRole("button", { name: action, exact: true }).click();
}

// What a narrow screen shows at the top of a chat, a Settings sub-page and the Settings menu.
const backButton = (page: Page) => page.getByRole("button", { name: /^(Back to .+|Chats)$/ });

/** The app proper is on screen: its Settings button, or on a narrow screen the way back from the pane that is open. */
export const appUp = (page: Page) => settingsButton(page).or(backButton(page)).filter({ visible: true }).first();

/** A phone shows one pane at a time: from a chat or a Settings page, step back to the list, where the Settings button and the profiles are. */
export async function toList(page: Page): Promise<void> {
  const settings = settingsButton(page);
  const back = backButton(page).filter({ visible: true });
  // Two steps at most (a Settings sub-page, then Settings); the rest are for when the app steps back by itself, as when a group is gone.
  for (let step = 0; step < 4; step++) {
    await expect(settings.or(back).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
    if (await settings.isVisible()) return;
    await back.first().click({ timeout: 3_000 }).catch(() => undefined);
  }
  await settings.waitFor();
}

/** From Settings to the chat list: a wide screen closes it with the button that opened it, a phone steps back. */
export async function closeSettings(page: Page): Promise<void> {
  const toggle = page.getByRole("button", { name: /, Settings/ });
  if (await toggle.isVisible()) await toggle.click();
  else await toList(page);
}

/**
 * After a reload every identity is behind its vault. A key kept in this browser opens by itself; a vault that wants a click
 * shows "Open my chats". Either way, finish when the app proper is up: its Settings button, or on a phone the chat that was open.
 */
export async function reopen(page: Page, timeout = 30_000): Promise<void> {
  const up = appUp(page);
  const unlock = page.getByRole("button", { name: "Open my chats", exact: true });
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    if (await up.isVisible()) return;
    if (await unlock.isVisible()) await unlock.click({ timeout: 2_000 }).catch(() => undefined); // it may have unlocked by itself meanwhile
    await page.waitForTimeout(200);
  }
  await expect(up).toBeVisible({ timeout: 1_000 });
}

/** The invite link from "Show my QR": the code's own screen (ADR-UIUX-0024), then back to the chats. */
export async function qrInviteLink(page: Page, from: Page | Locator = page): Promise<string> {
  await from.getByRole("button", { name: "Show my QR" }).click();
  const figure = page.getByRole("figure", { name: "QR code for your invite" });
  await expect(figure.locator("svg")).toBeVisible({ timeout: 60_000 });
  const link = (await figure.getAttribute("data-invite-link")) ?? "";
  await page.getByRole("button", { name: "Back to chats" }).click();
  return link;
}
