// One Beacon for one person's devices (ADR-0377) on the setup bundle and the locked local Home (8789): a second device joins from its first
// page with the link the first one shows, with no sign-in and no setup value. Removal is checked against the same Home in infra/cloudflare-home/test/shared-beacon.e2e.test.ts.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { LOCKED_RELAY } from "./admission-fixture.ts";
import { lockedOwner } from "./locked-owner.ts";
import { appUp, noPasskeys } from "./helpers.ts";

test.use({ baseURL: "http://localhost:4179" });

/** This Home is shared by every spec and holds a bounded number of open guest passes: none are made here, so the guest specs keep theirs. */
const noPasses = (page: Page): Promise<unknown> => page.route("**/v1/sponsorship/passes", (r) => r.abort());

async function freshDevice(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext({ baseURL: "http://localhost:4179" })).newPage();
  await noPasskeys(page);
  await noPasses(page);
  return page;
}

async function showLink(owner: Page): Promise<string> {
  await owner.goto("/settings/devices");
  await owner.getByRole("button", { name: "Add a device" }).click();
  await owner.getByRole("button", { name: "Show the code and link" }).click();
  return ((await owner.locator("code.om-devices__link").textContent({ timeout: 60_000 })) ?? "").trim();
}

/** From the first page to "waiting for the other device". */
async function joinWith(page: Page, link: string): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "Say hi" }).click();
  await page.getByRole("button", { name: "I already use OM" }).click();
  await page.getByLabel("Link from your other device").fill(link);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Next: Secure this device" }).click();
  await expect(page.locator("output").first()).toBeVisible({ timeout: 60_000 });
}

test("a second device uses the first one's Beacon without a sign-in, also after a reload", async ({ page: owner, browser }) => {
  test.setTimeout(300_000);
  await noPasses(owner);
  await lockedOwner(owner);
  const second = await freshDevice(browser);
  const asked: string[] = [];
  second.on("request", (r) => { asked.push(r.url()); });
  await joinWith(second, await showLink(owner));
  await expect(owner.getByText("It will use your Beacon", { exact: false })).toBeVisible({ timeout: 60_000 });
  await expect(owner.locator("output").first()).toHaveText((await second.locator("output").first().textContent()) ?? "");
  await owner.getByRole("button", { name: "The codes match. Link it" }).click();
  await expect(owner.getByText("The new device is linked.").first()).toBeVisible({ timeout: 60_000 });
  await expect(appUp(second)).toBeVisible({ timeout: 60_000 });
  const origins = new Set(asked.filter((u) => /^https?:/.test(u)).map((u) => new URL(u).origin));
  expect([...origins].sort()).toEqual([LOCKED_RELAY, "http://localhost:4179"].sort());

  // It is on the Beacon for good: a reload opens the same account there.
  await second.reload();
  await expect(appUp(second)).toBeVisible({ timeout: 60_000 });
  // What only the owner's own secret may see is not shown as broken here.
  await second.goto("/settings/beacon");
  await expect(second.getByRole("heading", { name: "People using your Beacon" })).toHaveCount(0);
});

test("turned down, or reloaded on the way: the second device is back at the first page, not stuck on a Beacon that refuses it", async ({ page: owner, browser }) => {
  test.setTimeout(300_000);
  await noPasses(owner);
  await lockedOwner(owner);
  const second = await freshDevice(browser);
  await joinWith(second, await showLink(owner));
  await owner.getByRole("button", { name: "This is not my device" }).click();
  await second.getByRole("button", { name: "Start over" }).click({ timeout: 60_000 });
  // Playwright's WebKit can load the page afresh here (no unload event, and no reload call of the app's runs), which opens the landing page.
  const landing = second.getByRole("button", { name: "Say hi" });
  const choice = second.getByRole("button", { name: "I already use OM" });
  // That load can also come after the choice was already on screen, so the step is taken again until it holds.
  await expect(async () => {
    if (await landing.isVisible()) await landing.click();
    await expect(choice).toBeVisible({ timeout: 2_000 });
    await expect(second.getByRole("heading", { name: "Let’s set up your Beacon" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });

  const third = await freshDevice(browser);
  await joinWith(third, await showLink(owner));
  await third.goto("/");
  await third.getByRole("button", { name: "Say hi" }).click();
  await expect(third.getByRole("heading", { name: "Let’s set up your Beacon" })).toBeVisible({ timeout: 60_000 });
});
