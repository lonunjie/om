// Live location and Status (ADR-0405) between two people through the local reference Home: the real Core, a real position
// from the browser, and nothing readable on the wire.
import { expect, test, type Page } from "@playwright/test";
import { noPasskeys, onboard, walkSetup, addIdentity, toList, switchIdentity } from "./helpers.ts";

test.use({ baseURL: "http://localhost:4177", permissions: ["geolocation"], geolocation: { latitude: 14.5, longitude: 121 } });

const RELAY = "http://127.0.0.1:8788";

// The position permission and the wait for a move are the same everywhere; one engine, phone and desktop, is enough.
test.skip(({ browserName }) => browserName !== "chromium", "runs on Chromium only");

type Who = "alice" | "bob";
async function asIdentity(page: Page, state: { who: Who }, who: Who): Promise<void> {
  if (state.who === who) return;
  await toList(page);
  await switchIdentity(page);
  state.who = who;
}

test("a live location moves and stops, and a status reaches the person picked", async ({ page, context }, info) => {
  const wire: { url: string; body: string }[] = [];
  page.on("request", (r) => { if (r.url().startsWith(RELAY)) wire.push({ url: r.url(), body: r.postDataBuffer()?.toString("latin1") ?? "" }); });
  await noPasskeys(page);

  await onboard(page, { stopAt: "invite" });
  await page.getByRole("switch", { name: "Add whoever opens it first" }).uncheck();
  await page.getByRole("button", { name: "Show my QR" }).click();
  const link = (await page.locator("code[translate=no]").first().textContent())?.trim() ?? "";
  await addIdentity(page);
  await walkSetup(page, { stopAt: "invite" });
  await page.getByText("Have an invite?").click();
  await page.getByLabel("Invitation link").fill(link);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();

  const me = { who: "bob" as Who };
  await asIdentity(page, me, "alice");
  await page.getByRole("region", { name: "Message request" }).getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => wire.findIndex((w) => w.url.endsWith("/v1/keys/fetch")) >= 0, { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(3000);

  // Alice shares where she is for an hour.
  await page.getByRole("option").click();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("button", { name: "Share your location" }).click();
  await page.screenshot({ path: info.outputPath("share-choice.png") });
  await page.getByRole("button", { name: "1 hour" }).click();
  await expect(page.getByRole("log").getByText("14.5000", { exact: false })).toBeVisible();
  await expect(page.getByText(/Sharing your live location with/)).toBeVisible();

  // She moves; the move is sent without waking anybody.
  await context.setGeolocation({ latitude: 14.51, longitude: 121 });
  await expect.poll(() => wire.some((w) => w.url.endsWith("/v1/relay/deposit-quiet")), { timeout: 90_000 }).toBe(true);
  await expect(page.getByRole("log").getByText("14.5100", { exact: false })).toBeVisible({ timeout: 90_000 });
  await page.screenshot({ path: info.outputPath("sharing.png") });

  await asIdentity(page, me, "bob");
  await page.getByRole("option").click();
  await expect(page.getByRole("log").getByText("14.5100", { exact: false })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("received.png") });
  // A phone is offered its maps app for the place; a computer is not. Nothing is fetched to make the link.
  const maps = page.getByRole("log").getByRole("link", { name: "Open in maps" });
  if (info.project.name.startsWith("phone")) await expect(maps).toHaveAttribute("href", /^geo:14\.5100000,121\.0000000\?q=/);
  else await expect(maps).toHaveCount(0);

  await asIdentity(page, me, "alice");
  await page.getByRole("button", { name: "Stop sharing" }).first().click();
  await expect(page.getByText(/Sharing your live location with/)).toHaveCount(0);
  await asIdentity(page, me, "bob");
  await page.getByRole("option").click();
  await expect(page.getByRole("log").getByText("Live location ended")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("log").getByText("14.5100", { exact: false })).toHaveCount(0);

  // Alice posts a status to Bob; it is in Status, not in the chat.
  await asIdentity(page, me, "alice");
  await toList(page);
  await page.getByRole("button", { name: "Status" }).click();
  await page.getByRole("button", { name: "New status" }).click();
  await page.getByRole("textbox", { name: "Your status" }).fill("at the beach today");
  await page.getByRole("checkbox", { name: "Everyone here" }).check();
  await page.screenshot({ path: info.outputPath("post.png") });
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByText("Sent to 1 person")).toBeVisible();

  await asIdentity(page, me, "bob");
  await toList(page);
  await expect(page.getByRole("button", { name: /Status.*1 new/ })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("row.png") });
  await page.getByRole("button", { name: /Status/ }).click();
  await expect(page.getByText("at the beach today")).toBeVisible();
  await page.screenshot({ path: info.outputPath("status.png") });
  // Status is a place: nothing is wider than the screen, the controls are big enough to tap, and Back leaves it for the list.
  await expect(page).toHaveURL(/\/status$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  for (const control of await page.getByRole("region", { name: "Status" }).getByRole("button").all()) {
    expect((await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(40);
  }
  await page.goBack();
  await expect(page).not.toHaveURL(/\/status$/);
  await page.getByRole("button", { name: /Status/ }).click();
  await page.getByRole("button", { name: "Reply" }).click();
  await expect(page.getByRole("log")).toBeVisible();
  await expect(page.getByRole("log").getByText("at the beach today")).toHaveCount(0);

  for (const w of wire) for (const secret of ["at the beach today", "geo:14", "Sharing my live location"]) expect(w.body).not.toContain(secret);
});
