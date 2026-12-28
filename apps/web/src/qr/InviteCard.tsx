// The invite QR as a card that says what it is, wherever it ends up (a screen, a saved picture, a printout): the OM mark
// in the middle, rounded OM-blue corners, the person's name, what to do and how long it works (ADR-UIUX-0024, which amends
// INVITE_QR_MEDIA section 2 by the operator's request). Always dark on white, with a four-module quiet zone, in every
// theme. Quartile error correction, so the mark in the middle costs nothing a camera needs. Drawn as React-built SVG with
// presentation attributes only, so the same element becomes the saved picture.
import { forwardRef } from "react";
import { qrModules } from "@om/web-platform";

const QUIET = 4;
const BLUE = "#2853F9";
const INK = "#14235F";
const EYE = "#1F3FC8";
export const CARD = { width: 720, height: 920 } as const;
const PANEL = { x: 60, y: 150, size: 600 } as const;
// The mark's own geometry (OmMark), on a 1200 canvas.
const RING = "M100 600a500 500 0 1 0 1000 0a500 500 0 1 0-1000 0ZM191.75 600a408.25 408.25 0 1 1 816.50 0a408.25 408.25 0 1 1-816.50 0Z";

const n = (v: number): string => String(Math.round(v * 1000) / 1000);

/** A square with the corners given (top left, top right, bottom right, bottom left) rounded to `r`. */
function cell(x: number, y: number, s: number, r: number, tl: boolean, tr: boolean, br: boolean, bl: boolean): string {
  const a = (on: boolean): number => (on ? r : 0);
  return `M${n(x + a(tl))} ${n(y)}H${n(x + s - a(tr))}${tr ? `a${n(r)} ${n(r)} 0 0 1 ${n(r)} ${n(r)}` : ""}V${n(y + s - a(br))}${br ? `a${n(r)} ${n(r)} 0 0 1 ${n(-r)} ${n(r)}` : ""}H${n(x + a(bl))}${bl ? `a${n(r)} ${n(r)} 0 0 1 ${n(-r)} ${n(-r)}` : ""}V${n(y + a(tl))}${tl ? `a${n(r)} ${n(r)} 0 0 1 ${n(r)} ${n(-r)}` : ""}Z`;
}

const roundRect = (x: number, y: number, s: number, r: number): string => cell(x, y, s, r, true, true, true, true);

/** The code as two paths (body and the three corner eyes) and the clear square the mark sits in, inside `PANEL`. */
export function codePaths(modules: readonly (readonly boolean[])[]): { readonly body: string; readonly eyes: string; readonly hole: { readonly x: number; readonly y: number; readonly size: number } } {
  const count = modules.length;
  const unit = PANEL.size / (count + QUIET * 2);
  const at = (i: number): number => i * unit;
  // An odd number of modules, centred, about a fifth of the code's width: far inside what quartile correction repairs.
  let holeModules = Math.max(5, Math.round(count * 0.2));
  if ((count - holeModules) % 2 !== 0) holeModules += 1;
  const from = (count - holeModules) / 2;
  const inHole = (x: number, y: number): boolean => x >= from && x < from + holeModules && y >= from && y < from + holeModules;
  const inEye = (x: number, y: number): boolean => (x < 7 && y < 7) || (x >= count - 7 && y < 7) || (x < 7 && y >= count - 7);
  const dark = (x: number, y: number): boolean => modules[y]?.[x] === true && !inEye(x, y) && !inHole(x, y);
  let body = "";
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      if (!dark(x, y)) continue;
      const up = dark(x, y - 1), down = dark(x, y + 1), left = dark(x - 1, y), right = dark(x + 1, y);
      body += cell(PANEL.x + at(x + QUIET), PANEL.y + at(y + QUIET), unit, unit / 2, !up && !left, !up && !right, !down && !right, !down && !left);
    }
  }
  let eyes = "";
  for (const [ex, ey] of [[0, 0], [count - 7, 0], [0, count - 7]] as const) {
    const x = PANEL.x + at(ex + QUIET), y = PANEL.y + at(ey + QUIET);
    eyes += roundRect(x, y, unit * 7, unit * 2) + roundRect(x + unit, y + unit, unit * 5, unit * 1.3) + roundRect(x + unit * 2, y + unit * 2, unit * 3, unit * 0.9);
  }
  return { body, eyes, hole: { x: PANEL.x + at(from + QUIET), y: PANEL.y + at(from + QUIET), size: unit * holeModules } };
}

export interface InviteCardProps {
  readonly payload: string;
  /** The person's name, shown over the code. */
  readonly name: string;
  readonly caption: string;
  readonly detail: string;
}

const short = (text: string): string => (text.length > 26 ? `${text.slice(0, 25).trimEnd()}…` : text);

export const InviteCard = forwardRef<SVGSVGElement, InviteCardProps>(function InviteCard({ payload, name, caption, detail }, ref) {
  const modules = qrModules(payload, "quartile");
  if (modules === null) return null;
  const { body, eyes, hole } = codePaths(modules);
  const tile = hole.size * 0.85;
  const mark = tile * 0.68;
  const font = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
  return (
    <svg ref={ref} className="om-invite-card" viewBox={`0 0 ${String(CARD.width)} ${String(CARD.height)}`} width={CARD.width} height={CARD.height} aria-hidden="true" focusable="false">
      <rect width={CARD.width} height={CARD.height} rx="48" fill={BLUE} />
      <rect x="14" y="14" width={CARD.width - 28} height={CARD.height - 28} rx="36" fill="#FFFFFF" />
      <text x={CARD.width / 2} y="108" textAnchor="middle" fontFamily={font} fontSize="46" fontWeight="700" fill={INK}>{short(name)}</text>
      <path d={body} fill={INK} />
      <path d={eyes} fill={EYE} fillRule="evenodd" />
      {/* The mark is white on a blue tile: a ring and dot on white would read as a fourth corner eye and stop some scans. */}
      <rect x={n(hole.x + (hole.size - tile) / 2)} y={n(hole.y + (hole.size - tile) / 2)} width={n(tile)} height={n(tile)} rx={n(tile * 0.28)} fill={BLUE} />
      <g transform={`translate(${n(hole.x + (hole.size - mark) / 2)} ${n(hole.y + (hole.size - mark) / 2)}) scale(${n(mark / 1000)}) translate(-100 -100)`}>
        <path d={RING} fill="#FFFFFF" fillRule="evenodd" />
        <circle cx="600" cy="600" r="288.68" fill="#FFFFFF" />
      </g>
      <text x={CARD.width / 2} y="820" textAnchor="middle" fontFamily={font} fontSize="38" fontWeight="700" fill={BLUE}>{caption}</text>
      <text x={CARD.width / 2} y="868" textAnchor="middle" fontFamily={font} fontSize="28" fill="#4A5170">{detail}</text>
    </svg>
  );
});

/** The card as a PNG, at its own size. Null when this browser cannot draw it. */
export async function cardPng(svg: SVGSVGElement): Promise<Uint8Array | null> {
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch { return null; }
  const canvas = document.createElement("canvas");
  canvas.width = CARD.width;
  canvas.height = CARD.height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  ctx.drawImage(img, 0, 0, CARD.width, CARD.height);
  const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, "image/png"); });
  return blob === null ? null : new Uint8Array(await blob.arrayBuffer());
}
