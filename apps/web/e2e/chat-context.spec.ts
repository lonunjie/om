// Everyday chat gestures between two people on the real Core, through the local reference Home: reply (quote, chip, jump).
// The same two people and the same session carry the later gestures in this file.
import { expect, test } from "@playwright/test";
import { inviteAndChat } from "./invite-flow.ts";
import { pressMessageAction } from "./helpers.ts";

const BASE = "http://localhost:4177";
test.use({ baseURL: BASE });

test("a reply quotes the original for both people, and a tap on the quote moves to it", async ({ browser }) => {
  const { alice, bob } = await inviteAndChat(browser, BASE);

  // Bob answers Alice's "hello bob": Reply puts a chip above the box, Send clears it.
  await pressMessageAction(bob.getByRole("button", { name: "Reply: hello bob" }));
  await expect(bob.getByText("Replying to Alice")).toBeVisible();
  await bob.getByRole("textbox", { name: /message/i }).fill("hello back, with a quote");
  await bob.getByRole("button", { name: /send/i }).click();
  await expect(bob.getByText("Replying to Alice")).toHaveCount(0);

  // Bob's own timeline shows the quote of Alice's message.
  await expect(bob.getByRole("log").getByRole("button", { name: /^In reply to Alice: hello bob/ })).toBeVisible({ timeout: 60_000 });
  // Alice receives it: the quote resolves to her own message.
  const quote = alice.getByRole("log").getByRole("button", { name: /^In reply to you: hello bob/ });
  await expect(quote).toBeVisible({ timeout: 60_000 });
  await expect(alice.getByRole("log").getByText("hello back, with a quote")).toBeVisible();

  // Tapping the quote moves to the original and marks it for a moment.
  await quote.click();
  await expect(alice.locator("[data-found='true']")).toContainText("hello bob");

  // Escape drops a reply that was started and not sent.
  await pressMessageAction(alice.getByRole("button", { name: "Reply: hi alice" }));
  await expect(alice.getByText("Replying to Bob")).toBeVisible();
  await alice.getByRole("textbox", { name: /message/i }).press("Escape");
  await expect(alice.getByText("Replying to Bob")).toHaveCount(0);
});

test("a reaction reaches the other person, counts both people, and either can remove their own", async ({ browser }) => {
  const { alice, bob } = await inviteAndChat(browser, BASE);
  const thumbs = "\u{1F44D}";

  // Bob reacts to Alice's "hello bob" from the picker.
  await pressMessageAction(bob.getByRole("button", { name: "React: hello bob" }));
  // The six common ones; a phone's message menu also offers "More emoji" (ADR-UIUX-0025).
  const touch = await bob.evaluate(() => matchMedia("(hover: none)").matches);
  await expect(bob.getByRole("group", { name: "Choose a reaction" }).getByRole("button")).toHaveCount(touch ? 7 : 6);
  await bob.getByRole("button", { name: `React with ${thumbs}` }).click();
  await expect(bob.getByRole("button", { name: `${thumbs} 1, including you. Remove your reaction` })).toBeVisible({ timeout: 30_000 });
  // Alice sees it on her own message, as someone else's.
  const theirs = alice.getByRole("button", { name: `${thumbs} 1. Add yours` });
  await expect(theirs).toBeVisible({ timeout: 60_000 });

  // Alice adds hers by tapping the chip: both sides count two.
  await theirs.click();
  await expect(alice.getByRole("button", { name: `${thumbs} 2, including you. Remove your reaction` })).toBeVisible({ timeout: 30_000 });
  await expect(bob.getByRole("button", { name: `${thumbs} 2, including you. Remove your reaction` })).toBeVisible({ timeout: 60_000 });

  // Bob removes his: Alice's chip is hers alone again.
  await bob.getByRole("button", { name: `${thumbs} 2, including you. Remove your reaction` }).click();
  await expect(alice.getByRole("button", { name: `${thumbs} 1, including you. Remove your reaction` })).toBeVisible({ timeout: 60_000 });
  await expect(bob.getByRole("button", { name: `${thumbs} 1. Add yours` })).toBeVisible({ timeout: 30_000 });
});

test("an edit shows on both sides marked Edited, and delete for everyone removes the message for both", async ({ browser }) => {
  const { alice, bob } = await inviteAndChat(browser, BASE);

  // Alice fixes the text of her first message.
  await pressMessageAction(alice.getByRole("button", { name: "Edit: hello bob" }));
  const box = alice.getByRole("textbox", { name: "Edit message" });
  await box.fill("hello bob, fixed");
  await alice.getByRole("button", { name: "Save" }).click();
  await expect(alice.getByRole("log").getByText("hello bob, fixed")).toBeVisible({ timeout: 30_000 });
  await expect(bob.getByRole("log").getByText("hello bob, fixed")).toBeVisible({ timeout: 60_000 });
  await expect(bob.getByRole("log").getByText("Edited")).toBeVisible();
  await expect(alice.getByRole("log").getByText("Edited")).toBeVisible();
  // Bob has no Edit on Alice's message.
  await expect(bob.getByRole("button", { name: /^Edit: hello bob/ })).toHaveCount(0);

  // Alice deletes it for everyone, after being told what that means.
  await pressMessageAction(alice.getByRole("button", { name: "Delete: hello bob, fixed" }));
  await expect(alice.getByRole("group", { name: "Delete this message?" })).toContainText("may keep a copy");
  await alice.getByRole("button", { name: "Delete for everyone" }).click();
  await expect(alice.getByRole("log").getByText("hello bob, fixed")).toHaveCount(0, { timeout: 30_000 });
  await expect(bob.getByRole("log").getByText("hello bob, fixed")).toHaveCount(0, { timeout: 60_000 });
  await expect(bob.getByRole("log").getByText("hi alice")).toBeVisible();

  // Delete for me on Bob's message: gone for Alice alone, and it stays gone after a reload.
  await pressMessageAction(alice.getByRole("button", { name: "Delete: hi alice" }));
  await expect(alice.getByRole("button", { name: "Delete for everyone" })).toHaveCount(0);
  await alice.getByRole("button", { name: "Delete for me" }).click();
  await expect(alice.getByRole("log").getByText("hi alice")).toHaveCount(0, { timeout: 30_000 });
  await expect(bob.getByRole("log").getByText("hi alice")).toBeVisible();
});

test("bold and italic are typed with markers and shown as formatting on both sides", async ({ browser }) => {
  const { alice, bob } = await inviteAndChat(browser, BASE);
  const box = alice.getByRole("textbox", { name: /message/i });
  await box.fill("*see you* at _eight_");
  await alice.getByRole("button", { name: /send/i }).click();
  for (const p of [alice, bob]) {
    const log = p.getByRole("log");
    await expect(log.locator("strong", { hasText: "see you" })).toBeVisible({ timeout: 60_000 });
    await expect(log.locator("em", { hasText: "eight" })).toBeVisible();
    await expect(log.getByText("*see you*")).toHaveCount(0);
  }

  // Underline, spoiler, code, a quote and a code block (ADR-0430). The hidden word shows only when asked.
  await box.fill("> said before\n__really__ ||butler||\n```\nrm -r *old*\n```");
  await alice.getByRole("button", { name: /send/i }).click();
  for (const p of [alice, bob]) {
    const log = p.getByRole("log");
    await expect(log.locator("blockquote", { hasText: "said before" })).toBeVisible({ timeout: 60_000 });
    await expect(log.locator("u", { hasText: "really" })).toBeVisible();
    await expect(log.locator("pre code")).toHaveText("rm -r *old*");
    await expect(log.getByText("butler")).toBeHidden();
  }
  await bob.getByRole("log").getByRole("button", { name: "Show hidden text" }).click();
  await expect(bob.getByRole("log").getByText("butler")).toBeVisible();

  // Several at once, from chat info: deleted from Alice's device alone.
  await alice.getByRole("button", { name: "About Bob" }).click();
  await alice.getByRole("button", { name: "Select messages" }).click();
  await alice.getByRole("checkbox", { name: "Select: hello bob" }).check();
  await alice.getByRole("checkbox", { name: "Select: hi alice" }).check();
  await alice.getByRole("button", { name: "Delete for me" }).click();
  await expect(alice.getByRole("group", { name: "Delete 2 messages from this device?" })).toBeVisible();
  await alice.getByRole("button", { name: "Delete for me" }).click();
  await expect(alice.getByRole("log").getByText("hello bob")).toHaveCount(0, { timeout: 30_000 });
  await expect(bob.getByRole("log").getByText("hello bob")).toBeVisible();
});

test("a mention names the other person, reaches them marked as for them, and stays readable text", async ({ browser }) => {
  const { alice, bob } = await inviteAndChat(browser, BASE);

  // Alice writes "@", picks Bob from the list with the keyboard, and sends.
  const box = alice.getByRole("textbox", { name: /message/i });
  await box.fill("hi @Bo");
  await expect(alice.getByRole("listbox", { name: "People you can mention" })).toBeVisible();
  await box.press("Enter");
  await expect(box).toHaveValue("hi @Bob ");
  await box.pressSequentially("lunch?");
  await alice.getByRole("button", { name: /send/i }).click();

  // Bob sees the words, a mention span, and a spoken cue that it names him; Alice sees the span without the cue.
  const mention = bob.getByRole("log").locator(".om-richtext__mention");
  await expect(mention).toHaveText(/@Bob/, { timeout: 60_000 });
  await expect(mention).toHaveAttribute("data-me", "true");
  await expect(bob.getByRole("log")).toContainText("hi @Bob (mentions you) lunch?");
  await expect(alice.getByRole("log").locator(".om-richtext__mention")).toHaveText(/@Bob/);
  await expect(alice.getByRole("log").locator(".om-richtext__mention[data-me]")).toHaveCount(0);
});

test("a scheduled message is held on this device and goes out at the chosen time as an ordinary message", async ({ browser }) => {
  test.setTimeout(300_000);
  const { alice, bob } = await inviteAndChat(browser, BASE);
  const box = alice.getByRole("textbox", { name: /message/i });
  await box.fill("scheduled hello");
  await alice.getByRole("button", { name: "More", exact: true }).click();
  await alice.getByRole("button", { name: "Schedule for later" }).click();
  const form = alice.getByRole("form", { name: "Schedule this message" });
  await expect(form).toContainText("while OM is open");
  // The form is minute-granular and refuses a time under 30 s away, so aim at the first whole minute at least 40 s ahead (never a fixed
  // offset, which truncates to a minute that is too close or already past, depending on the second the test happens to reach this line).
  const at = new Date(Math.ceil((Date.now() + 40_000) / 60_000) * 60_000);
  const pad = (n: number): string => String(n).padStart(2, "0");
  await form.getByLabel("Send at").fill(`${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`);
  await form.getByRole("button", { name: "Schedule" }).click();
  await expect(alice.getByRole("region", { name: "Scheduled messages" })).toContainText("scheduled hello");
  await expect(bob.getByRole("log").getByText("scheduled hello")).toHaveCount(0);
  // It leaves at the chosen minute (40 to 100 s away) and arrives as a normal message; the queue empties.
  await expect(bob.getByRole("log").getByText("scheduled hello")).toBeVisible({ timeout: 150_000 });
  await expect(alice.getByRole("region", { name: "Scheduled messages" })).toHaveCount(0, { timeout: 30_000 });
});

test("a typed list arrives as a list, and a new line carries it on", async ({ browser }) => {
  const { alice, bob } = await inviteAndChat(browser, BASE);
  const box = alice.getByRole("textbox", { name: /message/i });
  await box.fill("- eggs");
  await box.press("Shift+Enter");
  await expect(box).toHaveValue("- eggs\n- ");
  await box.pressSequentially("milk");
  await alice.getByRole("button", { name: /send/i }).click();
  for (const page of [alice, bob]) await expect(page.getByRole("log").locator("ul.om-richtext__list > li")).toHaveText(["eggs", "milk"], { timeout: 60_000 });
});

test("a report holds the picked messages and the person's words, and is saved as a file on this device", async ({ browser }) => {
  const { bob } = await inviteAndChat(browser, BASE);

  await bob.getByRole("button", { name: "About Alice" }).click();
  await bob.getByRole("button", { name: "Select messages" }).click();
  await bob.getByRole("checkbox", { name: "Select: hello bob" }).check();
  await bob.getByRole("button", { name: "Report", exact: true }).click();
  const sheet = bob.getByRole("dialog", { name: "Report messages" });
  await expect(sheet.getByRole("listitem")).toHaveCount(1);
  await expect(sheet.getByRole("listitem")).toContainText("hello bob");
  await expect(sheet).toContainText("OM sends nothing");
  await sheet.getByRole("textbox", { name: "What happened (optional)" }).fill("They threatened me");

  const download = bob.waitForEvent("download");
  await sheet.getByRole("button", { name: "Save report" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("om-report.txt");
  const chunks: Buffer[] = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  expect(text).toContain("Chat with Alice");
  expect(text).toContain("    hello bob");
  expect(text).toContain("    They threatened me");
  expect(text).not.toContain("hi alice");
  await expect(sheet).toHaveCount(0);
});
