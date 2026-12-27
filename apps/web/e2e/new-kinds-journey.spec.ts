// Two people, two browsers, one locked local reference Home (which is what offers the blob spool): the newer message kinds sent while
// the other person is away, then read back across reloads. Alice's view-once photo, GIF, video message and words wait for Bob; the
// view-once photo opens once and stays opened after a reload, and words written while the writer is offline still arrive.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_ADMISSION_SECRET, LOCKED_RELAY } from "./admission-fixture.ts";
import { newDevice } from "./invite-flow.ts";
import { chooseOwnRelay, reopen, walkSetup } from "./helpers.ts";

const BASE = "http://localhost:4179";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpe8wAAAABJRU5ErkJggg==", "base64");
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

async function fresh(browser: Browser): Promise<Page> {
  const page = await newDevice(browser, BASE);
  // The browser's own file dialog cannot be driven; without it OM uses an ordinary file input, which Playwright can.
  await page.addInitScript(() => { Object.defineProperty(window, "showOpenFilePicker", { value: undefined, configurable: true }); });
  await page.context().grantPermissions(["camera", "microphone"]);
  await page.goto("/");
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
  await page.getByRole("button", { name: "Say hi" }).click();
  await chooseOwnRelay(page);
  await page.getByLabel("Address of your delivery service").fill(LOCKED_RELAY);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(page.getByRole("button", { name: "Start new" })).toBeVisible({ timeout: 30_000 });
  return page;
}

async function person(browser: Browser, name: string): Promise<Page> {
  const page = await fresh(browser);
  await walkSetup(page, { stopAt: "invite", name });
  return page;
}

async function connect(alice: Page, bob: Page): Promise<void> {
  await alice.getByRole("switch", { name: "Add whoever opens it first" }).uncheck();
  await alice.getByRole("button", { name: "Show my QR" }).click();
  const link = (await alice.locator("code[translate=no]").first().textContent())?.trim() ?? "";
  await bob.getByText("Have an invite?").click();
  await bob.getByLabel("Invitation link").fill(link);
  await bob.getByRole("button", { name: "Accept invitation" }).click();
  const request = alice.getByRole("region", { name: "Message request" });
  await expect(request).toBeVisible({ timeout: 60_000 });
  await request.getByRole("button", { name: "Accept", exact: true }).click();
  await openChat(alice);
  await openChat(bob);
  await expect(async () => {
    await alice.getByRole("textbox", { name: /message/i }).fill("hello bob");
    await send(alice);
    await expect(alice.getByRole("log").getByText("hello bob")).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await expect(bob.getByRole("log").getByText("hello bob")).toBeVisible({ timeout: 60_000 });
}

async function attach(page: Page, name: string, mimeType: string, buffer: Buffer): Promise<void> {
  await page.getByRole("button", { name: "More", exact: true }).click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Attach a file" }).click()]);
  await chooser.setFiles({ name, mimeType, buffer });
  await expect(page.getByRole("list", { name: "Ready to send" })).toBeVisible();
}

const send = async (page: Page): Promise<void> => { await page.getByRole("button", { name: "Send", exact: true }).click(); };
const openChat = async (page: Page): Promise<void> => {
  await page.getByRole("option").first().click();
  await expect(page.getByRole("textbox", { name: /message/i })).toBeVisible();
};
const reload = async (page: Page): Promise<void> => {
  await page.reload();
  await reopen(page, 60_000);
  const box = page.getByRole("textbox", { name: /message/i });
  if (!(await box.isVisible())) await openChat(page);
};

test("new message kinds wait for someone who is away, and survive reloads", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "needs Chromium's fake camera");
  test.setTimeout(240_000);
  const alice = await person(browser, "Alice");
  const bob = await person(browser, "Bob");
  try {
    await alice.getByRole("switch", { name: "Add whoever opens it first" }).uncheck();
    await alice.getByRole("button", { name: "Show my QR" }).click();
    const link = (await alice.locator("code[translate=no]").first().textContent())?.trim() ?? "";
    await bob.getByText("Have an invite?").click();
    await bob.getByLabel("Invitation link").fill(link);
    await bob.getByRole("button", { name: "Accept invitation" }).click();
    const request = alice.getByRole("region", { name: "Message request" });
    await expect(request).toBeVisible({ timeout: 60_000 });
    await request.getByRole("button", { name: "Accept", exact: true }).click();
    await openChat(alice);
    await openChat(bob);
    const aliceLog = alice.getByRole("log");
    const bobLog = bob.getByRole("log");
    const box = alice.getByRole("textbox", { name: /message/i });
    await expect(async () => {
      await box.fill("hello bob");
      await send(alice);
      await expect(aliceLog.getByText("hello bob")).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await expect(bobLog.getByText("hello bob")).toBeVisible({ timeout: 60_000 });

    // Bob is away.
    await bob.context().setOffline(true);
    await attach(alice, "once.png", "image/png", PNG);
    await alice.getByRole("checkbox", { name: "View once" }).or(alice.getByRole("switch", { name: "View once" })).check();
    await send(alice);
    await expect(aliceLog.getByText("View once photo")).toBeVisible({ timeout: 30_000 });
    await attach(alice, "wave.gif", "image/gif", GIF);
    await send(alice);
    await expect(aliceLog.getByText("wave.gif", { exact: true })).toBeVisible({ timeout: 30_000 });
    await alice.getByRole("button", { name: "More", exact: true }).click();
    await alice.getByRole("button", { name: "Record a video message" }).click();
    await alice.waitForTimeout(2000);
    await alice.getByRole("button", { name: "Stop recording" }).click();
    await expect(alice.getByRole("list", { name: "Ready to send" })).toBeVisible({ timeout: 30_000 });
    await send(alice);
    await expect(aliceLog.getByText("Video message")).toBeVisible({ timeout: 30_000 });
    await box.fill("see you soon");
    await send(alice);
    await expect(aliceLog.getByText("see you soon")).toBeVisible();

    // Alice's own view of it has nothing to open, and it is all there after a reload.
    await reload(alice);
    await expect(aliceLog.getByText("View once photo")).toBeVisible({ timeout: 30_000 });
    await expect(aliceLog.getByRole("button", { name: "Open once" })).toHaveCount(0);
    await expect(aliceLog.getByText("Video message")).toBeVisible();

    // Bob comes back.
    await bob.context().setOffline(false);
    await expect(bobLog.getByText("see you soon")).toBeVisible({ timeout: 90_000 });
    await expect(bobLog.getByRole("button", { name: "Open once" })).toBeVisible();
    await reload(bob);
    await expect(bobLog.getByText("see you soon")).toBeVisible({ timeout: 30_000 });
    await bobLog.getByRole("button", { name: "Play wave.gif" }).click();
    await expect(bobLog.getByRole("img", { name: "wave.gif" })).toBeVisible({ timeout: 30_000 });
    await bobLog.getByRole("button", { name: "Play video message" }).click();
    await expect(bobLog.locator("video")).toBeVisible({ timeout: 30_000 });
    await bobLog.getByRole("button", { name: "Open once" }).click();
    await expect(bob.getByRole("img", { name: "View once photo" })).toBeVisible({ timeout: 30_000 });
    await bob.keyboard.press("Escape");
    await expect(bobLog.getByText("Opened")).toBeVisible();
    await reload(bob);
    await expect(bobLog.getByText("Opened")).toBeVisible({ timeout: 30_000 });
    await expect(bobLog.getByRole("button", { name: "Open once" })).toHaveCount(0);

    // Words written while the writer is offline still arrive.
    await alice.context().setOffline(true);
    await box.fill("written on a train");
    await send(alice);
    await expect(aliceLog.getByText("written on a train")).toBeVisible({ timeout: 30_000 });
    await alice.context().setOffline(false);
    await expect(bobLog.getByText("written on a train")).toBeVisible({ timeout: 90_000 });
  } finally {
    await Promise.all([alice.context().close(), bob.context().close()]);
  }
});

test("a person's second device gets the history and the new kinds, and what one device opens or writes shows on the other", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "needs Chromium's fake camera");
  test.setTimeout(240_000);
  const alice = await person(browser, "Alice");
  const bob = await person(browser, "Bob");
  const phone = await fresh(browser);
  try {
    await connect(alice, bob);
    const aliceLog = alice.getByRole("log");
    const bobLog = bob.getByRole("log");
    const box = alice.getByRole("textbox", { name: /message/i });
    await attach(alice, "wave.gif", "image/gif", GIF);
    await send(alice);
    await expect(bobLog.getByRole("button", { name: "Play wave.gif" })).toBeVisible({ timeout: 60_000 });

    await bob.goto("/settings/devices");
    await bob.getByRole("button", { name: "Add a device" }).click();
    await bob.getByRole("button", { name: "Show the code and link" }).click();
    await expect(bob.locator("figure[data-kind=device-link]")).toBeVisible({ timeout: 60_000 });
    const link = (await bob.locator("code.om-devices__link").textContent())?.trim() ?? "";
    await phone.getByRole("button", { name: "I already use OM" }).click();
    await phone.getByRole("button", { name: "Next: Secure this device" }).click();
    await phone.getByLabel("Link from your other device").fill(link);
    await phone.getByRole("button", { name: "Continue" }).click();
    await expect(bob.getByText(/is asking to join your account/)).toBeVisible({ timeout: 60_000 });
    await bob.getByRole("button", { name: "The codes match. Link it" }).click();
    await expect(bob.getByText("The new device is linked.").first()).toBeVisible({ timeout: 60_000 });
    await expect(phone.getByRole("option")).toHaveCount(1, { timeout: 90_000 });
    await openChat(phone);
    const phoneLog = phone.getByRole("log");
    await expect(phoneLog.getByText("hello bob")).toBeVisible({ timeout: 60_000 });
    // History carries words only: the file message says so instead of showing as blank.
    await expect(phoneLog.getByText("A photo, file or voice message that is not on this device")).toBeVisible();

    await bob.goto("/");
    await reopen(bob, 60_000);
    if (!(await bob.getByRole("textbox", { name: /message/i }).isVisible())) await openChat(bob);

    await expect(async () => {
      await attach(alice, "once.png", "image/png", PNG);
      await alice.getByRole("checkbox", { name: "View once" }).or(alice.getByRole("switch", { name: "View once" })).check();
      await send(alice);
      await expect(aliceLog.getByText("View once photo")).toBeVisible({ timeout: 30_000 });
    }).toPass({ timeout: 60_000 });
    await box.fill("after the link");
    await send(alice);
    await expect(bobLog.getByText("after the link")).toBeVisible({ timeout: 90_000 });
    await expect(phoneLog.getByText("after the link")).toBeVisible({ timeout: 90_000 });
    await expect(phoneLog.getByRole("button", { name: "Open once" })).toBeVisible();

    // Opened on one device is opened on the other.
    await bobLog.getByRole("button", { name: "Open once" }).click();
    await expect(bob.getByRole("img", { name: "View once photo" })).toBeVisible({ timeout: 30_000 });
    await bob.keyboard.press("Escape");
    await expect(phoneLog.getByText("Opened")).toBeVisible({ timeout: 90_000 });
    await expect(phoneLog.getByRole("button", { name: "Open once" })).toHaveCount(0);

    // Words from the new device reach the other person and the first device.
    await phone.getByRole("textbox", { name: /message/i }).fill("from my phone");
    await send(phone);
    await expect(aliceLog.getByText("from my phone")).toBeVisible({ timeout: 90_000 });
    await expect(bobLog.getByText("from my phone")).toBeVisible({ timeout: 90_000 });
  } finally {
    await Promise.all([alice.context().close(), bob.context().close(), phone.context().close()]);
  }
});
