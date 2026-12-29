// Calls, People and Files as optional tabs (ADR-0159), at a phone and a desktop width: no tab bar until one is added in
// Appearance, shown in the person's order, kept over a reload, and gone again when the last is removed.
import { expect, test } from "@playwright/test";
import { inviteAndChat, shot } from "./invite-flow.ts";

const BASE = "http://localhost:4177";
test.use({ baseURL: BASE });

test("tabs are added, ordered, used and removed, on a phone and a desktop width", async ({ browser }) => {
  const { bob } = await inviteAndChat(browser, BASE);
  for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    await bob.setViewportSize(size);
    await bob.goto("/settings/appearance/more");
    const calls = bob.getByRole("checkbox", { name: "Calls" });
    await expect(calls).toBeVisible({ timeout: 60_000 });
    await calls.check();
    await bob.getByRole("checkbox", { name: "People" }).check();
    await bob.getByRole("checkbox", { name: "Files" }).check();
    await bob.getByRole("button", { name: "Move People earlier" }).click();
    await shot(bob, `tabs-setting-${String(size.width)}`);

    await bob.goto("/");
    // A wide window shows the same destinations in the bar or the side rail, whichever the width calls for.
    const nav = size.width < 600 ? bob.getByRole("tablist") : bob.getByRole("navigation", { name: "Main navigation" });
    const item = (name: string) => size.width < 600 ? nav.getByRole("tab", { name }) : nav.getByRole("button", { name });
    await expect(item("People")).toBeVisible({ timeout: 60_000 });
    const names = size.width < 600 ? nav.getByRole("tab") : nav.getByRole("button");
    await expect(names).toHaveText([/^Chats/, "People", "Calls", "Files"]);

    await item("People").click();
    await expect(bob.getByRole("heading", { name: "People", level: 1 })).toBeVisible();
    await shot(bob, `tabs-people-${String(size.width)}`);
    await bob.getByRole("button", { name: "Alice", exact: true }).click();
    await expect(bob.getByRole("heading", { name: "Alice" })).toBeVisible();
    await bob.goBack();
    await expect(bob.getByRole("heading", { name: "People", level: 1 })).toBeVisible();

    await item("Calls").click();
    await expect(bob.getByText("No missed calls")).toBeVisible();
    await expect(bob.getByRole("button", { name: "Audio call: Alice" })).toBeVisible();
    await shot(bob, `tabs-calls-${String(size.width)}`);
    await item("Files").click();
    await expect(bob.getByText("No files yet")).toBeVisible();
    await item("Chats").click();
    await expect(bob.getByRole("option", { name: /Alice/ })).toBeVisible();

    await bob.goto("/settings/appearance/more");
    for (const name of ["Calls", "People", "Files"]) await bob.getByRole("checkbox", { name }).uncheck({ timeout: 60_000 });
    await bob.goto("/");
    await expect(bob.getByRole("option", { name: /Alice/ })).toBeVisible({ timeout: 60_000 });
    await expect(bob.getByRole("tablist")).toHaveCount(0);
    await expect(bob.getByRole("navigation", { name: "Main navigation" })).toHaveCount(0);
  }
});
