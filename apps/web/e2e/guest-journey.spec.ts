// The guest journey (ADR-0354), end to end on the setup bundle and a locked local Home that offers guest passes (8789): the owner makes an invite,
// a fresh browser profile opens the link with a real navigation, types a name, taps Join, and both people send and read a message. The guest
// never sees a vendor name, a delivery service or a setup page on the way in.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_ADMISSION_SECRET, LOCKED_RELAY } from "./admission-fixture.ts";
import { chooseOwnRelay, noPasskeys, walkSetup } from "./helpers.ts";

test.use({ baseURL: "http://localhost:4179" });

async function seedPending(page: Page): Promise<void> {
  await page.evaluate((hex) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("om-provider-secrets", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("secrets"); };
    open.onerror = () => { reject(new Error("seed failed")); };
    open.onsuccess = () => {
      const tx = open.result.transaction("secrets", "readwrite");
      tx.objectStore("secrets").put(Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16)), "admission-pending-v1");
      tx.oncomplete = () => { open.result.close(); resolve(); };
    };
  }), E2E_ADMISSION_SECRET.toString("hex"));
}

/** The owner: first run on their own locked Home, name "Lena", and the invite link their app shows. */
export async function ownerWithInvite(page: Page): Promise<string> {
  await noPasskeys(page);
  await page.goto("/");
  await seedPending(page);
  await page.getByRole("button", { name: "Say hi" }).click();
  await chooseOwnRelay(page);
  await page.getByLabel("Address of your delivery service").fill(LOCKED_RELAY);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(page.getByRole("button", { name: "Start new" })).toBeVisible({ timeout: 30_000 });
  await walkSetup(page, { name: "Lena" });
  await page.getByRole("button", { name: "Show my QR" }).click();
  const link = ((await page.locator("code[translate=no]").first().textContent()) ?? "").trim();
  expect(link).toMatch(/^https?:\/\/[^/]+\/#invite\/[A-Za-z0-9_-]+~[A-Za-z0-9_-]{32}/); // a guest pass rides in the link
  return link;
}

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
  await expect(guest.getByRole("button", { name: "Settings" })).toBeVisible({ timeout: 90_000 });

  // The owner sees the request and accepts.
  await page.getByRole("region", { name: "Message request" }).getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("option", { name: /Maya/ })).toBeVisible({ timeout: 60_000 });
  await expect(guest.getByRole("option", { name: /Lena/ })).toBeVisible({ timeout: 60_000 });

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
