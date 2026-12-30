// A chat backup file, end to end in a real browser on the real Core: two people talk, one saves a backup file, a brand-new browser
// (a fresh install with its own identity) restores it and can read the history but not reply. Wrong passwords, a changed file and a
// file that is not a backup are refused in plain words and import nothing. The real password cost is used (64 MiB, 3 passes).
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addIdentity, noPasskeys, onboard, reopen, walkSetup, toList, closeSettings, switchIdentity as pickIdentity, openSettings, qrInviteLink } from "./helpers.ts";

const CORE = "http://localhost:4176";
test.use({ baseURL: CORE });
test.setTimeout(300_000);
const SLOW = { timeout: 120_000 };
const PASSWORD = "correct horse battery staple";

async function switchIdentity(page: Page): Promise<void> {
  await toList(page);
  await pickIdentity(page);
}

/** Alice and Bob in one browser, with a short conversation in both directions. Leaves Alice as the current identity. */
async function talk(page: Page): Promise<void> {
  await noPasskeys(page);
  await onboard(page, { stopAt: "invite", name: "Alice" });
  await page.getByRole("switch", { name: "Add them without asking" }).uncheck(); // this test accepts by hand (ADR-0361)
  const link = await qrInviteLink(page);
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();
  await addIdentity(page);
  await walkSetup(page, { stopAt: "invite", name: "Bob" });
  await page.getByText("Have an invite?").click();
  await page.getByLabel("Invitation link").fill(link);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();

  await switchIdentity(page); // Alice: setup ends in Bob's own Chats, and the request is waiting for her
  await page.getByRole("region", { name: "Message request" }).getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(1, { timeout: 30_000 });
  await page.getByRole("option").click();
  await page.getByRole("textbox", { name: /message/i }).fill("hello from alice");
  await page.getByRole("button", { name: /send/i }).click();
  await expect(page.getByRole("log").getByText("hello from alice")).toBeVisible();

  await switchIdentity(page); // Bob
  await expect(page.getByRole("option")).toHaveCount(1, { timeout: 30_000 });
  await page.getByRole("option").click();
  await expect(page.getByRole("log").getByText("hello from alice")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("textbox", { name: /message/i }).fill("hi alice, this is bob");
  await page.getByRole("button", { name: /send/i }).click();
  await switchIdentity(page); // Alice
  await page.getByRole("option").click();
  await expect(page.getByRole("log").getByText("hi alice, this is bob")).toBeVisible({ timeout: 30_000 });
}

async function openBackupPage(page: Page): Promise<void> {
  await toList(page);
  await openSettings(page);
  await page.getByRole("button", { name: /^Chats and storage/ }).click();
  await expect(page.getByRole("heading", { name: "Backup file", exact: true })).toBeVisible();
}

/** A phone opens a chat a moment after it is accepted: step back until the list shows this many chats. */
async function listShows(page: Page, chats: number): Promise<void> {
  await expect(async () => {
    await toList(page);
    await expect(page.getByRole("option")).toHaveCount(chats, { timeout: 2_000 });
  }).toPass({ timeout: 90_000 });
}

async function restoreWith(page: Page, file: string, password: string): Promise<void> {
  await page.getByLabel("Choose the backup file").setInputFiles(file);
  await page.getByLabel("Password for this file").fill(password);
  await page.getByRole("button", { name: "Restore chats" }).click();
}

test("save a backup file, restore it on a fresh install, read the history, cannot reply; refusals import nothing", async ({ page, browser }) => {
  await talk(page);

  // The page says what a backup holds before it asks for anything.
  await openBackupPage(page);
  await expect(page.getByText(/Not your account, keys or safety code/)).toBeVisible();

  // Too short, then a mismatch: nothing is made. Then a good password gives exactly one file.
  await page.getByLabel("Choose a password").fill("short");
  await page.getByLabel("Type it again").fill("short");
  await page.getByRole("button", { name: "Save backup file" }).click();
  await expect(page.getByRole("alert")).toContainText("At least 12 characters");
  await page.getByLabel("Choose a password").fill(PASSWORD);
  await page.getByLabel("Type it again").fill(PASSWORD + "!");
  await page.getByRole("button", { name: "Save backup file" }).click();
  await expect(page.getByRole("alert")).toContainText(/passwords don.t match/);
  await page.getByLabel("Type it again").fill(PASSWORD);
  const [download] = await Promise.all([page.waitForEvent("download", SLOW), page.getByRole("button", { name: "Save backup file" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^om-backup-\d{4}-\d{2}-\d{2}\.ombackup$/);
  await expect(page.getByText(/^Saved om-backup-/)).toBeVisible();
  const dir = mkdtempSync(join(tmpdir(), "om-backup-e2e-"));
  const file = join(dir, "chats.ombackup");
  await download.saveAs(file);
  const bytes = readFileSync(file);
  expect(bytes.subarray(0, 8).toString("latin1")).toBe("OMBACKUP");
  expect(bytes.toString("latin1")).not.toContain("hello from alice"); // nothing readable in the file

  // A brand-new browser: no data, its own identity.
  const fresh = await browser.newContext({ baseURL: CORE });
  const page2 = await fresh.newPage();
  await noPasskeys(page2);
  await onboard(page2, { name: "Alice again" });
  await expect(page2.getByRole("option")).toHaveCount(0);
  await openBackupPage(page2);

  // A file that is not a backup is said so at once; a wrong password, a changed file and a cut-short file are each named.
  const junk = join(dir, "photo.ombackup");
  writeFileSync(junk, "just some text, not a backup");
  await page2.getByLabel("Choose the backup file").setInputFiles(junk);
  await expect(page2.getByRole("alert")).toContainText("isn't an OM backup file");
  await restoreWith(page2, file, "not the right password!");
  await expect(page2.getByRole("alert")).toContainText("Wrong password", SLOW);
  const changed = Buffer.from(bytes);
  changed[changed.length - 1] = (changed[changed.length - 1] ?? 0) ^ 1;
  const changedFile = join(dir, "changed.ombackup");
  writeFileSync(changedFile, changed);
  await restoreWith(page2, changedFile, PASSWORD);
  await expect(page2.getByRole("alert")).toContainText("changed after saving", SLOW);
  const cutFile = join(dir, "cut.ombackup");
  writeFileSync(cutFile, bytes.subarray(0, bytes.length - 10));
  await restoreWith(page2, cutFile, PASSWORD);
  await expect(page2.getByRole("alert")).toContainText("incomplete");
  await closeSettings(page2); // back to Chats: nothing was imported by any of the above
  await expect(page2.getByRole("option")).toHaveCount(0);

  // The right file and password: the chat appears as a saved copy.
  await openBackupPage(page2);
  await restoreWith(page2, file, PASSWORD);
  await expect(page2.getByText("Restored 1 chat with 2 messages.")).toBeVisible(SLOW);
  await closeSettings(page2);
  await expect(page2.getByRole("option")).toHaveCount(1);
  await page2.getByRole("option").click();
  await expect(page2.getByRole("log").getByText("hello from alice")).toBeVisible();
  await expect(page2.getByRole("log").getByText("hi alice, this is bob")).toBeVisible();
  await expect(page2.getByText(/Restored copy/).first()).toBeVisible();
  await expect(page2.getByRole("textbox", { name: /message/i })).toHaveCount(0); // history only: nothing to reply with

  // Restoring the same file again adds nothing; the history is still there after a reload.
  await openBackupPage(page2);
  await restoreWith(page2, file, PASSWORD);
  await expect(page2.getByText(/Nothing new in that backup/)).toBeVisible(SLOW);
  await closeSettings(page2); // back to Chats, so the reload opens the list
  await page2.reload();
  await reopen(page2, 30_000);
  await toList(page2);
  await expect(page2.getByRole("option")).toHaveCount(1);
  await page2.getByRole("option").click();
  await expect(page2.getByRole("log").getByText("hello from alice")).toBeVisible();
  await fresh.close();
});

test("a nickname is set from the contact sheet, shows in the list, survives a reload and a backup restore, and the original name stays reachable", async ({ page, browser }) => {
  await talk(page);
  await toList(page);
  await page.getByRole("option").click();
  await page.getByRole("button", { name: /^About / }).click();
  const sheet = page.getByRole("dialog", { name: /^About / });
  await expect(sheet.getByText(/Their name:/)).toBeVisible();
  await expect(sheet.getByText("Only you see this")).toBeVisible();
  await sheet.getByRole("textbox", { name: "Your name for them" }).fill("Bobby from work");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByText("All saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Bobby from work", level: 2 })).toBeVisible();
  await toList(page);
  await expect(page.getByRole("option", { name: /Bobby from work/ })).toBeVisible();

  // It survives a reload (Core's stored contact record).
  await page.reload();
  await reopen(page, 30_000);
  await toList(page);
  await expect(page.getByRole("option", { name: /Bobby from work/ })).toBeVisible();

  // And it travels in the backup file to a fresh install, where the original name is still reachable.
  await openBackupPage(page);
  await page.getByLabel("Choose a password").fill(PASSWORD);
  await page.getByLabel("Type it again").fill(PASSWORD);
  const [download] = await Promise.all([page.waitForEvent("download", SLOW), page.getByRole("button", { name: "Save backup file" }).click()]);
  const dir = mkdtempSync(join(tmpdir(), "om-backup-nick-e2e-"));
  const file = join(dir, "chats.ombackup");
  await download.saveAs(file);
  expect(readFileSync(file).toString("latin1")).not.toContain("Bobby from work"); // sealed: not readable in the file

  const fresh = await browser.newContext({ baseURL: CORE });
  const page2 = await fresh.newPage();
  await noPasskeys(page2);
  await onboard(page2, { name: "Alice again" });
  await openBackupPage(page2);
  await restoreWith(page2, file, PASSWORD);
  await expect(page2.getByText("Restored 1 chat with 2 messages.")).toBeVisible(SLOW);
  await closeSettings(page2);
  await expect(page2.getByRole("option", { name: /Bobby from work/ })).toBeVisible();
  await page2.getByRole("option").click();
  await page2.getByRole("button", { name: /^About / }).click();
  const sheet2 = page2.getByRole("dialog", { name: /^About / });
  await expect(sheet2.getByRole("textbox", { name: "Your name for them" })).toHaveValue("Bobby from work");
  await expect(sheet2.getByText(/Their name: Bob/)).toBeVisible();
  // Clearing brings the name they chose back.
  await sheet2.getByRole("button", { name: "Remove nickname" }).click();
  await expect(sheet2.getByText("Removed.")).toBeVisible();
  await page2.keyboard.press("Escape");
  await expect(page2.getByRole("heading", { name: "Bob", level: 2 })).toBeVisible();
  await fresh.close();
});

test("after a new invitation, the restored history shows above the new chat with the same person, read only and never sent", async ({ page }) => {
  await talk(page);
  await openBackupPage(page);
  await page.getByLabel("Choose a password").fill(PASSWORD);
  await page.getByLabel("Type it again").fill(PASSWORD);
  const [download] = await Promise.all([page.waitForEvent("download", SLOW), page.getByRole("button", { name: "Save backup file" }).click()]);
  const file = join(mkdtempSync(join(tmpdir(), "om-backup-again-e2e-")), "chats.ombackup");
  await download.saveAs(file);
  await closeSettings(page);

  // Alice starts over with a new identity, restores the file, and sends Bob a new invitation.
  await addIdentity(page);
  await walkSetup(page, { stopAt: "invite", name: "Carol" });
  await page.getByRole("switch", { name: "Add them without asking" }).uncheck(); // accepted by hand below (ADR-0361)
  const link = await qrInviteLink(page);
  await openBackupPage(page);
  await restoreWith(page, file, PASSWORD);
  await expect(page.getByText("Restored 1 chat with 2 messages.")).toBeVisible(SLOW);
  await closeSettings(page);
  await expect(page.getByRole("option")).toHaveCount(1); // the saved copy of the chat with Bob

  // Bob opens the new invitation in his own app.
  await toList(page);
  await pickIdentity(page, "Bob");
  await expect(page.getByRole("option")).toHaveCount(1, { timeout: 30_000 });
  await page.evaluate((hash) => { location.hash = hash; }, new URL(link).hash);
  await page.getByRole("button", { name: /^Accept invit/ }).click();
  await listShows(page, 2);

  // Still one chat with Bob for the new identity: the new one, with the saved history above it.
  await toList(page);
  await pickIdentity(page, "Carol");
  const request = page.getByRole("region", { name: "Message request" });
  await request.getByRole("button", { name: "Accept", exact: true }).click({ timeout: 60_000 });
  await expect(request).toHaveCount(0);
  await listShows(page, 1);
  await page.getByRole("option").click();
  await expect(page.getByRole("textbox", { name: /message/i })).toBeVisible({ timeout: 60_000 });
  const log = page.getByRole("log");
  await expect(log.getByText("From your backup file. Not verified")).toBeVisible();
  await expect(log.getByText("hello from alice")).toBeVisible();
  await expect(log.getByText("hi alice, this is bob")).toBeVisible();
  await expect(log.getByText("End of backup")).toBeVisible();
  await page.getByRole("textbox", { name: /message/i }).fill("hello again bob");
  await page.getByRole("button", { name: /send/i }).click();
  await expect(log.getByText("hello again bob")).toBeVisible();

  // Bob gets the new message and nothing from the file.
  await toList(page);
  await pickIdentity(page, "Bob");
  await page.getByRole("option", { name: /Carol/ }).click();
  await expect(page.getByRole("log").getByText("hello again bob")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("log").getByText("hello from alice")).toHaveCount(0);
});
