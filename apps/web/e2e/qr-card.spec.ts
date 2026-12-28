// The invite QR card as a person sends it (ADR-UIUX-0024): the saved picture still decodes to the invite link, and saving
// it makes the first scan ask again instead of adding by itself.
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { decodeQrFrame } from "../../../packages/om-web-platform/src/qr/qr.ts";
import { noPasskeys, onboard } from "./helpers.ts";

test("the saved QR card decodes to the invite link and switches automatic adding off", async ({ page }) => {
  test.setTimeout(120_000);
  await noPasskeys(page);
  await onboard(page, { stopAt: "invite" });
  await page.getByRole("button", { name: "Show my QR" }).click();
  const figure = page.getByRole("figure", { name: "QR code for your invite" });
  await expect(figure.locator("svg")).toBeVisible({ timeout: 60_000 });
  const link = (await figure.getAttribute("data-invite-link")) ?? "";
  expect(link).toContain("invite/"); // the dev harness gives the `om:` form; the app gives the web link
  const autoAdd = page.getByRole("switch", { name: "Add them without asking" });
  await expect(autoAdd).toBeChecked();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save image" }).click();
  const file = await (await download).path();
  await expect(autoAdd).not.toBeChecked();
  await expect(page.getByText(/OM will ask you before adding/)).toBeVisible();

  // Read the picture back the way a phone camera would see it.
  const png = `data:image/png;base64,${(await readFile(file)).toString("base64")}`;
  const frame = await page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return null;
    ctx.drawImage(img, 0, 0);
    return { width: img.width, height: img.height, data: Array.from(ctx.getImageData(0, 0, img.width, img.height).data) };
  }, png);
  if (frame === null) throw new Error("no canvas");
  expect(decodeQrFrame({ width: frame.width, height: frame.height, data: Uint8Array.from(frame.data) })).toBe(link);
});
