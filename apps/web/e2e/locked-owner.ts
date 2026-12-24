// The owner of the locked local Home (8789): first run with the setup value that Home was started with, and an invite. Used by the guest and shared-Beacon specs.
import { expect, type Page } from "@playwright/test";
import { E2E_ADMISSION_SECRET, LOCKED_RELAY } from "./admission-fixture.ts";
import { chooseOwnRelay, noPasskeys, walkSetup } from "./helpers.ts";

async function seedPending(page: Page): Promise<void> {
  await page.evaluate((hex) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("om-provider-secrets", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("secrets"); };
    open.onerror = () => { reject(new Error("seed failed")); };
    open.onsuccess = () => {
      const tx = open.result.transaction("secrets", "readwrite");
      tx.objectStore("secrets").put(Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16)), "admission-pending-v1");
      tx.oncomplete = () => { open.result.close(); resolve(); };
    };
  }), E2E_ADMISSION_SECRET.toString("hex"));
}

/** The owner: first run on their own locked Home, name "Lena". */
export async function lockedOwner(page: Page): Promise<void> {
  await noPasskeys(page);
  await page.goto("/");
  await seedPending(page);
  await page.getByRole("button", { name: "Say hi" }).click();
  await chooseOwnRelay(page);
  await page.getByLabel("Address of your delivery service").fill(LOCKED_RELAY);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(page.getByRole("button", { name: "Start new" })).toBeVisible({ timeout: 30_000 });
  await walkSetup(page, { name: "Lena" });
}

/** The owner, and the invite link their app shows. */
export async function ownerWithInvite(page: Page): Promise<string> {
  await lockedOwner(page);
  await page.getByRole("switch", { name: "Add them automatically" }).uncheck(); // this test accepts by hand (ADR-0361)
  await page.getByRole("button", { name: "Show my QR" }).click();
  const link = ((await page.locator("code[translate=no]").first().textContent()) ?? "").trim();
  expect(link).toMatch(/^https?:\/\/[^/]+\/#invite\/[A-Za-z0-9_-]+~[A-Za-z0-9_-]{32}/); // a guest pass rides in the link
  return link;
}
