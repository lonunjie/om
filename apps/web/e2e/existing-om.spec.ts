// An invited person who already uses OM (ADR-0377 decision 4), on the setup bundle and the two locked local Homes: asked before anything is
// made, and, after a new OM was made all the same, "Use my existing OM instead". Lena invites from the second Home; Maya's own OM is on the first.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { cloudflareAccount, MINE } from "./cloudflare-fixture.ts";
import { appUp, noPasskeys } from "./helpers.ts";
import { lockedOwner, ownerWithInvite } from "./locked-owner.ts";

test.use({ baseURL: "http://localhost:4179", serviceWorkers: "block" });

/** Maya's phone, with her own OM on the first Home. It makes no guest passes: the guest specs need that Home's. */
async function existingOm(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext({ baseURL: "http://localhost:4179", serviceWorkers: "block" })).newPage();
  await page.route("**/v1/sponsorship/passes", (r) => r.abort());
  await lockedOwner(page, undefined, "Maya");
  return page;
}

/** From the page that takes the link to the app, approved on the phone. */
async function linkTo(phone: Page, device: Page): Promise<void> {
  await phone.goto("/settings/devices");
  await phone.getByRole("button", { name: "Add a device" }).click();
  await phone.getByRole("button", { name: "Show the code and link" }).click();
  const link = ((await phone.locator("code.om-devices__link").textContent({ timeout: 60_000 })) ?? "").trim();
  await device.getByLabel("Link from your other device").fill(link);
  await device.getByRole("button", { name: "Continue" }).click();
  await device.getByRole("button", { name: "Next: Secure this device" }).click();
  await phone.getByRole("button", { name: "The codes match. Link it" }).click({ timeout: 60_000 });
  await expect(appUp(device)).toBeVisible({ timeout: 90_000 });
}

test("asked before joining: this device joins the OM the person has, no new one is made, and the invitation is still there", async ({ page: lena, browser }) => {
  test.setTimeout(300_000);
  const context = await browser.newContext({ baseURL: "http://localhost:4179", serviceWorkers: "block" });
  await cloudflareAccount([lena.context(), context]);
  const invite = await ownerWithInvite(lena, MINE);
  const phone = await existingOm(browser);
  const device = await context.newPage();
  const redeemed: string[] = [];
  device.on("request", (r) => { if (r.url().includes("/v1/sponsorship/redeem")) redeemed.push(r.url()); });
  await noPasskeys(device);
  await device.goto(invite);
  await expect(device.getByText("Already use OM on another device?")).toBeVisible({ timeout: 30_000 });
  // Going back leaves the invitation as it was.
  await device.getByRole("button", { name: "Use my existing OM" }).click();
  await expect(device.getByLabel("Link from your other device")).toBeVisible();
  await device.getByRole("button", { name: "Back to the invitation" }).click();
  await expect(device.getByLabel("Your name")).toBeVisible();
  await device.getByRole("button", { name: "Use my existing OM" }).click();
  await linkTo(phone, device);
  expect(redeemed).toEqual([]);
  await expect(device.getByText("Accept this invite?")).toBeVisible({ timeout: 60_000 });
});

test("after joining: the new OM is closed, the inviter is told, the guest place is given back, and this device joins the OM the person has", async ({ page: lena, browser }) => {
  test.setTimeout(300_000);
  const context = await browser.newContext({ baseURL: "http://localhost:4179", serviceWorkers: "block" });
  await cloudflareAccount([lena.context(), context]);
  const invite = await ownerWithInvite(lena, MINE);
  const phone = await existingOm(browser);
  const device = await context.newPage();
  const left: string[] = [];
  device.on("request", (r) => { if (r.method() === "DELETE" && r.url().includes("/v1/sponsorship/self")) left.push(new URL(r.url()).search); });
  await noPasskeys(device);
  await device.goto(invite);
  await device.getByLabel("Your name").fill("Maya");
  await device.getByRole("button", { name: "Join" }).click();
  await expect(appUp(device)).toBeVisible({ timeout: 90_000 });
  await lena.getByRole("region", { name: "Message request" }).getByRole("button", { name: "Accept", exact: true }).click();
  await lena.getByRole("option", { name: /Maya/ }).click({ timeout: 60_000 });
  await expect(device.getByRole("option", { name: /Lena/ }).or(device.getByRole("heading", { name: "Lena" })).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });

  // Lena is told only over a finished connection, so a message goes first; closing sooner says that she can't be told.
  await lena.getByRole("textbox", { name: "Message" }).fill("hello Maya");
  await lena.getByRole("button", { name: /send/i }).click(); // on a phone, Enter starts a new line
  const chat = device.getByRole("option", { name: /Lena/ });
  if (await chat.isVisible()) await chat.click(); // a phone shows the list or the chat, not both
  await expect(device.getByRole("log").getByText("hello Maya")).toBeVisible({ timeout: 90_000 });

  await device.goto("/settings/devices");
  await device.getByRole("button", { name: "Use my existing OM instead" }).click({ timeout: 60_000 });
  await expect(device.getByText(/Chats you began in the new OM don't move/)).toBeVisible();
  const close = device.getByRole("button", { name: "Close the new OM and continue" });
  await expect(close).toBeDisabled();
  await device.getByLabel("I understand that these chats don't move").check();
  await close.click();
  await expect(device.getByLabel("Link from your other device")).toBeVisible({ timeout: 90_000 });
  expect(left).toEqual([""]); // left, not "moved": there is no new address to send to
  await expect(lena.getByText(/Maya closed this profile/).first()).toBeVisible({ timeout: 60_000 });

  await linkTo(phone, device);
  await expect(device.getByRole("option", { name: /Lena/ })).toHaveCount(0);
  await device.goto("/settings/devices");
  await expect(device.getByRole("heading", { name: "Your other devices" })).toBeVisible({ timeout: 60_000 });
  await expect(device.getByRole("button", { name: "Use my existing OM instead" })).toHaveCount(0);
});
