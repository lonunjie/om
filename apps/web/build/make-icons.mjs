// Regenerates the PNG icons and the social preview image from the official OM mark (docs/ux-design/assets/identity/om-mark-v1).
// Needs Chromium through Playwright (already installed for the e2e tests); the SVG sources are path-only, so the output is stable.
// Run: node apps/web/build/make-icons.mjs   (output is committed; the build never runs this)
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const mark = (name) => readFileSync(join(pub, "..", "..", "..", "docs/ux-design/assets/identity/om-mark-v1", name), "utf8");

const browser = await chromium.launch();
async function render(html, w, h, out, transparent) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await page.setContent(`<style>html,body{margin:0;background:${transparent ? "transparent" : "#fff"}}svg{display:block}</style>${html}`);
  await page.screenshot({ path: join(pub, out), omitBackground: transparent });
  await page.close();
}
const sized = (svg, n) => svg.replace("<svg ", `<svg width="${n}" height="${n}" `);
const maskable = readFileSync(join(pub, "icons/icon-maskable.svg"), "utf8");
// "any" icons: the mark alone on a transparent background (the platform owns the container); the maskable and Apple icons are full-bleed.
await render(sized(mark("om-mark-color-light.svg"), 192), 192, 192, "icons/icon-192.png", true);
await render(sized(mark("om-mark-color-light.svg"), 512), 512, 512, "icons/icon-512.png", true);
await render(sized(maskable, 512), 512, 512, "icons/icon-maskable-512.png", false);
await render(sized(maskable, 180), 180, 180, "icons/apple-touch-icon.png", false);
await render(sized(maskable, 192), 192, 192, "icons/icon-maskable-192.png", false);
// Themed icons use the shape only, on transparent.
await render(sized(readFileSync(join(pub, "icons/icon-monochrome.svg"), "utf8"), 512), 512, 512, "icons/icon-monochrome-512.png", true);
await render(`<div style="width:1200px;height:630px;background:#0F1217;display:flex;align-items:center;padding-left:140px;box-sizing:border-box">${sized(mark("om-mark-color-dark.svg"), 280)}</div>`, 1200, 630, "og-image.png", false);
await browser.close();
