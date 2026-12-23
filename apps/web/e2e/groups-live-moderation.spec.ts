// Members' invitations (ADR-0372) and pause and block (ADR-0371) on the real Core over the local reference Home, each person in a browser
// context of their own, driving only what a person can do on screen.
import { expect, test } from "@playwright/test";
import {
  closeAll, createGroup, firstLink, hears, joinByLink, joinGroup, meet, nextLink, openGroup, readyGroups, say, startPerson, type Person,
} from "./groups-live-people.ts";

test.use({ baseURL: "http://localhost:4180" });
test.setTimeout(300_000);

const everyone: Person[] = [];
test.afterEach(async () => { await closeAll(everyone.splice(0)); });

/** The group's People page. */
async function people(p: Person, group: string) {
  await openGroup(p, group);
  await p.page.getByRole("button", { name: new RegExp(`^People in ${group}`) }).click();
  const sheet = p.page.getByRole("dialog");
  await sheet.getByRole("button", { name: /^People/ }).click();
  return sheet;
}
const close = (p: Person) => p.page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
/** One member's page. */
async function person(p: Person, group: string, name: string) {
  const sheet = await people(p, group);
  await sheet.getByRole("list", { name: "People in this group" }).getByRole("button", { name: new RegExp(name) }).click();
  return sheet;
}

test("an ordinary member invites a third person, the admin's device completes it, and all three talk", async ({ browser }) => {
  const alice = await startPerson(browser, "Alice");
  everyone.push(alice);
  const bob = await joinByLink(browser, "Bob", await firstLink(alice), alice);
  everyone.push(bob);
  const carol = await joinByLink(browser, "Carol", await nextLink(bob), bob); // Carol and Alice have never met
  everyone.push(carol);
  await readyGroups(bob);
  await readyGroups(carol);
  await createGroup(alice, "Trio", ["Bob"]);
  await joinGroup(bob, "Trio", "Alice");

  const sheet = await people(bob, "Trio");
  await sheet.getByRole("button", { name: "Invite Carol" }).click();
  await expect(sheet.getByText("Invited").first()).toBeVisible();
  await close(bob);
  await joinGroup(carol, "Trio", "Bob");

  await say(carol, "carol is here");
  await openGroup(alice, "Trio");
  await hears(alice, "carol is here");
  await hears(bob, "carol is here");
  await say(alice, "welcome carol");
  await hears(carol, "welcome carol");
  await say(bob, "told you");
  await hears(carol, "told you");
  await hears(alice, "told you");
});

test("an admin pauses a member, who sees why they cannot write, and then lets them back", async ({ browser }) => {
  const alice = await startPerson(browser, "Alice");
  everyone.push(alice);
  const bob = await joinByLink(browser, "Bob", await firstLink(alice), alice);
  everyone.push(bob);
  await readyGroups(bob);
  await createGroup(alice, "Quiet", ["Bob"]);
  await joinGroup(bob, "Quiet", "Alice");

  const sheet = await person(alice, "Quiet", "Bob");
  await sheet.getByRole("button", { name: "Pause", exact: true }).click();
  await sheet.getByRole("group", { name: "Pause Bob?" }).getByRole("button", { name: "Pause", exact: true }).click();
  await expect(sheet.getByRole("button", { name: "End pause" })).toBeVisible({ timeout: 60_000 });

  await expect(bob.page.getByText(/^You are paused until about .*, so you cannot write here/)).toBeVisible({ timeout: 60_000 });
  await expect(bob.page.getByRole("textbox", { name: "Message the group" })).toHaveCount(0);

  await sheet.getByRole("button", { name: "End pause" }).click();
  await expect(sheet.getByRole("button", { name: "Pause", exact: true })).toBeVisible({ timeout: 60_000 });
  await close(alice);
  await say(bob, "back again");
  await hears(alice, "back again");
});

test("a blocked person cannot come back by a new invitation", async ({ browser }) => {
  const alice = await startPerson(browser, "Alice");
  everyone.push(alice);
  const bob = await joinByLink(browser, "Bob", await firstLink(alice), alice);
  everyone.push(bob);
  const carol = await joinByLink(browser, "Carol", await nextLink(alice), alice);
  everyone.push(carol);
  await meet(bob, carol, await nextLink(carol));
  await readyGroups(bob);
  await readyGroups(carol);
  await createGroup(alice, "Club", ["Bob", "Carol"]);
  await joinGroup(bob, "Club", "Alice");
  await joinGroup(carol, "Club", "Alice");

  const sheet = await person(alice, "Club", "Bob");
  await sheet.getByRole("button", { name: "Block from group" }).click();
  await sheet.getByRole("group", { name: "Block Bob from Club?" }).getByRole("button", { name: "Block from group" }).click();
  // The page is left once the block has gone through; "Back" before that would only step off the person's page.
  await expect(sheet.getByRole("list", { name: "People in this group" })).toBeVisible({ timeout: 60_000 });
  await sheet.getByRole("button", { name: "Back", exact: true }).click();
  await sheet.getByRole("button", { name: /^More controls/ }).click();
  await sheet.getByRole("button", { name: /^Safety/ }).click();
  await expect(alice.page.getByRole("dialog").getByRole("button", { name: "Unblock Bob" })).toBeVisible({ timeout: 60_000 });
  await close(alice);

  // Everyone sees who is blocked, and Core refuses a new invitation from another member.
  const other = await people(carol, "Club");
  // Until the block reaches Carol, Bob is still a member and Core would answer that instead.
  const list = other.getByRole("list", { name: "People in this group" });
  await expect(list).toBeVisible();
  await expect(list.getByText("Bob", { exact: true })).toHaveCount(0, { timeout: 60_000 });
  await other.getByRole("button", { name: "Invite Bob" }).click({ timeout: 60_000 });
  await expect(other.getByRole("alert")).toHaveText("They are blocked from this group. Unblock them first.");
});
