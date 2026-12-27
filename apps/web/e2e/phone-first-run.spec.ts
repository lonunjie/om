// The one screen only an iPhone or Android browser tab gets (ADR-UIUX-0020, -0022): add OM to the Home Screen first, or carry on in the browser.
import { expect, test } from "@playwright/test";

const BASE = "http://localhost:4175";
test.use({ baseURL: BASE, storageState: { cookies: [], origins: [] } });

test("an iPhone browser tab is asked for the Home Screen first, can carry on, and is not asked again", async ({ page, userAgent }) => {
  test.skip(!/iPhone|iPad/.test(userAgent ?? ""), "only an iPhone or iPad browser is asked");
  const start = async (): Promise<void> => {
    await page.goto("/");
    await page.getByRole("button", { name: "Say hi" }).click();
  };
  await start();
  const step = page.getByRole("heading", { name: "Add OM to your Home Screen first" });
  await expect(step).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Continue in the browser anyway" }).click();
  await expect(step).toHaveCount(0);
  await start();
  // Straight on to setup: its first page depends on what the build carries, so any of them will do.
  const setup = page.getByRole("heading", { name: /^Let’s (get you set up|set up your Beacon)$/ }).or(page.getByRole("button", { name: "Start new" })).or(page.getByLabel("Your name"));
  await expect(setup.first()).toBeVisible({ timeout: 30_000 });
  await expect(step).toHaveCount(0);
});

test("an Android browser tab is offered the Home Screen first, and can carry on", async ({ page, userAgent }) => {
  test.skip(!/Android/.test(userAgent ?? ""), "only an Android browser is offered it");
  await page.goto("/");
  await page.getByRole("button", { name: "Say hi" }).click();
  await expect(page.getByRole("heading", { name: "Add OM to your Home Screen" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByRole("heading", { name: "Add OM to your Home Screen" })).toHaveCount(0);
});
