// A photo in a group (ADR-0368) on the real Core: two people, each a browser context of their own with their own locked Home (the one
// Home that holds files). Alice sends a picture with a few words; Bob fetches nothing until he opens it himself; neither the words nor
// the file name ever reach a Home in the clear.
import { expect, test } from "@playwright/test";
import { pressMessageAction, toList } from "./helpers.ts";
import { closeAll, createGroup, expectSealedOnly, firstLink, hears, joinGroup, openGroup, roomLog, startLockedPerson, type Person } from "./groups-live-people.ts";

test.use({ baseURL: "http://localhost:4179" });
test.setTimeout(300_000);

const everyone: Person[] = [];
test.afterEach(async () => { await closeAll(everyone.splice(0)); });

// A one-pixel PNG: enough for a browser to decode and paint in the viewer.
const PHOTO = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("a photo in a group: sent with words, fetched only when opened", async ({ browser }) => {
  const alice = await startLockedPerson(browser, "Alice");
  everyone.push(alice);
  const link = await firstLink(alice);
  const bob = await startLockedPerson(browser, "Bob");
  everyone.push(bob);
  await bob.page.getByText("Have an invite?").click();
  await bob.page.getByLabel("Invitation link").fill(link);
  await bob.page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(bob.page.getByRole("button", { name: "Settings" })).toBeVisible({ timeout: 60_000 });
  const request = alice.page.getByRole("region", { name: "Message request" }).filter({ hasText: "Bob" });
  await expect(request).toBeVisible({ timeout: 60_000 });
  await request.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(alice.page.getByRole("option", { name: /Bob/ })).toBeVisible({ timeout: 60_000 });

  await createGroup(alice, "Trip", ["Bob"]);
  await joinGroup(bob, "Trip", "Alice");
  await openGroup(alice, "Trip");

  // The browser's own file dialog cannot be driven; without it OM uses an ordinary file input, which Playwright can.
  await alice.page.evaluate(() => { Object.defineProperty(window, "showOpenFilePicker", { value: undefined, configurable: true }); });
  await alice.page.getByRole("button", { name: "More", exact: true }).click();
  const [chooser] = await Promise.all([alice.page.waitForEvent("filechooser"), alice.page.getByRole("button", { name: "Attach a file" }).click()]);
  await chooser.setFiles({ name: "harbour.png", mimeType: "image/png", buffer: PHOTO });
  const tray = alice.page.getByRole("list", { name: "Ready to send" });
  await expect(tray).toContainText("harbour.png");
  await alice.page.getByRole("textbox", { name: "Message the group" }).fill("the harbour this morning");
  await alice.page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(tray).toBeHidden({ timeout: 60_000 });
  await hears(alice, "the harbour this morning");

  await openGroup(bob, "Trip");
  await hears(bob, "the harbour this morning");
  await expect(roomLog(bob).getByRole("button", { name: "View harbour.png" })).toBeVisible(); // a tile, with no file name on it
  await expect(bob.page.locator("img[src^='blob:']")).toHaveCount(0); // nothing was fetched on arrival
  const photo = roomLog(bob).getByRole("button", { name: "View harbour.png" });
  await photo.click(); // the first press fetches it and shows it in the chat
  await expect(photo.locator("img[src^='blob:']")).toBeVisible({ timeout: 60_000 });
  await photo.click(); // the next one opens it full screen
  const viewer = bob.page.getByRole("dialog");
  await expect(viewer.locator("img[src^='blob:']")).toBeVisible({ timeout: 60_000 });
  await viewer.getByRole("button", { name: "Close" }).first().click();
  const [download] = await Promise.all([bob.page.waitForEvent("download"), roomLog(bob).getByRole("button", { name: "Download harbour.png" }).click()]);
  expect(download.suggestedFilename()).toBe("harbour.png");

  // Forwarded to Bob's own chat with Alice: sealed again for it, and Alice opens it there (ADR-0410).
  await pressMessageAction(bob.page.getByRole("button", { name: "Forward: the harbour this morning" }));
  await bob.page.getByRole("button", { name: "Forward to Alice" }).click();
  await expect(bob.page.getByText("Forwarded to Alice")).toBeVisible({ timeout: 60_000 });
  await toList(alice.page);
  await alice.page.getByRole("option", { name: /Bob/ }).click();
  const direct = alice.page.getByRole("log");
  await expect(direct.getByText("the harbour this morning")).toBeVisible({ timeout: 60_000 });
  const [copy] = await Promise.all([alice.page.waitForEvent("download"), direct.getByRole("button", { name: "Download harbour.png" }).click()]);
  expect(copy.suggestedFilename()).toBe("harbour.png");
  // Delete for me there takes it off Alice's screen alone (ADR-0411).
  await pressMessageAction(alice.page.getByRole("button", { name: "Delete: the harbour this morning" }));
  await alice.page.getByRole("button", { name: "Delete for me" }).click();
  await expect(direct.getByText("the harbour this morning")).toHaveCount(0, { timeout: 30_000 });
  await toList(alice.page);
  await openGroup(alice, "Trip");

  // View once in a group (ADR-0404): the member can open it, once.
  await alice.page.getByRole("button", { name: "More", exact: true }).click();
  const [second] = await Promise.all([alice.page.waitForEvent("filechooser"), alice.page.getByRole("button", { name: "Attach a file" }).click()]);
  await second.setFiles({ name: "once.png", mimeType: "image/png", buffer: PHOTO });
  await alice.page.getByRole("switch", { name: "View once" }).check();
  await alice.page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(tray).toBeHidden({ timeout: 60_000 });
  await roomLog(bob).getByRole("button", { name: "Open once" }).click({ timeout: 60_000 });
  await expect(bob.page.getByRole("dialog", { name: "View once photo" }).locator("img[src^='blob:']")).toBeVisible({ timeout: 60_000 });
  await bob.page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click();
  await expect(roomLog(bob).getByText("Opened", { exact: true })).toBeVisible();

  for (const p of everyone) expectSealedOnly(p, [/the harbour this morning/, /harbour\.png/]);
});
