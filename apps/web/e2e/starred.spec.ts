// Starred messages (ADR-0385), at a phone and a desktop width: star from the message, open the list, jump to the message, kept
// over a reload, and a message deleted for everyone leaves the list.
import { expect, test } from "@playwright/test";
import { pressMessageAction } from "./helpers.ts";
import { inviteAndChat, shot } from "./invite-flow.ts";

const BASE = "http://localhost:4177";
test.use({ baseURL: BASE });

test("a message is starred, found in Starred messages and gone once deleted, on a phone and a desktop width", async ({ browser }) => {
  const { alice, bob } = await inviteAndChat(browser, BASE);
  for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const text = `keep this ${String(size.width)}`;
    await alice.setViewportSize(size);
    await alice.goto("/");
    await alice.getByRole("option", { name: /Bob/ }).click({ timeout: 60_000 });
    await alice.getByRole("textbox", { name: /message/i }).fill(text);
    await alice.getByRole("button", { name: /send/i }).click();
    await expect(bob.getByRole("log").getByText(text)).toBeVisible({ timeout: 60_000 });
    await pressMessageAction(alice.getByRole("button", { name: `Star: ${text}` }));
    await expect(alice.getByRole("button", { name: `Unstar: ${text}` })).toBeVisible();

    // The star is sealed in the background: give it a moment before the page goes.
    await alice.waitForTimeout(1000);
    await alice.goto("/");
    await alice.getByRole("button", { name: "Starred messages" }).click({ timeout: 60_000 });
    const list = alice.getByRole("region", { name: "Starred messages" });
    await expect(list.getByText(text)).toBeVisible({ timeout: 60_000 });
    await shot(alice, `starred-list-${String(size.width)}`);
    await list.getByRole("button", { name: new RegExp(`Bob.*${text}`) }).click();
    const log = alice.getByRole("log", { name: "Messages" });
    await expect(log.locator("li[data-found=true]")).toContainText(text);

    await pressMessageAction(alice.getByRole("button", { name: `Delete: ${text}` }));
    await alice.getByRole("button", { name: "Delete for everyone" }).click();
    await expect(log.getByText(text)).toHaveCount(0, { timeout: 60_000 });
    // On a phone the chat covers the list: go back to it.
    if (size.width < 600) await alice.getByRole("button", { name: "Back" }).click();
    await expect(list).toBeVisible();
    await expect(list.getByText(text)).toHaveCount(0);
  }
});
