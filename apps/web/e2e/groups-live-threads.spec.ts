// SPDX-License-Identifier: MPL-2.0
// A reply thread under a group message (ADR-0426) on the real Core: the replies reach the others inside the thread, not in the group.
import { expect, test } from "@playwright/test";
import { pressMessageAction } from "./helpers.ts";
import { closeAll, createGroup, expectSealedOnly, firstLink, hears, joinByLink, joinGroup, openGroup, readyGroups, roomLog, say, startPerson, type Person } from "./groups-live-people.ts";

test.use({ baseURL: "http://localhost:4180" });
test.setTimeout(240_000);

const everyone: Person[] = [];
test.afterEach(async () => { await closeAll(everyone.splice(0)); });

test("a reply thread is kept under its message for both people", async ({ browser }) => {
  const alice = await startPerson(browser, "Alice");
  everyone.push(alice);
  const bob = await joinByLink(browser, "Bob", await firstLink(alice), alice);
  everyone.push(bob);
  await readyGroups(bob);
  await createGroup(alice, "Trip", ["Bob"]);
  await joinGroup(bob, "Trip", "Alice");
  await openGroup(alice, "Trip");
  await say(alice, "who brings food?");
  await hears(bob, "who brings food?");

  await pressMessageAction(bob.page.getByRole("button", { name: "Reply in thread: who brings food?" }));
  await expect(bob.page.getByRole("heading", { name: "Thread", level: 2 })).toBeVisible();
  await say(bob, "I will bring rice");

  await alice.page.getByRole("button", { name: "New replies in a thread" }).click({ timeout: 60_000 });
  await hears(alice, "I will bring rice");
  await say(alice, "and I bring beans");
  await hears(bob, "and I bring beans");

  await alice.page.locator(".om-group-thread__back").click();
  await expect(roomLog(alice).getByText("I will bring rice", { exact: true })).toHaveCount(0);
  await expect(alice.page.getByRole("button", { name: "2 replies" })).toBeVisible();
  await bob.page.locator(".om-group-thread__back").click();
  await expect(bob.page.getByRole("button", { name: /^2 replies/ })).toBeVisible();
  await expect(roomLog(bob).getByText("and I bring beans", { exact: true })).toHaveCount(0);

  expectSealedOnly(alice, [/who brings food|bring rice|bring beans/]);
  expectSealedOnly(bob, [/who brings food|bring rice|bring beans/]);
});
