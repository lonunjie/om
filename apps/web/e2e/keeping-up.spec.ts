// What people expect while a chat runs: addresses in a message open, reading further up is not interrupted, a way back down, a count
// on the tab for what arrived out of sight, and (desktop) a file dragged onto the window is staged. Runs on every screen size.
import { expect, test, type Page } from "@playwright/test";
import { inviteAndChat } from "./invite-flow.ts";

const BASE = "http://localhost:4177";
test.use({ baseURL: BASE });

/** `shows`: words that stand together on the screen (an address in the message is its own element). */
async function say(page: Page, text: string, shows = text): Promise<void> {
  await page.getByRole("textbox", { name: /message/i }).fill(text);
  await page.getByRole("button", { name: /send/i }).click();
  await expect(page.getByRole("log", { name: "Messages" }).getByText(shows).last()).toBeVisible({ timeout: 60_000 });
}

/** The pane that scrolls around the conversation. */
const scrollTop = (page: Page): Promise<number> => page.locator(".om-conv-view").evaluate((view) => {
  for (let p = view.parentElement; p !== null; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p.scrollTop;
  return -1;
});

test("links open, older messages stay put, new ones are counted and dropped files are staged", async ({ browser, hasTouch }) => {
  test.setTimeout(300_000);
  const { alice, bob } = await inviteAndChat(browser, BASE);
  const log = bob.getByRole("log", { name: "Messages" });

  await say(alice, "the menu is at https://example.org/menu.", "the menu is at");
  const link = log.getByRole("link", { name: /https:\/\/example\.org\/menu/ });
  await expect(link).toHaveAttribute("href", "https://example.org/menu", { timeout: 60_000 });
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");

  // Enough to be several screens long on a desktop too.
  for (let i = 1; i <= 30; i++) await say(alice, `line ${String(i)} of a long story`);
  await expect(log.getByText("line 30 of a long story")).toBeInViewport({ timeout: 60_000 });
  await expect(bob.getByRole("button", { name: "Go to newest message" })).toHaveCount(0);

  // Bob reads back to the start, as a wheel or a finger would take him.
  await log.getByText("the menu is at").scrollIntoViewIfNeeded();
  const down = bob.getByRole("button", { name: "Go to newest message" });
  await expect(down).toBeVisible();
  const reading = await scrollTop(bob);
  await say(alice, "and one more thing");
  const fresh = bob.getByRole("button", { name: "New messages" });
  await expect(fresh).toBeVisible({ timeout: 60_000 });
  expect(Math.abs((await scrollTop(bob)) - reading)).toBeLessThan(5);
  await fresh.click();
  await expect(log.getByText("and one more thing")).toBeInViewport();
  await expect(bob.getByRole("button", { name: /newest message|New messages/ })).toHaveCount(0);

  // Out of sight: what arrives is counted on the tab, and the count goes when Bob looks again.
  const visibility = (state: "hidden" | "visible") => bob.evaluate((to) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => to });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
  await visibility("hidden");
  await say(alice, "are you there");
  await expect(bob).toHaveTitle(/^\(1\) Chats · OM$/, { timeout: 60_000 });
  await visibility("visible");
  await expect(bob).toHaveTitle("Chats · OM");

  // Each day is headed once.
  await expect(log.getByText("Today", { exact: true })).toHaveCount(1);

  if (hasTouch) return; // nothing is dragged onto a phone
  const files = await bob.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["milk, eggs"], "shopping.txt", { type: "text/plain" }));
    return data;
  });
  await bob.dispatchEvent("body", "drop", { dataTransfer: files });
  await expect(bob.getByText("shopping.txt")).toBeVisible();
});
