// "Update" on the alert above Chats (ADR-0359 amendment of 2026-12-28): the button opens the sign-in itself, and every way back lands on
// the card at the top of Settings > Your Beacon. The setup bundle with the stand-in account of cloudflare-fixture.ts; the phone-size runs
// are where a page scrolled past its card was seen.
import { expect, test } from "@playwright/test";
import { atSignIn, BEACON, cloudflareAccount, MINE, signedRelease } from "./cloudflare-fixture.ts";
import { reopen } from "./helpers.ts";
import { lockedOwner } from "./locked-owner.ts";

test.use({ baseURL: "http://localhost:4179", serviceWorkers: "block" });
/** The Homes hold a bounded number of open guest passes, which the guest specs need. */
test.beforeEach(async ({ context }) => { await context.route("**/v1/sponsorship/passes", (r) => r.abort()); });

test("Update opens the sign-in with one press, Back offers it again, and the return shows the result at the top of the page", async ({ page, context }) => {
  test.setTimeout(180_000);
  const cloud = await cloudflareAccount([context]);
  await signedRelease([context]);
  // The local Home keeps running the release it was built from, so after the upload it is answered for.
  await context.route(`${BEACON}/v1/relay/release`, (r) => (cloud.changes.some((c) => c.startsWith("PUT "))
    ? r.fulfill({ json: { version: "9.9.9" }, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } })
    : r.fallback()));
  await lockedOwner(page, MINE);
  await page.goto("/");
  await reopen(page);

  const signInPage = page.getByRole("heading", { name: "Test sign-in" });
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(signInPage).toBeVisible({ timeout: 60_000 });
  expect(cloud.changes).toEqual([]);

  await page.goBack();
  await reopen(page);
  const again = page.getByRole("button", { name: "Update your Beacon" });
  await expect(again).toBeInViewport({ timeout: 60_000 });
  await again.click();
  await atSignIn(page, "Allow");
  await reopen(page);

  await expect(page.getByRole("heading", { name: "Your Beacon is up to date" })).toBeInViewport({ timeout: 90_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Your Beacon" })).toBeInViewport();
  await expect(page.getByRole("heading", { name: "A new version is ready" })).toHaveCount(0);
  expect(cloud.changes.map((c) => c.replace(/\/accounts\/a+\/workers/, ""))).toEqual(["PUT /scripts/om-relay"]);
  expect(cloud.revoked.count).toBe(1);
});
