// ADR-0474 on the real Core and the loopback Home: the bundled starter pack, a sticker made from a picture, and sharing
// "My stickers" so the other person installs it. The starter pack must need no network beyond the chat itself.
import { expect, test } from "@playwright/test";
import { E2E_ADMISSION_SECRET, LOCKED_RELAY } from "./admission-fixture.ts";
import { addIdentity, chooseOwnRelay, noPasskeys, walkSetup, switchIdentity, qrInviteLink, toList, openSettings, closeSettings } from "./helpers.ts";

const APP = "http://localhost:4179";
test.use({ baseURL: APP });

// A one-pixel GIF stands in for Wikimedia Commons (ADR-0475); every request to it is counted.
const GIF = Buffer.from("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
const FOUND = { query: { pages: [{ index: 1, title: "File:Waving cat.gif", imageinfo: [{
  mime: "image/gif", size: GIF.length, url: "https://upload.wikimedia.org/e2e/cat.gif", thumburl: "https://upload.wikimedia.org/e2e/cat-200.gif",
  descriptionurl: "https://commons.wikimedia.org/wiki/File:Waving_cat.gif",
  extmetadata: { Artist: { value: "Ann" }, LicenseShortName: { value: "CC BY 4.0" } },
}] }] } };

test("Alice adds the starter stickers, makes her own and shares them with Bob", async ({ page, browserName }) => {
  test.setTimeout(150_000);
  const asked: string[] = [];
  const cors = { "access-control-allow-origin": "*" };
  await page.context().route(/^https:\/\/(commons|upload)\.wikimedia\.org\//, async (route) => {
    const url = new URL(route.request().url());
    asked.push(url.hostname);
    await (url.hostname.startsWith("commons") ? route.fulfill({ json: FOUND, headers: cors }) : route.fulfill({ body: GIF, contentType: "image/gif", headers: cors }));
  });
  await noPasskeys(page);
  await page.addInitScript(() => { Object.defineProperty(window, "showOpenFilePicker", { value: undefined, configurable: true }); });
  await page.goto("/");
  await page.evaluate((hex) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("om-provider-secrets", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("secrets"); };
    open.onerror = () => { reject(new Error("seed failed")); };
    open.onsuccess = () => {
      const tx = open.result.transaction("secrets", "readwrite");
      tx.objectStore("secrets").put(Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16)), "admission-pending-v1");
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onerror = () => { open.result.close(); reject(new Error("seed failed")); };
    };
  }), E2E_ADMISSION_SECRET.toString("hex"));

  await page.getByRole("button", { name: "Say hi" }).click();
  await chooseOwnRelay(page);
  await page.getByLabel("Address of your Beacon").fill(LOCKED_RELAY);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(page.getByRole("button", { name: "Start new" })).toBeVisible();
  await walkSetup(page, { stopAt: "invite", name: "Alice" });
  const link = await qrInviteLink(page);
  await addIdentity(page);
  await walkSetup(page, { stopAt: "invite", name: "Bob" });
  await page.getByText("Have an invite?").click();
  await page.getByLabel("Invitation link").fill(link);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  // The invite adds Bob without asking (ADR-0361).
  await expect(page.getByRole("listbox", { name: "Conversations" }).getByRole("option")).toBeVisible();
  await toList(page);
  await switchIdentity(page, "Alice", true);
  await page.getByRole("listbox", { name: "Conversations" }).getByRole("option").click();

  const picker = page.getByRole("dialog", { name: "Stickers" });
  const openStickers = async (): Promise<void> => {
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Stickers", exact: true }).click();
  };
  const close = () => picker.getByRole("button", { name: "Close", exact: true }).click();

  await openStickers();
  await picker.getByRole("button", { name: "GIFs", exact: true }).click();
  await expect(picker.getByRole("button", { name: "Turn on Wikimedia Commons" })).toBeVisible();
  expect(asked).toEqual([]);
  await picker.getByRole("button", { name: "Turn on Wikimedia Commons" }).click();
  await picker.getByRole("searchbox", { name: "Search GIFs" }).fill("cat");
  expect(asked).toEqual([]); // nothing while typing
  await picker.getByRole("button", { name: "Search", exact: true }).click();
  const gif = picker.getByRole("button", { name: "Send Waving cat, by Ann, CC BY 4.0" });
  await expect(gif.locator("canvas")).toBeVisible();
  // Kept on this device, then sent from there with no request (ADR-0478).
  await picker.getByRole("button", { name: "Save Waving cat" }).click();
  await expect(picker.getByText("GIF saved on this device.")).toBeVisible();
  await gif.click();
  await expect(picker.getByText("GIF sent.")).toBeVisible();
  await picker.getByRole("button", { name: "Back" }).click();
  await picker.getByRole("button", { name: "GIFs", exact: true }).click();
  const kept = picker.getByRole("button", { name: "Send Waving cat", exact: true });
  await expect(kept.locator("canvas")).toBeVisible();
  const before = asked.length;
  await kept.click();
  await expect(picker.getByText("GIF sent.")).toBeVisible();
  expect(asked).toHaveLength(before);
  await picker.getByRole("button", { name: "Turn off Wikimedia Commons" }).click();
  await picker.getByRole("button", { name: "Back" }).click();
  await picker.getByRole("button", { name: "Add OM’s starter stickers" }).click();
  await picker.getByRole("button", { name: "Install OM starter stickers" }).click();
  await picker.getByRole("button", { name: "OM starter stickers" }).click();
  const hello = picker.getByRole("button", { name: "Send Hello", exact: true });
  await expect(hello.locator("canvas")).toBeVisible();
  await expect(picker.getByRole("button", { name: /^Send / })).toHaveCount(21); // 20 stickers and "Send this pack…"
  await hello.click();
  await expect(picker.getByText("Sticker sent.")).toBeVisible();
  await picker.getByRole("button", { name: "Back" }).click();

  // A red disc on white: the plain background can be removed.
  const png = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 300, height: 200 });
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("no canvas");
    context.fillStyle = "#fff"; context.fillRect(0, 0, 300, 200);
    context.fillStyle = "#c00"; context.beginPath(); context.arc(150, 100, 70, 0, 7); context.fill();
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  });
  await picker.getByRole("button", { name: "Make a sticker" }).click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), picker.getByRole("button", { name: "Choose a picture" }).click()]);
  await chooser.setFiles({ name: "disc.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await picker.getByLabel("Remove a plain background").check();
  await picker.getByLabel(/^Name/).fill("Red disc");
  await picker.getByRole("button", { name: "Save to my stickers" }).click();
  // Safari on Apple devices cannot write WebP and says so; the WebKit build used in tests may well be able to.
  const mine = picker.getByRole("button", { name: "Send Red disc" });
  const unsupported = picker.getByText(/can’t make stickers yet/);
  await expect(mine.or(unsupported).first()).toBeVisible();
  if (await unsupported.isVisible()) {
    expect(browserName).toBe("webkit");
    return;
  }
  await expect(mine.locator("canvas")).toBeVisible();
  await mine.click();
  await expect(picker.getByText("Sticker sent.")).toBeVisible();
  await picker.getByRole("button", { name: "Send this pack in the chat" }).click();
  await expect(picker.getByText("Pack sent.")).toBeVisible();
  await picker.getByRole("button", { name: "Edit" }).click();
  await picker.getByRole("button", { name: "Delete Red disc" }).first().click(); // also listed under Recent
  await expect(picker.getByRole("button", { name: "OM starter stickers" })).toBeVisible();
  await expect(picker.getByRole("button", { name: "My stickers" })).toHaveCount(0);
  await close();

  await toList(page);
  await switchIdentity(page, "Bob", true);
  await page.getByRole("listbox", { name: "Conversations" }).getByRole("option").click();
  await page.getByRole("log", { name: "Messages" }).getByRole("button", { name: "Review pack" }).click();
  const review = page.getByRole("dialog", { name: "Review pack" });
  await review.getByRole("button", { name: "Install My stickers" }).click();
  await expect(review.getByText("Pack saved on this device.")).toBeVisible();
  // Bob got the GIF from Alice, with its credit, and this page asked Wikimedia only for what Alice did.
  await review.getByRole("button", { name: "Close", exact: true }).click();
  const log = page.getByRole("log", { name: "Messages" });
  await expect(log.getByText(/Waving cat.*Ann.*CC BY 4\.0/).first()).toBeVisible();
  await log.getByRole("button", { name: "Save GIF" }).first().click();
  await expect(log.getByText("GIF saved on this device.")).toBeVisible();
  await log.getByRole("button", { name: "Save to my stickers" }).first().click();
  await expect(log.getByText("Saved to my stickers.")).toBeVisible();
  // The same service is offered with its notice first; nothing is asked of it.
  await log.getByRole("button", { name: "GIFs from Wikimedia Commons" }).first().click();
  await expect(picker.getByRole("button", { name: "Turn on Wikimedia Commons" })).toBeVisible();
  await expect(picker.getByRole("button", { name: "Send Waving cat", exact: true })).toBeVisible();
  expect(asked).toEqual(["commons.wikimedia.org", "upload.wikimedia.org", "upload.wikimedia.org", "upload.wikimedia.org"]);
  // At Maximum privacy no outside service can be turned on or contacted; one's own saved GIFs still work (ADR-0475).
  await picker.getByRole("button", { name: "Turn on Wikimedia Commons" }).click();
  await close();
  await toList(page);
  await openSettings(page);
  await page.getByRole("button", { name: /^Privacy and safety/ }).click();
  await page.getByRole("button", { name: "Use Maximum Privacy" }).click();
  await expect(page.getByRole("button", { name: "Use Maximum Privacy" })).toHaveCount(0);
  await closeSettings(page);
  await page.getByRole("listbox", { name: "Conversations" }).getByRole("option").click();
  await expect(log.getByRole("button", { name: "GIFs from Wikimedia Commons" })).toHaveCount(0);
  await openStickers();
  await picker.getByRole("button", { name: "GIFs", exact: true }).click();
  await expect(picker.getByText(/Blocked because you’re on Maximum privacy/)).toBeVisible();
  await expect(picker.getByRole("button", { name: /Wikimedia/ })).toHaveCount(0);
  await expect(picker.getByRole("searchbox")).toHaveCount(0);
  await expect(picker.getByRole("button", { name: "Send Waving cat", exact: true })).toBeVisible();
  expect(asked).toHaveLength(4);
});
