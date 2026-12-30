// Group links on the real Core, in a real browser (ADR-0373): an admin makes a link, a person who has never used OM opens it and asks,
// the admin lets them in and both talk, without either becoming the other's contact; the admin ends the link and a later opener is told.
import { expect, test } from "@playwright/test";
import {
  closeAll, createGroup, expectSealedOnly, firstLink, GROUPS_APP, hears, joinByLink, letIn, openByGroupLink, openGroup, readyGroups, say,
  startPerson, type Person,
} from "./groups-live-people.ts";
import { toList } from "./helpers.ts";

test.use({ baseURL: GROUPS_APP });

const GROUP = "Walkers";
const people: Person[] = [];
test.afterEach(async () => {
  await closeAll(people);
  people.length = 0;
});

/** The group's page for links: People in the group, More controls, Group links. */
async function openLinks(admin: Person) {
  await openGroup(admin, GROUP);
  await admin.page.getByRole("button", { name: new RegExp(`^People in ${GROUP}`) }).click();
  const sheet = admin.page.getByRole("dialog");
  await sheet.getByRole("button", { name: "More controls" }).click();
  await sheet.getByRole("button", { name: "Group links" }).click();
  return sheet;
}

/** The person asks to join from the join sheet, then closes it. */
async function ask(p: Person): Promise<void> {
  const sheet = p.page.getByRole("dialog", { name: "Join a group" });
  await expect(sheet.getByText(`The link says this group is called ${GROUP}`)).toBeVisible();
  await sheet.getByRole("button", { name: "Ask to join" }).click();
  await expect(sheet.getByText("Waiting for an admin")).toBeVisible({ timeout: 60_000 });
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(sheet).toBeHidden();
}

test("a group link: a new person asks by it and is let in, both talk, and once it is ended a later opener is told", async ({ browser }) => {
  test.setTimeout(600_000);
  const nora = await startPerson(browser, "Nora");
  people.push(nora);
  const ben = await joinByLink(browser, "Ben", await firstLink(nora), nora);
  people.push(ben);
  await readyGroups(nora);
  await createGroup(nora, GROUP, ["Ben"]);

  // Nora makes a link; it can be copied only once her delivery service has it.
  const links = await openLinks(nora);
  await links.getByRole("button", { name: "Make a link" }).click();
  await expect(links.getByText(/lose this group until they update/)).toBeVisible();
  await links.getByRole("button", { name: "Make link" }).click();
  // The link is not written out (ADR-UIUX-0028); the row carries it for Copy and Share.
  const row = links.locator("[data-group-link]");
  await expect(row).toBeVisible({ timeout: 90_000 });
  const link = (await row.getAttribute("data-group-link")) ?? "";
  expect(link.startsWith(`${GROUPS_APP}/#group/`)).toBe(true);
  await links.getByRole("button", { name: "Close", exact: true }).click();

  // Rex has never used OM. Nora is asked, says yes, and they talk.
  const rex = await openByGroupLink(browser, "Rex", link);
  people.push(rex);
  await ask(rex);
  await letIn(nora, rex, GROUP);
  await toList(rex.page);
  await expect(rex.page.getByRole("option", { name: new RegExp(GROUP) })).toBeVisible({ timeout: 120_000 });
  await openGroup(rex, GROUP);
  await say(rex, "hello from rex");
  await openGroup(nora, GROUP);
  await hears(nora, "hello from rex");
  await say(nora, "welcome rex");
  await hears(rex, "welcome rex");
  await toList(nora.page);
  await expect(nora.page.getByRole("option", { name: /^Rex/ })).toHaveCount(0); // asking makes nobody a contact

  // Nora ends the link.
  const again = await openLinks(nora);
  await again.getByRole("button", { name: "End link" }).click();
  await again.getByRole("group", { name: "End this link?" }).getByRole("button", { name: "End link" }).click();
  await expect(again.locator("[data-group-link]")).toHaveCount(0, { timeout: 60_000 });
  await again.getByRole("button", { name: "Close", exact: true }).click();

  // The link still reads on a new device; asking finds out that it has ended.
  const sam = await openByGroupLink(browser, "Sam", link);
  people.push(sam);
  await ask(sam);
  await toList(sam.page);
  const card = sam.page.getByRole("region", { name: "Group invitations", exact: true }).locator(".om-group-invite").filter({ hasText: GROUP });
  await expect(card.getByText("This link has ended")).toBeVisible({ timeout: 120_000 });

  expectSealedOnly(nora, [/hello from rex/, /welcome rex/]);
});
