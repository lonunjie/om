// SPDX-License-Identifier: MPL-2.0
// A community (ADR-0415) on the real Core: an admin makes one around a group and adds a second, and a member of the first
// sees both.
import { expect, test } from "@playwright/test";
import {
  closeAll, createGroup, expectSealedOnly, firstLink, joinByLink, joinGroup, openGroup, readyGroups, startPerson, type Person,
} from "./groups-live-people.ts";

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
  await row.click();
  return sheet;
};

test("an admin makes a community of two groups and a member of one sees both", async ({ browser }) => {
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

  // Bob is only in Trip: Garden is listed to him, to ask an admin for.
  await openGroup(bob, "Trip");
  await expect(async () => {
    const sheet = await communityPage(bob, "Trip");
    try {
      await expect(sheet.getByText("Garden", { exact: true })).toBeVisible({ timeout: 2000 });
    } finally {
      await sheet.getByRole("button", { name: "Close" }).click();
    }
  }).toPass({ timeout: 120_000 });

  expectSealedOnly(alice, [/Neighbours|Garden/]);
  expectSealedOnly(bob, [/Neighbours|Garden/]);
});
