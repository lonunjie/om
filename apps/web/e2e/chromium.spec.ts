// Chromium only: CDP virtual authenticators (PRF passkeys) and a fake camera that plays a QR clip.
import { expect, test, type Page } from "@playwright/test";
import { BUNDLE_URL, noPasskeys, onboard } from "./helpers.ts";

interface AuthOptions { readonly prf: boolean; readonly backupEligible: boolean }

async function virtualAuthenticator(page: Page, o: AuthOptions): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true, hasPrf: o.prf,
      defaultBackupEligibility: o.backupEligible, defaultBackupState: o.backupEligible,
    },
  });
}

test.describe("passkey wrapping", () => {
  test.use({ baseURL: "http://localhost:4176" }); // the real Core: the harness has no Settings > Lock
  // The first-run protection summary has no page of its own any more (2026-12-21); Settings > Lock says the same things in plain words.
  const openLock = async (page: import("@playwright/test").Page): Promise<void> => {
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: /^Lock/ }).click();
    await expect(page.getByRole("heading", { name: "Lock", level: 1 })).toBeVisible();
  };

  test("a device-bound PRF passkey wraps the vault with no reduced-protection notice", async ({ page }) => {
    await virtualAuthenticator(page, { prf: true, backupEligible: false });
    await onboard(page, { stopAt: "invite" });
    await openLock(page);
    await expect(page.getByText("Locked by this device")).toBeVisible();
    await expect(page.getByText(/copies it between your devices/)).toHaveCount(0);
  });

  test("a synced passkey wraps the vault and the reduced at-rest property is stated", async ({ page }) => {
    await virtualAuthenticator(page, { prf: true, backupEligible: true });
    await onboard(page, { stopAt: "invite" });
    await openLock(page);
    await expect(page.getByText("Locked by your passkey")).toBeVisible();
    await expect(page.getByText(/copies it between your devices/)).toBeVisible();
  });

  test("an authenticator without PRF falls back to a browser-held key and says so", async ({ page }) => {
    await virtualAuthenticator(page, { prf: false, backupEligible: false });
    await onboard(page, { stopAt: "invite" });
    await openLock(page);
    await expect(page.getByText("Not locked on this device")).toBeVisible();
    await expect(page.getByText("Anyone who can use this browser can read your chats.")).toBeVisible();
  });

  test("passphrase layered over a PRF passkey completes onboarding", async ({ page }, info) => {
    await virtualAuthenticator(page, { prf: true, backupEligible: false });
    const { lockMs } = await onboard(page, { passphrase: "orbit lantern velvet coast", stopAt: "invite" });
    info.annotations.push({ type: "argon2id-lock-ms", description: `chromium+prf: ${String(lockMs)}` });
  });
});

test("the camera scanner decodes a QR code from a real video stream and accepts the invitation", async ({ page, context }) => {
  await context.grantPermissions(["camera"]);
  await noPasskeys(page);
  await onboard(page, { stopAt: "invite" });
  // The fake camera plays a decodable code at once, so the scanner can open and close again between two of Playwright's polls. Record the dialog's
  // appearance from inside the page (before the tap) instead of sampling for it: the assertion is the same, that the scanner really opened.
  await page.evaluate(() => {
    const w = window as unknown as { __scannerShown: boolean };
    w.__scannerShown = false;
    const look = (): void => { if (document.querySelector('[role="dialog"]') !== null) w.__scannerShown = true; };
    new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true });
  });
  await page.getByRole("button", { name: "Scan QR code" }).click();
  // The dialog closes by itself once a frame decodes; the accepted link finishes setup and opens the app.
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __scannerShown: boolean }).__scannerShown)).toBe(true);
});

test.describe("service worker on the dev-signed production bundle", () => {
  test("installs, controls the page after reload, and serves the shell offline", async ({ page, context }) => {
    await page.goto(BUNDLE_URL + "/");
    await expect(page.getByRole("heading", { name: "Private messages with the people you love." }).first()).toBeVisible();
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.reload();
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Private messages with the people you love." }).first()).toBeVisible();
    await context.setOffline(false);
  });

  test("security headers: strict CSP, Trusted Types, camera, microphone and location allowed for self only (each still needs the person's own permission)", async ({ request }) => {
    const res = await request.get(BUNDLE_URL + "/");
    const csp = res.headers()["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("require-trusted-types-for 'script'");
    expect(res.headers()["permissions-policy"]).toContain("camera=(self)");
    expect(res.headers()["permissions-policy"]).toContain("microphone=(self)");
    expect(res.headers()["permissions-policy"]).toContain("geolocation=(self)");
    expect(res.headers()["permissions-policy"]).toContain("payment=()");
  });
});
