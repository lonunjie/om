// Deleting a profile leaves nothing behind (ADR-0377 decision 3), on the setup bundle, the locked local Homes and a stand-in Cloudflare
// account: channels go for good, the contact is told, other devices lose their access, and the Beacon is removed only after a yes, a
// sign-in and a look at what the account still holds.
import { randomBytes } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_ADMISSION_SECRET, LOCKED_RELAY, LOCKED_RELAY_2 } from "./admission-fixture.ts";
import { atSignIn, BEACON, cloudflareAccount, MINE } from "./cloudflare-fixture.ts";
import { appUp, noPasskeys } from "./helpers.ts";
import { lockedOwner, ownerWithInvite } from "./locked-owner.ts";

test.use({ baseURL: "http://localhost:4179", serviceWorkers: "block" });

const context = (browser: Browser) => browser.newContext({ baseURL: "http://localhost:4179", serviceWorkers: "block" });
/** This Home is shared by every spec and holds a bounded number of open guest passes: only the spec that needs one makes them. */
const noPasses = (page: Page): Promise<unknown> => page.route("**/v1/sponsorship/passes", (r) => r.abort());
const ownerHeaders = { "om-admission": E2E_ADMISSION_SECRET.toString("base64url") };

async function makeChannel(page: Page): Promise<string> {
  await page.keyboard.press("Control+k");
  await page.getByRole("option", { name: /Invite someone to chat/ }).click();
  await page.getByRole("dialog", { name: "New conversation" }).getByRole("button", { name: "New channel" }).click();
  await page.getByRole("dialog", { name: "New channel" }).getByLabel("Name").fill("Garden news");
  await page.getByRole("button", { name: "Create channel" }).click();
  await expect(page.getByRole("heading", { name: "Garden news", level: 2 })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("textbox", { name: "New post" }).fill("Seeds are in");
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByRole("log", { name: "Posts" }).getByText("Seeds are in")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Not sent yet. OM sends it when it can")).toHaveCount(0);
  await page.getByRole("button", { name: "Share channel" }).click();
  const link = (await page.getByRole("dialog", { name: "Share channel" }).locator("code[translate=no]").textContent()) ?? "";
  const id = /#channel\/([A-Za-z0-9_-]+)~/.exec(link)?.[1];
  if (id === undefined) throw new Error("no channel id");
  return id;
}

async function openDelete(page: Page): Promise<void> {
  await page.goto("/settings/profile");
  await page.locator("summary").filter({ hasText: /^More$/ }).click({ timeout: 60_000 });
  await expect(page.getByText("I understand this can't be undone")).toBeVisible({ timeout: 60_000 });
}
async function pressDelete(page: Page): Promise<void> {
  await page.getByLabel("I understand this can't be undone").check();
  await page.getByRole("button", { name: "Delete this profile" }).click();
}
const deleted = (page: Page) => expect(page.getByRole("heading", { name: "Your profile is deleted" })).toBeVisible({ timeout: 90_000 });

test("the contact is told, the channel is gone from the Beacon, and the Beacon goes too after a yes and a sign-in", async ({ page, browser, request }) => {
  test.setTimeout(300_000);
  const guestContext = await context(browser);
  const cloud = await cloudflareAccount([page.context(), guestContext]);
  const invite = await ownerWithInvite(page, MINE);
  const guest = await guestContext.newPage();
  await noPasskeys(guest);
  await guest.goto(invite);
  await guest.getByLabel("Your name").fill("Maya");
  await guest.getByRole("button", { name: "Join" }).click();
  await expect(appUp(guest)).toBeVisible({ timeout: 90_000 });
  await page.getByRole("region", { name: "Message request" }).getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("option", { name: /Maya/ })).toBeVisible({ timeout: 60_000 });
  await expect(guest.getByRole("option", { name: /Lena/ }).or(guest.getByRole("heading", { name: "Lena" })).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
  const channel = await makeChannel(page);
  const publicPage = `${LOCKED_RELAY_2}/v1/publications/${channel}/control/0`;
  expect((await request.get(publicPage)).status()).toBe(200); // anyone can read it now

  await openDelete(page);
  await expect(page.getByText(/Your channel is deleted from your Beacon/)).toBeVisible();
  await expect(page.getByText(/your Beacon as a guest|your Beacon as guests/)).toBeVisible({ timeout: 30_000 });
  await pressDelete(page);
  await deleted(page);
  expect((await request.get(publicPage)).status()).toBeGreaterThanOrEqual(400); // and nobody afterwards
  await expect(guest.getByText(/closed this profile/).first()).toBeVisible({ timeout: 60_000 });

  // Nothing is removed before the second yes and the sign-in.
  await expect(page.getByText(/they lose their mailbox/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Remove my Beacon too" }).click();
  await expect(page.getByRole("heading", { name: "Remove your Beacon for good" })).toBeVisible();
  expect(cloud.changes).toEqual([]);
  // What setup made there for calls goes too; something of the person's own stays.
  cloud.realtime.sfu_apps.push({ uid: "1".repeat(32), name: "OM calls (om-relay)" }, { uid: "2".repeat(32), name: "My own app" });
  cloud.realtime.turn_keys.push({ uid: "3".repeat(32), name: "OM calls (om-relay)" });
  await page.getByRole("button", { name: "Sign in and remove it" }).click();
  await atSignIn(page, "Allow");
  await expect(page.getByRole("heading", { name: "Your Beacon is removed" })).toBeVisible({ timeout: 60_000 });
  expect(cloud.changes).toEqual([`DELETE /accounts/${"a".repeat(32)}/workers/scripts/om-relay?force=true`]);
  expect([...cloud.scripts]).toEqual(["my-site"]);
  expect([cloud.realtime.sfu_apps.map((x) => x.name), cloud.realtime.turn_keys]).toEqual([["My own app"], []]);
  expect(cloud.revoked.count).toBe(1);
  // A reload says the same, and then this device starts afresh, with no Beacon.
  await page.reload();
  await expect(page.getByText("Nothing of it is left on your Beacon or on this device.")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Say hi" }).click({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Let’s set up your Beacon" })).toBeVisible({ timeout: 60_000 });
});

test("refused, the wrong account, still there, or no answer: never called removed, and what is left is named", async ({ page }) => {
  test.setTimeout(300_000);
  const cloud = await cloudflareAccount([page.context()]);
  await noPasses(page);
  await lockedOwner(page, MINE);
  await openDelete(page);
  await pressDelete(page);
  await deleted(page);
  const removed = page.getByRole("heading", { name: "Your Beacon is removed" });
  await page.getByRole("button", { name: "Remove my Beacon too" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Sign in and remove it" }).click();
  await atSignIn(page, "Deny");
  await expect(page.getByRole("alert")).toContainText("your Beacon is still there", { timeout: 60_000 });

  const again = async (words: string): Promise<void> => {
    await page.getByRole("button", { name: "Try again" }).click();
    await atSignIn(page, "Allow");
    await expect(page.getByRole("alert")).toContainText(words, { timeout: 60_000 });
    await expect(removed).toHaveCount(0);
  };
  cloud.subdomain = "someone-else";
  await again("not the Cloudflare account your Beacon is in");
  expect(cloud.changes).toEqual([]);
  cloud.subdomain = "mine";
  cloud.onDelete = "refused";
  await again("did not remove your Beacon");

  await page.getByRole("button", { name: "Stop here" }).click();
  await expect(page.getByText(`Your Beacon, in your Cloudflare account: ${BEACON}`)).toBeVisible();
  await page.getByRole("button", { name: "How to remove a Beacon in Cloudflare" }).click();
  await expect(page.getByText(/Choose om-relay, open Settings/)).toBeVisible();

  // The delete went through but its answer was lost: OM looks, and only then says so.
  await page.getByRole("button", { name: "Back" }).click();
  cloud.onDelete = "lost";
  await page.getByRole("button", { name: "Remove my Beacon too" }).click({ timeout: 30_000 });
  await page.getByRole("button", { name: "Sign in and remove it" }).click();
  await atSignIn(page, "Allow");
  await expect(removed).toBeVisible({ timeout: 60_000 });
});

test("a channel that will not go stops the wipe, also over a reload, until it is gone; a kept Beacon admits no other device", async ({ page, request }) => {
  test.setTimeout(300_000);
  await noPasses(page);
  const stray = randomBytes(32).toString("hex"); // an ended admission is never taken again
  expect((await request.post(`${LOCKED_RELAY}/v1/devices`, { headers: ownerHeaders, data: { admission_hash: stray } })).ok()).toBe(true);
  await lockedOwner(page);
  const channel = await makeChannel(page);
  let blocked = true;
  await page.route(`**/v1/publications/${channel}`, (r) => (blocked && r.request().method() === "DELETE" ? r.abort() : r.continue()));
  await openDelete(page);
  await expect(page.getByText(/Your other devices lose this profile/)).toBeVisible({ timeout: 30_000 });
  await pressDelete(page);
  const stuck = page.getByText(/One of your channels is still on your Beacon/);
  await expect(stuck).toBeVisible({ timeout: 90_000 });
  await page.reload();
  await expect(stuck).toBeVisible({ timeout: 90_000 });
  blocked = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await deleted(page);
  // This Beacon's address is not one setup makes, so OM does not offer to remove it; it says what is left.
  await expect(page.getByRole("button", { name: "Remove my Beacon too" })).toHaveCount(0);
  await expect(page.getByText(`Your Beacon, in your Cloudflare account: ${LOCKED_RELAY}`)).toBeVisible();
  const { devices } = await (await request.get(`${LOCKED_RELAY}/v1/devices`, { headers: ownerHeaders })).json() as { devices: { admission_hash: string; state: string }[] };
  expect(devices.find((d) => d.admission_hash === stray)?.state).toBe("removed");
});
