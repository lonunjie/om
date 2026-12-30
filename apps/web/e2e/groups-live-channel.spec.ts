// A channel's discussion group (ADR-0439) on the real Core: the owner names one of their groups; a reader who is in that group opens it
// from the channel, and loses the way there when the owner takes it off again. Two people, each with their own locked Home.
import { expect, test } from "@playwright/test";
import { reopen, toList } from "./helpers.ts";
import { closeAll, createGroup, firstLink, joinGroup, meet, startLockedPerson, type Person } from "./groups-live-people.ts";

test.use({ baseURL: "http://localhost:4179" });
test.setTimeout(360_000);

const everyone: Person[] = [];
test.afterEach(async () => { await closeAll(everyone.splice(0)); });

test("a reader in the channel's discussion group opens it from the channel", async ({ browser }) => {
  const olive = await startLockedPerson(browser, "Olive");
  everyone.push(olive);
  const invite = await firstLink(olive);
  const rosa = await startLockedPerson(browser, "Rosa");
  everyone.push(rosa);
  await firstLink(rosa);
  await meet(rosa, olive, invite);
  await createGroup(olive, "Gardeners", ["Rosa"]);
  await joinGroup(rosa, "Gardeners", "Olive");

  await toList(olive.page);
  await olive.page.getByRole("button", { name: "New conversation" }).click();
  await olive.page.getByRole("dialog", { name: "New conversation" }).getByRole("button", { name: "New channel" }).click();
  await olive.page.getByRole("dialog", { name: "New channel" }).getByLabel("Name").fill("Garden news");
  await olive.page.getByRole("button", { name: "Create channel" }).click();
  await expect(olive.page.getByRole("heading", { name: "Garden news", level: 2 })).toBeVisible({ timeout: 60_000 });

  await olive.page.getByRole("button", { name: "About this channel" }).click();
  await olive.page.getByRole("button", { name: "Add a discussion group" }).click();
  await olive.page.getByRole("dialog", { name: "Discussion group" }).getByRole("button", { name: "Gardeners" }).click();
  await expect(olive.page.getByRole("button", { name: "Discussion: Gardeners" })).toBeVisible({ timeout: 60_000 });
  await expect(olive.page.getByText("Not sent yet. OM sends it when it can")).toHaveCount(0);

  await olive.page.getByRole("button", { name: "Share channel" }).click();
  const share = olive.page.getByRole("dialog", { name: "Share channel" });
  const link = (await share.locator("[data-channel-link]").getAttribute("data-channel-link")) ?? "";
  expect(link).toMatch(/\/#channel\//);
  await share.getByRole("button", { name: "Close" }).click();

  await rosa.page.goto(link);
  await reopen(rosa.page);
  const found = rosa.page.getByRole("dialog", { name: "Garden news" });
  await expect(found).toBeVisible({ timeout: 60_000 });
  await found.getByRole("button", { name: "Follow" }).click();
  const there = rosa.page.getByRole("button", { name: "Discussion: Gardeners" });
  await expect(there).toBeVisible({ timeout: 60_000 });
  await there.click();
  await expect(rosa.page.getByRole("log", { name: "Group messages" })).toBeVisible();

  // Taken off again: the reader's channel loses it the next time it is opened.
  await olive.page.getByRole("button", { name: "About this channel" }).click();
  await olive.page.getByRole("button", { name: "Change group" }).click();
  await olive.page.getByRole("button", { name: "Remove discussion group" }).click();
  await expect(olive.page.getByRole("button", { name: "Discussion: Gardeners" })).toHaveCount(0, { timeout: 60_000 });
  await expect(olive.page.getByText("Not sent yet. OM sends it when it can")).toHaveCount(0);
  await toList(rosa.page);
  await rosa.page.getByRole("option", { name: /Garden news/ }).click();
  await expect(rosa.page.getByRole("heading", { name: "Garden news", level: 2 })).toBeVisible();
  await expect(rosa.page.getByRole("button", { name: "Discussion: Gardeners" })).toHaveCount(0, { timeout: 60_000 });
});
