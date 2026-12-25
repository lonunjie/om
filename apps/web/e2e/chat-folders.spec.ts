// Folders for chats (ADR-0386), at a phone and a desktop width: nothing until one is made, made from a chat's row menu, switched
// above the list, kept over a reload, renamed and deleted by keyboard without losing the chat.
import { expect, test } from "@playwright/test";
import { inviteAndChat, shot } from "./invite-flow.ts";

const BASE = "http://localhost:4177";
test.use({ baseURL: BASE });

test("a folder is made, used, renamed and deleted, on a phone and a desktop width", async ({ browser }) => {
  const { bob } = await inviteAndChat(browser, BASE);
  for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    await bob.setViewportSize(size);
    await bob.goto("/");
    const row = bob.getByRole("option", { name: /Alice/ });
    const folders = bob.getByRole("group", { name: "Folders" });
    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(folders).toHaveCount(0);

    await row.click({ button: "right" });
    await bob.getByRole("dialog", { name: "Alice" }).getByRole("button", { name: "Folders" }).click();
    const sheet = bob.getByRole("dialog", { name: "Folders for Alice" });
    await sheet.getByRole("textbox", { name: "New folder name" }).fill("Work");
    await sheet.getByRole("button", { name: "Create" }).click();
    await expect(sheet.getByRole("checkbox", { name: "Work" })).toBeChecked();
    await shot(bob, `folders-sheet-${String(size.width)}`);
    await bob.keyboard.press("Escape");

    // The folder is sealed in the background: give it a moment before the page goes.
    await bob.waitForTimeout(1000);
    await bob.reload();
    await folders.getByRole("button", { name: "Work" }).click({ timeout: 60_000 });
    await expect(row).toBeVisible();
    await shot(bob, `folders-list-${String(size.width)}`);

    // Out of the folder, the chat is still under All.
    await row.click({ button: "right" });
    await bob.getByRole("dialog", { name: "Alice" }).getByRole("button", { name: "Folders" }).click();
    await sheet.getByRole("checkbox", { name: "Work" }).uncheck();
    await bob.keyboard.press("Escape");
    await expect(bob.getByText("No chats in this folder")).toBeVisible();

    await bob.getByRole("button", { name: "Edit folders" }).press("Enter");
    const edit = bob.getByRole("dialog", { name: "Folders", exact: true });
    const name = edit.getByRole("textbox", { name: "Name of Work" });
    await name.fill("Team");
    await name.press("Enter");
    await edit.getByRole("button", { name: "Delete Team" }).press("Enter");
    await edit.getByRole("button", { name: "Delete folder" }).press("Enter");
    await bob.keyboard.press("Escape");
    await expect(folders).toHaveCount(0);
    await expect(row).toBeVisible();
    await bob.waitForTimeout(1000);
  }
});
