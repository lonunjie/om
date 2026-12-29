// Earlier messages for a new member (ADR-0431) on the real Core: three people, each a browser context of their own. Alice lets new
// people see earlier messages, says something, then adds Carol; Carol gets what was said since, under Alice's name, and nothing from
// before. The Home sees sealed objects only.
import { expect, test } from "@playwright/test";
import { closeAll, createGroup, expectSealedOnly, firstLink, hears, joinGroup, meet, nextLink, openGroup, roomLog, say, startLockedPerson, type Person } from "./groups-live-people.ts";

test.use({ baseURL: "http://localhost:4179" });
test.setTimeout(300_000);

const everyone: Person[] = [];
test.afterEach(async () => { await closeAll(everyone.splice(0)); });

test("a new member sees what was said since the group let them, under the name of who shared it", async ({ browser }) => {
  const alice = await startLockedPerson(browser, "Alice");
  everyone.push(alice);
  const link = await firstLink(alice);
  const bob = await startLockedPerson(browser, "Bob");
  everyone.push(bob);
  await meet(bob, alice, link);
  const carol = await startLockedPerson(browser, "Carol");
  everyone.push(carol);
  await meet(carol, alice, await nextLink(alice));

  await createGroup(alice, "Trip", ["Bob"]);
  await joinGroup(bob, "Trip", "Alice");
  await openGroup(alice, "Trip");
  await say(alice, "said before sharing");
  await hears(bob, "said before sharing");

  await alice.page.getByRole("button", { name: /^People in Trip/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: /^More controls/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: /^Safety/ }).click();
  const safety = alice.page.getByRole("dialog", { name: "Safety" });
  await safety.getByRole("button", { name: "Show them to new people" }).click();
  await safety.getByRole("group", { name: "Make this group less strict?" }).getByRole("button", { name: "Make less strict" }).click();
  await expect(safety.getByText("New people also get messages sent since this was turned on.")).toBeVisible({ timeout: 30_000 });
  await safety.getByRole("button", { name: "Close" }).click();
  await say(alice, "meet at the harbour");

  await alice.page.getByRole("button", { name: /^People in Trip/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: /^People/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: "Invite Carol" }).click();
  await expect(alice.page.getByRole("dialog").getByText("Invited")).toBeVisible();
  await alice.page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await joinGroup(carol, "Trip", "Alice");

  const earlier = roomLog(carol).getByRole("group").filter({ hasText: "Earlier messages from Alice" });
  await expect(earlier.getByText("meet at the harbour")).toBeVisible({ timeout: 60_000 });
  await expect(roomLog(carol).getByText("said before sharing")).toHaveCount(0);

  for (const p of everyone) expectSealedOnly(p, [/said before sharing/, /meet at the harbour/]);
});
