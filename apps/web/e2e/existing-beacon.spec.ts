// Signing in to a Cloudflare account that has a Beacon already (ADR-0377 decision 2), and the backup rule (decision 5), on the setup bundle with
// the stand-in account of cloudflare-fixture.ts: the Beacon is only replaced or deleted after its own confirm, and only the one that was meant.
import { expect, test, type Page } from "@playwright/test";
import { atSignIn, BEACON, cloudflareAccount, MINE, SECOND_BEACON, signedRelease } from "./cloudflare-fixture.ts";
import { appUp, noPasskeys, reopen, walkSetup } from "./helpers.ts";
import { lockedOwner } from "./locked-owner.ts";

test.use({ baseURL: "http://localhost:4179", serviceWorkers: "block" });
/** The Homes hold a bounded number of open guest passes, which the guest specs need. */
test.beforeEach(async ({ context }) => { await context.route("**/v1/sponsorship/passes", (r) => r.abort()); });

/** First run up to the answer of the sign-in. */
async function signIn(page: Page): Promise<void> {
  await noPasskeys(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Say hi" }).click();
  await page.getByRole("button", { name: "Continue to Cloudflare" }).click();
  await atSignIn(page, "Allow");
}
const existing = (page: Page) => page.getByRole("heading", { name: "You already use OM" });

test("start over: nothing is touched before the confirm; then the Beacon is deleted, made again under its name, and first run goes on", async ({ page, context }) => {
  test.setTimeout(180_000);
  const cloud = await cloudflareAccount([context]);
  await signedRelease([context]);
  await signIn(page);
  await expect(existing(page)).toBeVisible({ timeout: 60_000 });
  expect(cloud.changes).toEqual([]);
  await page.getByRole("button", { name: "Start over on this Beacon" }).click();
  await expect(page.getByText(/Everything on it is lost/)).toBeVisible();
  await page.getByRole("button", { name: "Keep it" }).click();
  await expect(existing(page)).toBeVisible();
  expect(cloud.changes).toEqual([]);
  await page.getByRole("button", { name: "Start over on this Beacon" }).click();
  await page.getByRole("button", { name: "Delete and start over" }).click();
  await atSignIn(page, "Allow");
  await walkSetup(page, { name: "Lena" });
  await expect(appUp(page)).toBeVisible();
  expect(cloud.changes.map((c) => c.replace(/\/accounts\/a+\/workers/, ""))).toEqual(["DELETE /scripts/om-relay?force=true", "PUT /scripts/om-relay", "POST /scripts/om-relay/subdomain"]);
  expect(cloud.revoked.count).toBe(2); // each sign-in's permission is handed back
});

test("I lost my other device: the one Beacon that was chosen takes this device's setup value, keeps its data, and the way back to the account opens", async ({ page, context }) => {
  test.setTimeout(180_000);
  const cloud = await cloudflareAccount([context], ["om-relay", "om-relay-2", "my-site"]);
  await signedRelease([context]);
  await signIn(page);
  await expect(existing(page)).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "I lost my other device" }).click();
  await expect(page.getByText(/your other devices lose control of it/)).toBeVisible();
  await page.getByRole("button", { name: "Take over this Beacon" }).click();
  await atSignIn(page, "Allow");
  await expect(page.getByText("You have more than one Beacon here. Which one do you mean?")).toBeVisible({ timeout: 60_000 });
  expect(cloud.changes).toEqual([]);
  await page.getByRole("button", { name: "Take over om-relay", exact: true }).click();
  await page.getByRole("button", { name: "Next: Secure this device" }).click({ timeout: 60_000 });
  await expect(page.getByLabel("Your recovery key")).toBeVisible({ timeout: 60_000 });
  expect(cloud.changes.map((c) => c.replace(/\/accounts\/a+\/workers/, ""))).toEqual(["PUT /scripts/om-relay", "POST /scripts/om-relay/subdomain"]);
  expect([...cloud.scripts]).toEqual(["om-relay", "om-relay-2", "my-site"]);
});

test("someone else uses this account: a second Beacon is made and the first is left alone", async ({ page, context }) => {
  test.setTimeout(180_000);
  const cloud = await cloudflareAccount([context]);
  await signedRelease([context]);
  await signIn(page);
  await expect(existing(page)).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Someone else uses this Cloudflare account" }).click();
  await atSignIn(page, "Allow");
  await walkSetup(page, { name: "Maya" });
  const made = cloud.changes.map((c) => c.replace(/\/accounts\/a+\/workers/, "").replace(/om-relay-[a-z2-7]{16}/, "<new>"));
  expect(made).toEqual(["PUT /scripts/<new>", "POST /scripts/<new>/subdomain"]);
  // The new Beacon got a forwarding app and a TURN key of its own (ADR-0381).
  for (const kind of [cloud.realtime.sfu_apps, cloud.realtime.turn_keys]) expect(kind.map((x) => x.name)).toEqual([expect.stringMatching(/^OM calls \(om-relay-[a-z2-7]{16}\)$/)]);
});

test("a backup in the account of the main Beacon: refused by address and by sign-in, and one that is there already says so", async ({ page, context }) => {
  test.setTimeout(180_000);
  const cloud = await cloudflareAccount([context], ["om-relay", "om-relay-2"]);
  await signedRelease([context]);
  await lockedOwner(page, MINE);
  const openBackups = async (): Promise<void> => {
    await page.goto("/settings/delivery");
    await reopen(page);
    const more = page.locator("details[data-settings-pass=more]");
    if (await more.getAttribute("open") === null) await more.locator("summary").click();
    await page.getByRole("button", { name: "More than one Beacon", exact: true }).click();
  };
  await openBackups();
  await page.getByRole("button", { name: "Add a backup Beacon" }).click();
  await page.getByLabel("Address of your Beacon").fill(SECOND_BEACON);
  await page.getByRole("button", { name: "Check and add" }).click();
  await expect(page.getByText("That Beacon is in the same account as your main one, so it would not be a backup. Nothing was added.")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Continue to Cloudflare" }).click();
  await atSignIn(page, "Allow");
  await expect(page.getByText(/Your main Beacon is in this Cloudflare account/)).toBeVisible({ timeout: 60_000 });
  expect(cloud.changes).toEqual([]);

  // One added before this rule stays, with the plain fact beside it.
  await page.evaluate(([a, b]) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("om-app-config", 1);
    open.onerror = () => { reject(new Error("seed failed")); };
    open.onsuccess = () => {
      const tx = open.result.transaction("config", "readwrite");
      tx.objectStore("config").put([{ url: a }, { url: b }], "homes-v1");
      tx.oncomplete = () => { open.result.close(); resolve(); };
    };
  }), [BEACON, SECOND_BEACON]);
  await openBackups();
  await expect(page.getByText("In the same account as your main Beacon, so it is not a real backup")).toBeVisible({ timeout: 30_000 });
});
