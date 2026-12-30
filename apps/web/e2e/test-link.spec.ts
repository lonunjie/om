// A review link (ADR-0461) on the setup bundle and a local review Beacon (8791): a fresh browser opens it, and after "Start test" two connected
// test accounts appear with no setup screen, a message goes from Tester A to Tester B and back, and after the link is revoked the app says the account ended.
import { expect, test, type Page } from "@playwright/test";
import { E2E_ADMISSION_SECRET, REVIEW_RELAY } from "./admission-fixture.ts";
import { noPasskeys, switchIdentity, toList } from "./helpers.ts";

test.use({ baseURL: "http://localhost:4179" });

const owner = { "om-admission": E2E_ADMISSION_SECRET.toString("base64url"), "content-type": "application/json" };

async function openChat(page: Page, name: string): Promise<void> {
  const box = page.getByRole("textbox", { name: /message/i });
  if (!(await box.isVisible())) await page.getByRole("option", { name: new RegExp(name) }).click();
  await expect(box).toBeVisible();
}

test("a test link makes two connected accounts and ends when revoked", async ({ page, request }) => {
  test.setTimeout(300_000);
  await noPasskeys(page);
  const made = await request.post(`${REVIEW_RELAY}/v1/review/links`, { headers: owner, data: { label: "e2e" } });
  const { id, token } = (await made.json()) as { id: string; token: string };
  await page.goto(`/#test/${token}.${Buffer.from(REVIEW_RELAY).toString("base64url")}`);
  await page.getByRole("button", { name: "Start test" }).click();

  await expect(page.getByRole("option", { name: /Tester B/ }).or(page.getByRole("heading", { name: "Tester B" })).filter({ visible: true }).first()).toBeVisible({ timeout: 180_000 });
  expect(await page.locator("body").innerText()).not.toMatch(/Cloudflare|GitHub|Beacon|finish setting up|set up your/i);

  await openChat(page, "Tester B");
  await page.getByRole("textbox", { name: /message/i }).fill("hello from A");
  await page.getByRole("button", { name: /send/i }).click();
  await expect(page.getByRole("log").getByText("hello from A")).toBeVisible();

  await toList(page);
  await switchIdentity(page, "Tester B");
  await openChat(page, "Tester A");
  await expect(page.getByRole("log").getByText("hello from A")).toBeVisible({ timeout: 90_000 });
  await page.getByRole("textbox", { name: /message/i }).fill("hello from B");
  await page.getByRole("button", { name: /send/i }).click();
  await toList(page);
  await switchIdentity(page, "Tester A");
  await openChat(page, "Tester B");
  await expect(page.getByRole("log").getByText("hello from B")).toBeVisible({ timeout: 90_000 });

  // Revoked: the app says so, and a new account cannot be made from the dead link.
  expect((await request.delete(`${REVIEW_RELAY}/v1/review/links/${id}`, { headers: owner })).status()).toBe(204);
  await page.reload();
  await expect(page.getByRole("heading", { name: "This test account has ended" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "New test account" }).click();
  await page.getByRole("button", { name: "Start test" }).click();
  await expect(page.getByRole("heading", { name: "This test link no longer works" })).toBeVisible({ timeout: 60_000 });
});
