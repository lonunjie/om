// Joining a group by link before setting up (ADR-0453), on the real Core over two real reference Homes: an admin's link carries guest
// places on the admin's Beacon; a person with no OM types a name, is let in and both talk. No Beacon is set up on the way.
import { expect, test } from "@playwright/test";
import {
  closeAll, createGroup, firstLink, hears, joinGroup, letIn, openGroup, say, SETUP_APP, startLockedPerson, type Person,
} from "./groups-live-people.ts";
import { E2E_ADMISSION_SECRET_2, LOCKED_RELAY_2 } from "./admission-fixture.ts";
import { noPasskeys, toList } from "./helpers.ts";

const GROUP = "Trail";
const people: Person[] = [];
test.afterEach(async () => {
  await closeAll(people);
  people.length = 0;
});

test("a group link with guest places: a new person types a name, is let in and both talk", async ({ browser }) => {
  test.setTimeout(600_000);
  // The second locked Home: a Home keeps at most 32 unused guest places, and earlier specs' invites fill most of the first one's.
  const alice = await startLockedPerson(browser, "Alice", { address: LOCKED_RELAY_2, secret: E2E_ADMISSION_SECRET_2 });
  people.push(alice);
  const invite = await firstLink(alice);
  const bob = await startLockedPerson(browser, "Bob");
  people.push(bob);
  await bob.page.getByText("Have an invite?").click();
  await bob.page.getByLabel("Invitation link").fill(invite);
  await bob.page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(bob.page.getByRole("button", { name: "Settings" })).toBeVisible({ timeout: 60_000 });
  const request = alice.page.getByRole("region", { name: "Message request" }).filter({ hasText: "Bob" });
  await expect(request).toBeVisible({ timeout: 60_000 });
  await request.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(alice.page.getByRole("option", { name: /Bob/ })).toBeVisible({ timeout: 60_000 });
  await createGroup(alice, GROUP, ["Bob"]);
  await joinGroup(bob, GROUP, "Alice");

  await openGroup(alice, GROUP);
  await alice.page.getByRole("button", { name: new RegExp(`^People in ${GROUP}`) }).click();
  const sheet = alice.page.getByRole("dialog");
  await sheet.getByRole("button", { name: "More controls" }).click();
  await sheet.getByRole("button", { name: "Group links" }).click();
  await sheet.getByRole("button", { name: "Make a link" }).click();
  await sheet.getByRole("button", { name: "Make link" }).click();
  // The link is not written out (ADR-UIUX-0028); the row carries it, with the places once they are made.
  const row = sheet.locator("[data-group-link]");
  await expect(row).toHaveAttribute("data-group-link", /~/, { timeout: 90_000 });
  const link = (await row.getAttribute("data-group-link")) ?? "";
  expect(link).toMatch(/\/#group\/[A-Za-z0-9_-]+~[A-Za-z0-9_-]{32}/); // guest places ride in the link
  await sheet.getByRole("button", { name: "Close", exact: true }).click();

  const context = await browser.newContext({ baseURL: SETUP_APP });
  const page = await context.newPage();
  await noPasskeys(page);
  const rex: Person = { name: "Rex", page, context, wire: [], wasm: [], trail: [] };
  people.push(rex);
  await page.goto(link);
  await expect(page.getByRole("heading", { name: `Join ${GROUP}` })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Your name").fill("Rex");
  await page.getByRole("button", { name: "Join", exact: true }).click();
  const join = page.getByRole("dialog", { name: "Join a group" });
  await expect(join).toBeVisible({ timeout: 120_000 });
  await join.getByRole("button", { name: "Ask to join" }).click();
  await expect(join.getByText("Waiting for an admin")).toBeVisible({ timeout: 60_000 });
  await join.getByRole("button", { name: "Close", exact: true }).click();
  // Letting Rex in keeps their guest place (ADR-0453): Alice's device tells her Beacon.
  const kept: string[] = [];
  alice.page.on("request", (r) => { if (r.url().endsWith("/v1/sponsorship/guests/place")) kept.push(r.postData() ?? ""); });
  await letIn(alice, rex, GROUP);
  await expect.poll(() => kept.some((b) => b.includes('"keep":true')), { timeout: 60_000 }).toBe(true);
  await toList(page);
  await expect(page.getByRole("option", { name: new RegExp(GROUP) })).toBeVisible({ timeout: 120_000 });
  await openGroup(rex, GROUP);
  await say(rex, "hello from rex");
  await openGroup(alice, GROUP);
  await hears(alice, "hello from rex");
  await say(alice, "welcome rex");
  await hears(rex, "welcome rex");
});
