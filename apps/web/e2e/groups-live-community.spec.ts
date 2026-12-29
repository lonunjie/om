// SPDX-License-Identifier: MPL-2.0
// A community (ADR-0415) on the real Core: an admin makes one around a group and adds a second. A member of the first is
// told their group is part of it, sees no list until they join, and then sees both groups. The maker then removes them.
import { expect, test } from "@playwright/test";
import {
  closeAll, createGroup, expectSealedOnly, firstLink, joinByLink, joinGroup, openGroup, readyGroups, startPerson, type Person,
} from "./groups-live-people.ts";
import { toList } from "./helpers.ts";

test.use({ baseURL: "http://localhost:4180" });
test.setTimeout(240_000);

const everyone: Person[] = [];
test.afterEach(async () => { await closeAll(everyone.splice(0)); });

const communityPage = async (p: Person, group: string) => {
  await openGroup(p, group);
  await p.page.getByRole("button", { name: new RegExp(`^People in ${group}`) }).click();
  const sheet = p.page.getByRole("dialog");
  const row = sheet.getByRole("button", { name: /^Community/ });
  if (await row.count() === 0) await sheet.getByRole("button", { name: /^More controls/ }).click();
  // The group may not have heard of its community yet: close the sheet so that a retry starts clean.
  await row.click({ timeout: 5000 }).catch(async (e: unknown) => { await sheet.getByRole("button", { name: "Close" }).click(); throw e; });
  return sheet;
};

test("an admin makes a community of two groups and a member of one joins to see both", async ({ browser }) => {
  const alice = await startPerson(browser, "Alice");
  everyone.push(alice);
  const bob = await joinByLink(browser, "Bob", await firstLink(alice), alice);
  everyone.push(bob);
  await readyGroups(bob);
  await createGroup(alice, "Trip", ["Bob"]);
  await joinGroup(bob, "Trip", "Alice");

  const first = await communityPage(alice, "Trip");
  await first.getByRole("textbox", { name: "Community name" }).fill("Neighbours");
  await first.getByRole("button", { name: "Create community" }).click();
  await expect(first.getByRole("heading", { name: "Neighbours" })).toBeVisible({ timeout: 60_000 });
  await first.getByRole("button", { name: "Close" }).click();

  await createGroup(alice, "Garden", ["Bob"]);
  const second = await communityPage(alice, "Garden");
  await second.getByRole("button", { name: "Add to Neighbours" }).click();
  await expect(second.getByRole("heading", { name: "Neighbours" })).toBeVisible({ timeout: 60_000 });
  await second.getByRole("button", { name: "Close" }).click();

  // Bob is only in Trip. He is told it is part of the community, holds no list, and joins it.
  await openGroup(bob, "Trip");
  await expect(async () => {
    const sheet = await communityPage(bob, "Trip");
    try {
      await expect(sheet.getByRole("button", { name: "Join community" })).toBeVisible({ timeout: 2000 });
      await expect(sheet.getByText("Garden", { exact: true })).toHaveCount(0);
      await sheet.getByRole("button", { name: "Join community" }).click();
    } finally {
      await sheet.getByRole("button", { name: "Close" }).click();
    }
  }).toPass({ timeout: 120_000 });
  await expect(async () => {
    const sheet = await communityPage(bob, "Trip");
    try {
      await expect(sheet.getByText("Garden", { exact: true })).toBeVisible({ timeout: 2000 });
    } finally {
      await sheet.getByRole("button", { name: "Close" }).click();
    }
  }).toPass({ timeout: 120_000 });

  // The maker renames it, and the member's list follows.
  await openGroup(alice, "Trip");
  const renaming = await communityPage(alice, "Trip");
  await renaming.getByRole("button", { name: "Rename" }).click();
  await renaming.getByRole("textbox", { name: "Community name" }).fill("Our street");
  await renaming.getByRole("button", { name: "Save", exact: true }).click();
  await expect(renaming.getByRole("heading", { name: "Our street" })).toBeVisible({ timeout: 60_000 });
  await renaming.getByRole("button", { name: "Close" }).click();
  await expect(async () => {
    const sheet = await communityPage(bob, "Trip");
    try {
      await expect(sheet.getByRole("heading", { name: "Our street" })).toBeVisible({ timeout: 2000 });
    } finally {
      await sheet.getByRole("button", { name: "Close" }).click();
    }
  }).toPass({ timeout: 120_000 });

  // The same community is listed from the chats, and a group there opens.
  const back = bob.page.getByRole("button", { name: "Back to chats" });
  if (await back.isVisible()) await back.click();
  await bob.page.getByRole("button", { name: "Communities" }).click();
  await expect(bob.page.getByRole("heading", { name: "Our street" })).toBeVisible();
  await bob.page.getByRole("button", { name: /^Trip/ }).click();
  await expect(bob.page.getByRole("button", { name: /^People in Trip/ })).toBeVisible();

  // Alice takes Bob out of the community and, ticked, out of her group in it (ADR-0441).
  await openGroup(alice, "Trip");
  const removing = await communityPage(alice, "Trip");
  await removing.getByRole("button", { name: /^Remove .+ from the community$/ }).click();
  await removing.getByRole("checkbox", { name: "Also remove them from Trip" }).check();
  await removing.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(removing.getByText("Removed", { exact: true })).toBeVisible({ timeout: 60_000 });
  await removing.getByRole("button", { name: "Close" }).click();
  await toList(bob.page);
  await expect(bob.page.getByRole("option", { name: /Trip/ })).toHaveCount(0, { timeout: 120_000 });

  expectSealedOnly(alice, [/Neighbours|Garden|Our street/]);
  expectSealedOnly(bob, [/Neighbours|Garden|Our street/]);
});
