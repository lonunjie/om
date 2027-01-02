// SPDX-License-Identifier: MPL-2.0
// OM's own starter stickers (ADR-0474): "Sprig", a small seed with two leaves. Original art drawn here as SVG, rendered
// to WebP by the browser the tests already use, then written as a pack file by Core. From apps/web:
//   node build/starter-stickers.mjs                 # writes src/assets/om-starter.ompack
//   node build/starter-stickers.mjs --sheet x.png   # also a contact sheet on light and dark, to look at
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(new URL("../package.json", import.meta.url))("@playwright/test");

const INK = "#2b2118";
const line = (w = 7, c = INK) => `fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`;
const path = (d, attrs = line()) => `<path d="${d}" ${attrs}/>`;
const solid = (fill, w = 6) => `fill="${fill}" stroke="${INK}" stroke-width="${w}" stroke-linejoin="round"`;
const dot = (x, y, r = 10) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${INK}"/><circle cx="${x + 3}" cy="${y - 4}" r="${r * 0.32}" fill="#fff"/>`;
const heart = (x, y, s, fill = "#e23b5a", turn = 0) =>
  `<path transform="translate(${x} ${y}) rotate(${turn}) scale(${s})" d="M0 52C-70 8-66-52-28-54C-10-55 0-40 0-30C0-40 10-55 28-54C66-52 70 8 0 52Z" ${solid(fill, 6 / s)}/>`;
const star = (x, y, r, fill = "#ffcc33") => {
  const points = Array.from({ length: 10 }, (_, i) => {
    const a = (Math.PI * i) / 5 - Math.PI / 2, d = i % 2 ? r * 0.45 : r;
    return `${(x + d * Math.cos(a)).toFixed(1)},${(y + d * Math.sin(a)).toFixed(1)}`;
  });
  return `<polygon points="${points.join(" ")}" ${solid(fill, 5)}/>`;
};
const drop = (x, y, s = 1) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0-22C8-8 14 0 14 8a14 14 0 0 1-28 0C-14 0-8-8 0-22Z" ${solid("#54b9f0", 4 / s)}/>`;
const hand = (x, y, turn = 0) => `<ellipse transform="rotate(${turn} ${x} ${y})" cx="${x}" cy="${y}" rx="22" ry="19" ${solid("#f0b563")}/>`;
const thumb = (x, y, flip = false) =>
  `<g transform="translate(${x} ${y}) scale(${flip ? -1 : 1} 1)"><path d="M-22 4v-14q14-6 16-34q16-6 18 10l-3 22h18q14 2 10 16q6 8-2 16q4 10-8 16q0 10-14 10h-16q-14 0-19-8z" ${solid("#f0b563")}/></g>`;
const marks = (d) => path(d, line(12, "#ffffff")) + path(d, line(6, "#3a7bd5"));
const badge = (x, y, fill, d) => `<circle cx="${x}" cy="${y}" r="34" ${solid(fill)}/>${path(d, line(9, "#fff"))}`;
const zed = (x, y, s) => path(`M${x} ${y}h${s}l-${s} ${s}h${s}`, line(7, "#5b6ee1"));

const eyes = {
  open: dot(126, 176) + dot(194, 176),
  happy: path("M110 180q16-22 32 0M178 180q16-22 32 0"),
  closed: path("M110 172q16 18 32 0M178 172q16 18 32 0"),
  wink: dot(126, 176) + path("M178 180q16-22 32 0"),
  wide: [126, 194].map((x) => `<circle cx="${x}" cy="172" r="19" ${solid("#fff", 5)}/>${dot(x, 172, 9)}`).join(""),
  side: dot(134, 170) + dot(202, 170),
  sad: dot(126, 182) + dot(194, 182) + path("M104 160l34-14M216 160l-34-14"),
  angry: dot(126, 180) + dot(194, 180) + path("M104 146l36 18M216 146l-36 18"),
  heart: heart(126, 174, 0.34) + heart(194, 174, 0.34),
};
const mouths = {
  smile: path("M138 212q22 24 44 0"),
  grin: `<path d="M128 204h64q-4 42-32 42t-32-42z" ${solid("#7a2330")}/><path d="M142 236q18-16 36 0q-18 16-36 0z" fill="#f2889a"/>`,
  frown: path("M138 228q22-24 44 0"),
  flat: path("M140 218h40"),
  o: `<ellipse cx="160" cy="220" rx="14" ry="18" ${solid("#7a2330")}/>`,
  wavy: path("M132 220q14-14 28 0t28 0"),
  tongue: path("M136 210q24 26 48 0") + `<path d="M150 224v12a10 10 0 0 0 20 0v-12z" ${solid("#f2889a", 5)}/>`,
};
const blush = [104, 216].map((x) => `<ellipse cx="${x}" cy="206" rx="17" ry="10" fill="#ee7f6b" opacity=".55"/>`).join("");

/** The character: `face` is [eyes, mouth]. */
const sprig = (face, extra = "", { tilt = 0, body = "#f6c579", back = "" } = {}) => `${back}
<g transform="rotate(${tilt} 160 190)">
  ${path("M160 96q-2-22 4-40", line(9, "#3f7d2c"))}
  <path d="M162 62q-18-34-62-24q10 40 62 24z" ${solid("#6fbf4a")}/>
  <path d="M164 58q14-38 62-34q-6 44-62 34z" ${solid("#8ed45c")}/>
  <path d="M160 94c58 0 96 54 96 108c0 52-42 82-96 82s-96-30-96-82c0-54 38-108 96-108z" ${solid(body, 7)}/>
  ${path("M92 178q10-40 40-54", line(9, "#ffffff80"))}
  ${blush}${face[0]}${face[1]}
</g>${extra}`;

/** [id, accessible name, art] */
const STICKERS = [
  ["01-hello", "Hello", sprig([eyes.happy, mouths.grin], hand(272, 148, -30) + path("M292 112q14 12 14 30M282 96q26 14 30 42", line(6, "#3a7bd5")))],
  ["02-yes", "Yes", sprig([eyes.wink, mouths.smile], thumb(262, 220))],
  ["03-no", "No", sprig([eyes.closed, mouths.flat], badge(258, 100, "#d9483b", "M244 86l28 28M272 86l-28 28") + hand(70, 236, 30) + hand(250, 236, -30), { tilt: -6 })],
  ["04-ok", "OK", sprig([eyes.happy, mouths.smile], badge(258, 100, "#2f9e5b", "M242 100l12 13l22-25"))],
  ["05-love", "Love it", sprig([eyes.heart, mouths.grin], heart(52, 104, 0.6) + heart(276, 90, 0.45))],
  ["06-haha", "Haha", sprig([eyes.happy, mouths.grin], drop(70, 170, 1.1) + drop(250, 170, 1.1), { tilt: 10 })],
  ["07-thanks", "Thank you", sprig([eyes.closed, mouths.smile], hand(140, 262, 40) + hand(180, 262, -40) + heart(270, 100, 0.55, "#ff9f43"))],
  ["08-sorry", "Sorry", sprig([eyes.sad, mouths.wavy], drop(244, 140, 0.9) + hand(146, 266, 30) + hand(174, 266, -30), { tilt: -4 })],
  ["09-wow", "Wow", sprig([eyes.wide, mouths.o], marks("M58 82l18 24M40 128l28 8M262 82l-18 24M280 128l-28 8"))],
  ["10-sad", "Sad", sprig([eyes.sad, mouths.frown], "", { tilt: -8, body: "#e8c48e" })],
  ["11-cry", "Crying", sprig([eyes.closed, mouths.o], drop(112, 214, 1.2) + drop(208, 214, 1.2) + drop(92, 258, 0.9) + drop(228, 258, 0.9))],
  ["12-angry", "Angry", sprig([eyes.angry, mouths.frown], path("M250 80q14 14 28 0M250 118q14-14 28 0M244 86q14 14 0 28M284 86q-14 14 0 28", line(7, "#c62f22")), { body: "#f19a6b" })],
  ["13-good-night", "Good night", sprig([eyes.closed, mouths.o], zed(232, 110, 22) + zed(262, 70, 28) + `<path d="M74 44a38 38 0 1 0 22 64a46 46 0 0 1-22-64z" ${solid("#ffdd66", 5)}/>`, { tilt: 8 })],
  ["14-good-morning", "Good morning", sprig([eyes.happy, mouths.smile], "", { back: `<circle cx="258" cy="104" r="38" ${solid("#ffcc33")}/>` + path("M258 48v-18M300 64l13-13M318 104h-4M216 64l-13-13", line(7, "#f29f05")) })],
  ["15-party", "Congratulations", sprig([eyes.happy, mouths.tongue], `<path d="M232 128l36-84l30 92z" ${solid("#8a63d2")}/>` + star(54, 90, 22) + star(286, 196, 16, "#ff6f91") + path("M40 150l24 10M58 40l14 24M300 40l-6 22", line(8, "#2f9e5b")))],
  ["16-thinking", "Thinking", sprig([eyes.side, mouths.flat], hand(188, 246, -20) + path("M244 82q2-26 28-26q26 2 24 24q-2 14-16 22q-10 6-10 18", line(10, "#3a7bd5")) + `<circle cx="270" cy="142" r="7" fill="#3a7bd5"/>`, { tilt: 5 })],
  ["17-coffee", "Coffee break", sprig([eyes.closed, mouths.smile], `<path d="M206 226h66v34q0 28-33 28t-33-28z" ${solid("#fff")}/>` + path("M272 236q24-2 20 18q-4 16-22 12") + path("M224 210q-10-14 2-26M250 210q-10-14 2-26", line(6, "#9a7b66")) + hand(210, 264, 20))],
  ["18-on-my-way", "On my way", sprig([eyes.open, mouths.grin], path("M20 160h44M8 204h48M24 248h40", line(9, "#3a7bd5")) + hand(262, 212, -40), { tilt: 14 })],
  ["19-miss-you", "Miss you", sprig([eyes.sad, mouths.smile], heart(160, 262, 0.8) + hand(112, 262, 30) + hand(208, 262, -30))],
  ["20-good-luck", "Good luck", sprig([eyes.wink, mouths.grin], [0, 90, 180, 270].map((a) => heart(262 + 19 * Math.sin((a * Math.PI) / 180), 96 - 19 * Math.cos((a * Math.PI) / 180), 0.34, "#37a862", a)).join("") + thumb(58, 232, true))],
];

// A white die-cut edge with a thin soft rim keeps every sticker clear on light and dark backgrounds.
const svg = (art) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320" width="320" height="320">
<filter id="edge" x="-20%" y="-20%" width="140%" height="140%">
  <feMorphology in="SourceAlpha" operator="dilate" radius="9" result="wide"/>
  <feMorphology in="SourceAlpha" operator="dilate" radius="7" result="near"/>
  <feFlood flood-color="#000" flood-opacity=".22"/><feComposite in2="wide" operator="in" result="rim"/>
  <feFlood flood-color="#fff"/><feComposite in2="near" operator="in" result="white"/>
  <feMerge><feMergeNode in="rim"/><feMergeNode in="white"/><feMergeNode in="SourceGraphic"/></feMerge>
</filter>
<g filter="url(#edge)"><g transform="translate(16 16) scale(.9)">${art}</g></g></svg>`;

const out = mkdtempSync(join(tmpdir(), "om-starter-"));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const drawn = [];
  for (const [id, name, art] of STICKERS) {
    const url = await page.evaluate(async (source) => {
      const image = new Image();
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
      await image.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 320 });
      canvas.getContext("2d").drawImage(image, 0, 0);
      return canvas.toDataURL("image/webp", 0.86);
    }, svg(art));
    if (!url.startsWith("data:image/webp")) throw new Error("no WebP encoder");
    writeFileSync(join(out, `${id}.webp`), Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
    drawn.push([name, url]);
  }
  writeFileSync(join(out, "names.tsv"), STICKERS.map(([id, name]) => `${id}\t${name}`).join("\n"));
  const sheet = process.argv.indexOf("--sheet");
  if (sheet !== -1) {
    const half = (bg, fg) => `<div style="background:${bg};color:${fg};display:grid;grid-template-columns:repeat(5,128px);gap:8px;padding:12px;font:11px sans-serif;text-align:center">${drawn.map(([n, u]) => `<div><img width="112" src="${u}"><br>${n}</div>`).join("")}</div>`;
    await page.setViewportSize({ width: 1400, height: 600 });
    await page.setContent(`<body style="margin:0;display:flex">${half("#fff", "#000")}${half("#15171a", "#fff")}</body>`);
    await page.screenshot({ path: process.argv[sheet + 1], fullPage: true });
  }
} finally {
  await browser.close();
}
execFileSync("cargo", ["test", "-q", "-p", "om-core", "--lib", "write_starter_pack", "--", "--ignored"],
  { stdio: "inherit", env: { ...process.env, OM_STARTER_DIR: out } });
rmSync(out, { recursive: true, force: true });
