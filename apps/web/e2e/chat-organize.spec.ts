// Pin a chat and mark it unread (ADR-0384), at a phone and a desktop width: press and hold on a touch screen, right click and
// keyboard with a mouse, kept over a reload, and opening the chat clears unread.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { inviteAndChat, shot } from "./invite-flow.ts";

const BASE = "http://localhost:4177";
test.use({ baseURL: BASE });

/** One finger held still, through the browser's own touch input (Chromium only). */
async function hold(page: Page, row: Locator): Promise<void> {
  const box = await row.boundingBox();
  if (box === null) throw new Error("no row to touch");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await page.waitForTimeout(800);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test("a chat is pinned and marked unread from its row, on a phone and a desktop width", async ({ browser, browserName, hasTouch }) => {
  const { bob } = await inviteAndChat(browser, BASE);
  await bob.setViewportSize({ width: 390, height: 844 });
  // What Bob has read is sealed a moment after it is shown; leaving sooner would count it as new and offer no "Mark as unread".
  await bob.waitForTimeout(1000);
  await bob.goto("/");
  const row = bob.getByRole("option", { name: /Alice/ });
  const menu = bob.getByRole("dialog", { name: "Alice" });
  await expect(row).toBeVisible({ timeout: 60_000 });

  if (hasTouch && browserName === "chromium") await hold(bob, row);
  else await row.click({ button: "right" });
  // The lift pressed nothing: still the list, with the menu over it.
  await expect(menu).toBeVisible();
  expect(new URL(bob.url()).hash).toBe("");
  await shot(bob, "organize-menu-phone");
  await menu.getByRole("button", { name: "Mark as unread" }).click();
  await expect(row).toHaveAttribute("data-unread", "true");
  await row.click({ button: "right" });
  await menu.getByRole("button", { name: "Pin", exact: true }).click();
  await expect(row).toHaveAttribute("data-pinned", "true");

  // Both are kept on this device, sealed in the background: give it a moment before the page goes.
  await bob.waitForTimeout(1000);
  await bob.reload();
  await expect(row).toHaveAttribute("data-pinned", "true", { timeout: 60_000 });
  await expect(row).toHaveAttribute("data-unread", "true");
  await shot(bob, "organize-list-phone");

  // Opening the chat clears unread, not the pin.
  await row.click();
  await expect(bob.getByRole("log", { name: "Messages" })).toBeVisible();
  await bob.setViewportSize({ width: 1280, height: 800 });
  await expect(row).not.toHaveAttribute("data-unread", "true");
  await expect(row).toHaveAttribute("data-pinned", "true");

  // The keyboard reaches the same menu.
  await bob.getByRole("listbox", { name: "Conversations" }).focus();
  await bob.keyboard.press("Shift+F10");
  await menu.getByRole("button", { name: "Unpin" }).click();
  await expect(row).not.toHaveAttribute("data-pinned", "true");
  await bob.keyboard.press("Shift+F10");
  await menu.getByRole("button", { name: "Mark as unread" }).click();
  await expect(row).toHaveAttribute("data-unread", "true");
});
