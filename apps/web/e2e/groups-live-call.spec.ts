// A real group call with two devices of one person (ADR-0300, ADR-0377): the second device joins muted and says why, each device keeps its
// own tile marked as the same person's, and the call counts people. The call runs before the second device is linked and while the first one
// reloads, and both see it afterwards (ADR-0383). Chromium only: it needs the fake microphone.
import { expect, test, type Page } from "@playwright/test";
import {
  closeAll, createGroup, firstLink, GROUPS_APP, joinByLink, joinGroup, openGroup, readyGroups, startPerson, type Person,
} from "./groups-live-people.ts";
import { noPasskeys, toList } from "./helpers.ts";

test.use({ baseURL: GROUPS_APP });

const GROUP = "Walkers";
const people: Person[] = [];
test.afterEach(async () => {
  await closeAll(people);
  people.length = 0;
});

const bar = (page: Page) => page.locator(".om-group-call");
const tiles = (page: Page) => bar(page).locator(".om-group-call__peer");

test("two devices of one person in a group call read as one person", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "needs Chromium's fake microphone");
  test.setTimeout(900_000);
  const nora = await startPerson(browser, "Nora");
  people.push(nora);
  const ben = await joinByLink(browser, "Ben", await firstLink(nora), nora);
  people.push(ben);
  await readyGroups(nora);
  await createGroup(nora, GROUP, ["Ben"]);
  await joinGroup(ben, GROUP, "Nora");

  // Nora starts a call and Ben joins it.
  await openGroup(nora, GROUP);
  await bar(nora.page).getByRole("button", { name: "Start a call" }).click();
  await expect(bar(nora.page).getByRole("button", { name: "Mute microphone" })).toBeVisible({ timeout: 60_000 });
  await openGroup(ben, GROUP);
  await bar(ben.page).getByRole("button", { name: "Join the call" }).click({ timeout: 90_000 });
  await expect(bar(ben.page).getByRole("heading", { name: "In the call, 2 people" })).toBeVisible({ timeout: 90_000 });

  // Nora links a second device. The app loads again on the way, which takes her out of the call: Ben sees nobody else in it.
  await nora.page.goto("/settings/devices");
  await nora.page.getByRole("button", { name: "Add a device" }).click();
  await nora.page.getByRole("button", { name: "Show the code and link" }).click();
  const link = ((await nora.page.locator("code.om-devices__link").textContent({ timeout: 60_000 })) ?? "").trim();
  const context = await browser.newContext({ baseURL: GROUPS_APP });
  const phone = await context.newPage();
  await noPasskeys(phone);
  const second: Person = { name: "Nora-phone", page: phone, context, wire: [], wasm: [], trail: [] };
  people.push(second);
  await phone.goto("/");
  await phone.getByRole("button", { name: "Say hi" }).first().click();
  await phone.getByRole("button", { name: "I already use OM" }).click();
  await phone.getByRole("button", { name: "Next: Secure this device" }).click();
  await phone.getByLabel("Link from your other device").fill(link);
  await phone.getByRole("button", { name: "Continue" }).click();
  await nora.page.getByRole("button", { name: "The codes match. Link it" }).click({ timeout: 60_000 });
  await expect(tiles(ben.page)).toHaveCount(0, { timeout: 90_000 });
  await expect(nora.page.getByText("The new device is linked.").first()).toBeVisible({ timeout: 60_000 });
  await expect(phone.getByRole("button", { name: "Settings" })).toBeVisible({ timeout: 90_000 });
  await toList(phone);
  // The group follows to the phone as an invitation, held until the groups files are fetched.
  await phone.getByRole("region", { name: "Group invitations waiting" }).getByRole("button", { name: "Open invitation" }).click({ timeout: 180_000 });
  const listed = phone.getByRole("option", { name: new RegExp(GROUP) });
  const join = phone.getByRole("region", { name: "Group invitations", exact: true }).getByRole("button", { name: "Join" });
  await expect(listed.or(join).first()).toBeVisible({ timeout: 120_000 });
  if (await join.isVisible()) await join.click();
  await expect(listed).toBeVisible({ timeout: 120_000 });

  // Both of Nora's devices see the call that Ben is still in: the one that started again, and the one that came while it ran.
  await nora.page.goto("/");
  for (const p of [nora, second]) {
    await openGroup(p, GROUP);
    await expect(bar(p.page).getByRole("button", { name: "Join the call" })).toBeVisible({ timeout: 90_000 });
  }

  // Nora joins again on her first device, and Ben leaves for now.
  await bar(nora.page).getByRole("button", { name: "Join the call" }).click();
  await expect(bar(nora.page).getByRole("button", { name: "Mute microphone" })).toBeVisible({ timeout: 60_000 });
  await expect(bar(ben.page).getByRole("heading", { name: "In the call, 2 people" })).toBeVisible({ timeout: 90_000 });
  await bar(ben.page).getByRole("button", { name: "Leave" }).click();

  // The phone sees that the call is its own, joins, and is muted with the reason.
  await expect(bar(phone).getByText("You’re in this call on your other device")).toBeVisible({ timeout: 90_000 });
  await bar(phone).getByRole("button", { name: "Join the call" }).click();
  await expect(bar(phone).getByRole("button", { name: "Unmute microphone" })).toBeVisible({ timeout: 60_000 });
  await expect(bar(phone).getByText("your other device is already in this call", { exact: false })).toBeVisible();
  for (const page of [nora.page, phone]) {
    await expect(bar(page).getByRole("heading", { name: "You’re in the call on two devices. Waiting for others to join." })).toBeVisible({ timeout: 90_000 });
    await expect(tiles(page)).toHaveCount(1);
    await expect(tiles(page).getByText("You", { exact: true })).toBeVisible();
    await expect(tiles(page).getByText("Other device", { exact: true })).toBeVisible();
    await expect(tiles(page).getByText("Connected", { exact: true })).toBeVisible({ timeout: 90_000 });
  }

  // Ben joins again: two people, and Nora's second tile is marked under her name.
  await openGroup(ben, GROUP);
  await bar(ben.page).getByRole("button", { name: "Join the call" }).click();
  await expect(bar(ben.page).getByRole("button", { name: "Mute microphone" })).toBeVisible({ timeout: 60_000 });
  await expect(bar(ben.page).getByRole("heading", { name: "In the call, 2 people" })).toBeVisible({ timeout: 90_000 });
  await expect(tiles(ben.page)).toHaveCount(2);
  await expect(tiles(ben.page).getByText("Nora", { exact: true })).toHaveCount(2);
  await expect(tiles(ben.page).getByText("Other device", { exact: true })).toHaveCount(1);
  await expect(tiles(ben.page).getByText("Connected", { exact: true })).toHaveCount(2, { timeout: 90_000 });
  await expect(bar(nora.page).getByRole("heading", { name: "In the call, 2 people" })).toBeVisible({ timeout: 90_000 });
});
