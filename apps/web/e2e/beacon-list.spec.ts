// "Beacons in your account" (ADR-0470) on the setup bundle with the stand-in account of cloudflare-fixture.ts: sign in from Settings,
// see how many there are, and remove an extra one. The one in use is never offered.
import { expect, test } from "@playwright/test";
import { atSignIn, cloudflareAccount, MINE, signedRelease } from "./cloudflare-fixture.ts";
import { reopen } from "./helpers.ts";
import { lockedOwner } from "./locked-owner.ts";

test.use({ baseURL: "http://localhost:4179", serviceWorkers: "block" });
/** The Homes hold a bounded number of open guest passes, which the guest specs need. */
test.beforeEach(async ({ context }) => { await context.route("**/v1/sponsorship/passes", (r) => r.abort()); });

test("the account's Beacons are counted, the one in use is kept, and an extra one is removed only after the confirm", async ({ page, context }) => {
  test.setTimeout(180_000);
  const cloud = await cloudflareAccount([context], ["om-relay", "om-relay-2", "my-site"]);
  await signedRelease([context]);
  await lockedOwner(page, MINE);
  await page.goto("/settings/beacon/more");
  await reopen(page);
  await page.getByText("Beacons in your account").click({ timeout: 60_000 });
  await page.getByRole("button", { name: "Show my Beacons" }).click();
  await atSignIn(page, "Allow");
  await reopen(page);

  await expect(page.getByText("This account has 2 Beacons")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText("OM uses this one")).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove om-relay", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Remove om-relay-2" }).click();
  await expect(page.getByText(/This can't be undone/)).toBeVisible();
  expect(cloud.changes).toEqual([]);
  await page.getByRole("button", { name: "Delete it" }).click();
  await expect(page.getByText("om-relay-2 is removed")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("This account has 1 Beacon")).toBeVisible();
  expect([...cloud.scripts]).toEqual(["om-relay", "my-site"]);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: "Show my Beacons" })).toBeVisible();
  expect(cloud.revoked.count).toBe(1);
});
