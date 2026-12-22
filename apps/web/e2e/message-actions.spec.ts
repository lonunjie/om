// Message actions on a phone-sized screen (ADR-UIUX-0021), with real touches: a tap and a press-and-hold open the message's
// menu, a swipe replies, and the bubbles carry no buttons. Skipped where the screen can hover; this is emulation, not a phone.
import { expect, test, type Page } from "@playwright/test";
import { inviteAndChat } from "./invite-flow.ts";

const BASE = "http://localhost:4177";
test.use({ baseURL: BASE });

/** One finger from here to there, through the browser's own touch input (Chromium only: there is no such door elsewhere). */
async function finger(page: Page, from: { x: number; y: number }, by: number, holdMs: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
  if (holdMs > 0) await page.waitForTimeout(holdMs);
  for (let step = 1; by !== 0 && step <= 8; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + (by * step) / 8, y: from.y }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test("on a phone, a message is tapped, held or swiped, and shows no buttons of its own", async ({ browser, browserName, hasTouch }) => {
  test.skip(!hasTouch, "a screen that can hover keeps the per-message buttons");
  const { alice, bob } = await inviteAndChat(browser, BASE);
  const log = bob.getByRole("log", { name: "Messages" });
  const bubble = log.locator(".om-conv-view__bubble").filter({ hasText: "hello bob" }).first();
  await expect(bubble).toBeVisible({ timeout: 60_000 });
  await bob.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  // A short message stays on one line: the bubble's width comes from the screen, not from its own words.
  expect((await bubble.boundingBox())?.height).toBeLessThan(55);
  // Still there for a screen reader or a keyboard, but taking no room.
  const button = bob.getByRole("button", { name: "Reply: hello bob" });
  expect((await button.boundingBox())?.width).toBeLessThanOrEqual(1);

  const menu = bob.getByRole("dialog", { name: "Message options" });
  await bubble.tap();
  await expect(menu.getByRole("button", { name: "Copy text" })).toBeVisible();
  await menu.getByRole("button", { name: "Close" }).click();
  await expect(menu).toHaveCount(0);

  // Reached by keyboard, it shows (a script's own focus after a touch would not count as keyboard focus).
  await button.focus();
  await bob.keyboard.press("Shift+Tab");
  await bob.keyboard.press("Tab");
  await expect(button).toBeFocused();
  expect((await button.boundingBox())?.width).toBeGreaterThan(30);

  if (browserName !== "chromium") return;
  await bob.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  const box = await bubble.boundingBox();
  if (box === null) throw new Error("no bubble to touch");
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  await finger(bob, middle, 0, 800);
  await expect(menu).toBeVisible();
  // The finger coming up pressed nothing in the menu that opened under it.
  await expect(bob.getByText("Replying to Alice")).toHaveCount(0);
  await menu.getByRole("button", { name: "Close" }).click();

  await finger(bob, middle, 90, 0);
  await expect(bob.getByText("Replying to Alice")).toBeVisible();
  await expect(menu).toHaveCount(0);
  await expect(alice.getByRole("log", { name: "Messages" })).toBeVisible();
});
