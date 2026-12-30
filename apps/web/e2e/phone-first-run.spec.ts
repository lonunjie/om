// The one screen only an iPhone or Android browser tab gets: add OM to the Home Screen. On iPhone it is the only way on (ADR-UIUX-0029); on Android a person can carry on (ADR-UIUX-0022).
import { expect, test } from "@playwright/test";

const BASE = "http://localhost:4175";
test.use({ baseURL: BASE, storageState: { cookies: [], origins: [] } });

test("an iPhone browser tab is walked to the Home Screen, with no way past", async ({ page, userAgent }) => {
  test.skip(!/iPhone|iPad/.test(userAgent ?? ""), "only an iPhone or iPad browser is asked");
  await page.goto("/");
  await page.getByRole("button", { name: "Say hi" }).click();
  await expect(page.getByRole("heading", { name: "Put OM on your Home Screen" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Continue in the browser|Not now|Start new/ })).toHaveCount(0);
  await expect(page.getByLabel("Your name")).toHaveCount(0);
});

test("an Android browser tab is offered the Home Screen first, and can carry on", async ({ page, userAgent }) => {
  test.skip(!/Android/.test(userAgent ?? ""), "only an Android browser is offered it");
  await page.goto("/");
  await page.getByRole("button", { name: "Say hi" }).click();
  await expect(page.getByRole("heading", { name: "Add OM to your Home Screen" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByRole("heading", { name: "Add OM to your Home Screen" })).toHaveCount(0);
});
