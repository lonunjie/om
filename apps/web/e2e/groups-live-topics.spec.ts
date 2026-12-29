// SPDX-License-Identifier: MPL-2.0
// Topics of a group (ADR-0412) on the real Core: made by an admin, written into by another member, and told to someone who joins later.
import { expect, test } from "@playwright/test";
import {
  closeAll, createGroup, expectSealedOnly, firstLink, hears, joinByLink, joinGroup, nextLink, openGroup, readyGroups, roomLog, say, startPerson, type Person,
} from "./groups-live-people.ts";
import { pressMessageAction } from "./helpers.ts";

test.use({ baseURL: "http://localhost:4180" });
test.setTimeout(240_000);

const everyone: Person[] = [];
test.afterEach(async () => { await closeAll(everyone.splice(0)); });

const topics = (p: Person) => p.page.getByRole("navigation", { name: "Topics" });

test("an admin starts a topic, a member writes in it, and someone who joins later is told it", async ({ browser }) => {
  const alice = await startPerson(browser, "Alice");
  everyone.push(alice);
  const bob = await joinByLink(browser, "Bob", await firstLink(alice), alice);
  everyone.push(bob);
  const carol = await joinByLink(browser, "Carol", await nextLink(alice), alice);
  everyone.push(carol);
  await readyGroups(bob);
  await readyGroups(carol);

  await createGroup(alice, "Trip", ["Bob"]);
  await joinGroup(bob, "Trip", "Alice");
  await openGroup(alice, "Trip");
  await say(alice, "hello bob");
  await hears(bob, "hello bob");

  await alice.page.getByRole("button", { name: /^People in Trip/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: "New topic" }).click();
  await alice.page.getByRole("dialog").getByRole("textbox", { name: "Topic name" }).fill("Packing list");
  await alice.page.getByRole("dialog").getByRole("button", { name: "Create topic" }).click();
  await expect(topics(alice).getByRole("button", { name: "Packing list", exact: true })).toHaveAttribute("aria-pressed", "true");

  await openGroup(bob, "Trip");
  await topics(bob).getByRole("button", { name: "Packing list", exact: true }).click({ timeout: 60_000 });
  await say(bob, "bring the tent");
  await hears(alice, "bring the tent");
  // What was said outside the topic is not in it.
  await expect(roomLog(bob).getByText("hello bob", { exact: true })).toHaveCount(0);
  await topics(bob).getByRole("button", { name: "All", exact: true }).click();
  await expect(roomLog(bob).getByText("hello bob", { exact: true })).toHaveCount(1);

  // Alice makes Bob a moderator of the topic (ADR-0434): he can take down what she writes in it.
  await topics(alice).getByRole("button", { name: "Change topic Packing list" }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: "Add moderator" }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: "Bob", exact: true }).click();
  await expect(alice.page.getByRole("dialog").getByRole("button", { name: "Remove Bob as moderator" })).toBeVisible({ timeout: 60_000 });
  await alice.page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await say(alice, "skip the pegs");
  await topics(bob).getByRole("button", { name: "Packing list", exact: true }).click();
  await hears(bob, "skip the pegs");
  await topics(bob).getByRole("button", { name: "Change topic Packing list" }).click({ timeout: 60_000 });
  await bob.page.getByRole("dialog").getByRole("button", { name: "Follow", exact: true }).click();
  await expect(bob.page.getByRole("dialog").getByRole("button", { name: "Follow", exact: true })).toHaveAttribute("aria-pressed", "true");
  await bob.page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await pressMessageAction(bob.page.getByRole("button", { name: "Remove for everyone: skip the pegs" }));
  await bob.page.getByRole("group", { name: "Remove this message for everyone?" }).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(roomLog(alice).getByText("Removed by a moderator")).toBeVisible({ timeout: 60_000 });
  await topics(bob).getByRole("button", { name: "All", exact: true }).click();

  await alice.page.getByRole("button", { name: /^People in Trip/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: /^People/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: "Invite Carol" }).click();
  await expect(alice.page.getByRole("dialog").getByText("Invited")).toBeVisible();
  await alice.page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await joinGroup(carol, "Trip", "Alice");
  await openGroup(carol, "Trip");
  await topics(carol).getByRole("button", { name: "Packing list", exact: true }).click({ timeout: 60_000 });
  await say(carol, "and a stove");
  await hears(alice, "and a stove");

  expectSealedOnly(alice, [/hello bob|bring the tent|and a stove|Packing list/]);
  expectSealedOnly(bob, [/hello bob|bring the tent|and a stove|Packing list/]);
  expectSealedOnly(carol, [/hello bob|bring the tent|and a stove|Packing list/]);
});

test("a message scheduled inside a topic keeps the topic and the person it names", async ({ browser }) => {
  const alice = await startPerson(browser, "Alice");
  everyone.push(alice);
  const bob = await joinByLink(browser, "Bob", await firstLink(alice), alice);
  everyone.push(bob);
  await readyGroups(bob);
  await createGroup(alice, "Trip", ["Bob"]);
  await joinGroup(bob, "Trip", "Alice");
  await openGroup(alice, "Trip");
  await alice.page.getByRole("button", { name: /^People in Trip/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: "New topic" }).click();
  await alice.page.getByRole("dialog").getByRole("textbox", { name: "Topic name" }).fill("Packing list");
  await alice.page.getByRole("dialog").getByRole("button", { name: "Create topic" }).click();
  await expect(topics(alice).getByRole("button", { name: "Packing list", exact: true })).toHaveAttribute("aria-pressed", "true");
  await openGroup(bob, "Trip");

  const box = alice.page.getByRole("textbox", { name: "Message the group" });
  await box.pressSequentially("@Bo");
  // The chat list beside it has options too: the mention picker's is the one named for the person alone.
  await expect(alice.page.getByRole("option", { name: "Bob", exact: true })).toBeVisible();
  await box.press("Enter");
  await box.pressSequentially("tent");
  await alice.page.getByRole("button", { name: "More", exact: true }).click();
  await alice.page.getByRole("button", { name: "Schedule for later" }).click();
  const form = alice.page.getByRole("form", { name: "Schedule this message" });
  // The form is minute-granular and refuses a time under 30 s away: the first whole minute at least 40 s ahead.
  const at = new Date(Math.ceil((Date.now() + 40_000) / 60_000) * 60_000);
  const pad = (n: number): string => String(n).padStart(2, "0");
  await form.getByLabel("Send at").fill(`${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`);
  await form.getByRole("button", { name: "Schedule" }).click();
  await expect(alice.page.getByRole("region", { name: "Scheduled messages" })).toContainText("Packing list");

  await topics(bob).getByRole("button", { name: "Packing list", exact: true }).click({ timeout: 60_000 });
  await expect(roomLog(bob).getByText("tent")).toBeVisible({ timeout: 150_000 });
  await expect(roomLog(bob).locator(".om-richtext__mention", { hasText: "@Bob" })).toBeVisible();
  await expect(alice.page.getByRole("region", { name: "Scheduled messages" })).toHaveCount(0, { timeout: 30_000 });
});
