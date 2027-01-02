// Regenerates the PNG icons from the official OM mark (docs/ux-design/assets/identity/om-mark-v1).
// Needs Chromium through Playwright (already installed for the e2e tests); the SVG sources are path-only, so the output is stable.
// The social preview (public/og-image.png) is artwork of its own and is not generated here.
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
// "any" icons: the mark alone on a transparent background (the platform owns the container), cropped to nearly the canvas so it is
// as large as other apps' icons in a tab strip or an app list. Only the maskable icons keep the wide safe zone.
const full = mark("om-mark-color-light.svg").replace('viewBox="0 0 1200 1200"', 'viewBox="88 88 1024 1024"');
await render(sized(full, 192), 192, 192, "icons/icon-192.png", true);
await render(sized(full, 512), 512, 512, "icons/icon-512.png", true);
// iOS puts its own rounded corners on an opaque square: white behind, the mark at 87% of the width.
const apple = maskable.replace("translate(168 168) scale(0.72)", "translate(-24 -24) scale(1.04)");
await render(sized(maskable, 512), 512, 512, "icons/icon-maskable-512.png", false);
await render(sized(apple, 180), 180, 180, "icons/apple-touch-icon.png", false);
await render(sized(maskable, 192), 192, 192, "icons/icon-maskable-192.png", false);
// Themed icons use the shape only, on transparent.
await render(sized(readFileSync(join(pub, "icons/icon-monochrome.svg"), "utf8"), 512), 512, 512, "icons/icon-monochrome-512.png", true);
await browser.close();
