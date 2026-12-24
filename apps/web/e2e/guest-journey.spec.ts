// The guest journey (ADR-0354), end to end on the setup bundle and a locked local Home that offers guest passes (8789): the owner makes an invite,
// a fresh browser profile opens the link with a real navigation, types a name, taps Join, and both people send and read a message. The guest
// never sees a vendor name, a delivery service or a setup page on the way in.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { noPasskeys, appUp } from "./helpers.ts";
import { ownerWithInvite } from "./locked-owner.ts";

test.use({ baseURL: "http://localhost:4179" });

async function freshGuest(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: "http://localhost:4179" });
  const page = await context.newPage();
  await noPasskeys(page);
  return page;
}

test("a guest opens the link, joins with a name, and both people can message", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const link = await ownerWithInvite(page);
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();

  const guest = await freshGuest(browser);
  await guest.goto(link);
  await expect(guest.getByRole("heading", { name: "Lena invited you" })).toBeVisible({ timeout: 30_000 });
  const text = await guest.getByRole("main").innerText();
  expect(text).not.toMatch(/Cloudflare|GitHub|Beacon|relay|delivery service/i);
  await guest.getByLabel("Your name").fill("Maya");
  await guest.getByRole("button", { name: "Join" }).click();
  await expect(appUp(guest)).toBeVisible({ timeout: 90_000 }); // a phone leaves the guest in the chat

  // The owner sees the request and accepts.
  await page.getByRole("region", { name: "Message request" }).getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("option", { name: /Maya/ })).toBeVisible({ timeout: 60_000 });
  // A phone leaves the guest inside the chat; a wide screen shows the list beside it.
  await expect(guest.getByRole("option", { name: /Lena/ }).or(guest.getByRole("heading", { name: "Lena" })).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });

  const open = async (p: Page): Promise<void> => {
    const box = p.getByRole("textbox", { name: /message/i });
    if (!(await box.isVisible())) await p.getByRole("option").first().click();
    await expect(box).toBeVisible();
  };
  const say = async (p: Page, words: string): Promise<void> => {
    await open(p);
    await p.getByRole("textbox", { name: /message/i }).fill(words);
    await p.getByRole("button", { name: /send/i }).click();
    await expect(p.getByRole("log").getByText(words)).toBeVisible();
  };
  await say(page, "hello Maya");
  await open(guest);
  await expect(guest.getByRole("log").getByText("hello Maya")).toBeVisible({ timeout: 90_000 });
  await say(guest, "hello Lena");
  await open(page);
  await expect(page.getByRole("log").getByText("hello Lena")).toBeVisible({ timeout: 90_000 });
});

async function join(guest: Page, link: string, name: string): Promise<void> {
  await guest.goto(link);
  await expect(guest.getByRole("heading", { name: /invited you/ })).toBeVisible({ timeout: 30_000 });
  await guest.getByLabel("Your name").fill(name);
  await guest.getByRole("button", { name: "Join" }).click();
  await expect(appUp(guest)).toBeVisible({ timeout: 90_000 }); // a phone leaves the guest in the chat
}

test("the owner sees the guest in Settings and can remove them", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const link = await ownerWithInvite(page);
  await join(await freshGuest(browser), link, "Maya");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: /^Your Beacon/ }).click();
  await expect(page.getByRole("heading", { name: "People using your Beacon" })).toBeVisible({ timeout: 30_000 });
  // The local Home is shared by every test in this file, so earlier guests may be listed too: remove the newest (the list is newest first).
  const removes = page.getByRole("button", { name: /^Remove the guest who joined/ });
  await expect(removes.first()).toBeVisible({ timeout: 30_000 });
  const before = await removes.count();
  await removes.first().click();
  await expect(removes).toHaveCount(before - 1, { timeout: 30_000 });
  await expect(page.getByText(/Removed/).first()).toBeVisible({ timeout: 30_000 });
});

test("a link whose pass is used up or unknown sends the person to normal setup", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const link = await ownerWithInvite(page);
  const stale = link.replace(/~[A-Za-z0-9_-]{32}/, `~${"A".repeat(32)}`);
  const guest = await freshGuest(browser);
  await guest.goto(stale);
  await guest.getByLabel("Your name").fill("Maya");
  await guest.getByRole("button", { name: "Join" }).click();
  await expect(guest.getByText("This invite can’t take a new person right now. Ask Lena for a new one.")).toBeVisible({ timeout: 60_000 });
  await guest.getByRole("button", { name: "Set up on my own instead" }).click();
  await expect(guest.getByRole("heading", { name: "Let’s set up your Beacon" })).toBeVisible({ timeout: 30_000 });
});

test("someone who already uses OM is asked to accept, and no guest place is taken", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const link = await ownerWithInvite(page);
  const other = await freshGuest(browser);
  await ownerWithInvite(other); // a second person with their own OM on the same Home
  const guestsOnHome = async (): Promise<number> => {
    const heading = page.getByRole("heading", { name: "People using your Beacon" });
    if (!(await heading.isVisible())) {
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByRole("button", { name: /^Your Beacon/ }).click();
    }
    await expect(heading).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    return page.getByText(/Using it now/).count();
  };
  const before = await guestsOnHome();
  const tab = await other.context().newPage(); // a real navigation: a hash change in the open tab would not reload the app
  await tab.goto(link);
  await expect(tab.getByRole("heading", { name: /invited you/ })).toHaveCount(0);
  await expect(tab.getByText("Accept this invite?")).toBeVisible({ timeout: 60_000 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible({ timeout: 60_000 });
  expect(await guestsOnHome()).toBe(before);
});
