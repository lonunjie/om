// Steps shared by the real-Core "I lost my devices" specs (lost-devices-full, peer-recovery-live): a device that knows the locked Home, the safety-code
// sheet, and the Recovery screen. Each does only what a person can do on screen.
import { expect, type Page } from "@playwright/test";
import { E2E_ADMISSION_SECRET } from "./admission-fixture.ts";
import { chooseOwnRelay, toList } from "./helpers.ts";

// A name with a dot: a key sheet cannot name a bare address, and `*.localhost` is this machine (RFC 6761).
export const HOME = "http://home.localhost:8789";
const hex = (b: Buffer): string => b.toString("hex");

async function seedPending(page: Page, secretHex: string): Promise<void> {
  await page.evaluate((h) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("om-provider-secrets", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("secrets"); };
    open.onerror = () => { reject(new Error("seed failed")); };
    open.onsuccess = () => {
      const tx = open.result.transaction("secrets", "readwrite");
      tx.objectStore("secrets").put(Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16)), "admission-pending-v1");
      tx.oncomplete = () => { open.result.close(); resolve(); };
    };
  }), secretHex);
}

/** A device that knows the locked Home (the same owner secret, as a person's other device would hold). */
export async function connectToHome(page: Page): Promise<void> {
  await page.goto("/");
  await seedPending(page, hex(E2E_ADMISSION_SECRET));
  await page.getByRole("button", { name: "Say hi" }).click();
  await chooseOwnRelay(page);
  await page.getByLabel("Address of your Beacon").fill(HOME);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(page.getByRole("button", { name: "Start new" })).toBeVisible({ timeout: 30_000 });
}

/** Settings > Save my safety code: the groups, written back in as the check asks. */
export async function saveSafetyCode(page: Page): Promise<string[]> {
  await toList(page); // a phone may be showing a chat, without the Settings button
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Save my safety code" }).click();
  return writeDown(page);
}

/** One written code on screen: read the groups, write them back as the check asks, confirm. */
async function typeBack(page: Page, list: string): Promise<string[]> {
  const items = page.getByRole("list", { name: list }).getByRole("listitem");
  await expect(items.first()).toBeVisible();
  const groups = (await items.allTextContents()).map((t) => t.replace(/^Group \d+ of \d+:?\s*/, "").trim());
  await page.getByRole("button", { name: "I wrote it down" }).click();
  const boxes = page.getByRole("textbox");
  for (let i = 0; i < (await boxes.count()); i++) {
    const box = boxes.nth(i);
    const label = await box.evaluate((el) => el.closest("label")?.textContent ?? "");
    const n = Number(/(\d+)/.exec(label)?.[1]);
    await box.fill(groups[n - 1] ?? "");
  }
  await page.getByRole("button", { name: "Confirm" }).click();
  return groups;
}

/** Back in the app: a wide screen shows the Settings button, a phone stays on the Settings screen. */
async function backInApp(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: "Settings" }).or(page.getByRole("heading", { name: "Settings", exact: true })).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
}

/** The safety-code step itself: read the groups, write them back as the check asks, confirm. */
export async function writeDown(page: Page): Promise<string[]> {
  const groups = await typeBack(page, "Safety code");
  await backInApp(page);
  return groups;
}

/** Under Maximum Privacy the step has two codes: the safety code, then the Relationship code. */
export async function writeDownBoth(page: Page): Promise<{ safety: string[]; relationship: string[] }> {
  await expect(page.getByText("Code 1 of 2")).toBeVisible();
  const safety = await typeBack(page, "Safety code");
  await expect(page.getByText("Code 2 of 2")).toBeVisible({ timeout: 30_000 });
  const relationship = await typeBack(page, "Relationship code (contacts only)");
  await backInApp(page);
  return { safety, relationship };
}

/** Settings > Privacy and safety, where Recovery is (ADR-UIUX-0019), whichever of the two screens the person is on. */
export async function openRecovery(page: Page): Promise<void> {
  const recovery = page.getByRole("button", { name: /Privacy and safety/ }).first();
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    if (await recovery.isVisible()) { await recovery.click(); return; }
    await page.waitForTimeout(1_500); // the menu may still be opening; only then press Settings
    if (!(await recovery.isVisible())) await page.getByRole("button", { name: "Settings" }).click({ timeout: 2_000 }).catch(() => undefined);
  }
  await recovery.click({ timeout: 1_000 });
}
