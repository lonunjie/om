// SPDX-License-Identifier: MPL-2.0
// ADR-0474: turns a person's own picture into a square static sticker, on this device with the browser's own decoder and
// WebP encoder. Drawing it again on a canvas leaves the source file's metadata behind; Core strips whatever remains.

/** Mirrors Core's `MY_STICKER_BYTES_MAX`. */
export const STICKER_MAX_BYTES = 150 * 1024;
export const STICKER_SIDE = 512;
/** The picture is worked on at no more than this many pixels a side. */
const SOURCE_SIDE = 1024;

export interface Framing {
  /** 1 fills the square; smaller shows more of the picture, with a transparent margin. */
  readonly zoom: number;
  /** Where the picture's centre sits, as a fraction of the square away from its centre. */
  readonly x: number;
  readonly y: number;
}

function surface(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (context === null) throw new Error("no canvas");
  return [canvas, context];
}

/** Rejects for a file the browser cannot read as a picture. */
export async function readPicture(bytes: Uint8Array, mimeType: string): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(new Blob([bytes.slice()], { type: mimeType }));
  try {
    const scale = Math.min(1, SOURCE_SIDE / Math.max(bitmap.width, bitmap.height));
    const [canvas, context] = surface(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally { bitmap.close(); }
}

/**
 * Makes a plain background transparent: everything connected to the edge that is close to the top-left corner's colour.
 * It suits a drawing or a generated picture on one flat colour, not a photo of a room.
 */
export function clearPlainBackground(pixels: Uint8ClampedArray, width: number, height: number, tolerance = 40): void {
  const red = pixels[0] ?? 0, green = pixels[1] ?? 0, blue = pixels[2] ?? 0;
  const seen = new Uint8Array(width * height);
  const queue: number[] = [];
  const visit = (index: number) => {
    if (seen[index] !== 0) return;
    seen[index] = 1;
    const at = index * 4;
    if ((pixels[at + 3] ?? 0) !== 0 &&
        Math.max(Math.abs((pixels[at] ?? 0) - red), Math.abs((pixels[at + 1] ?? 0) - green), Math.abs((pixels[at + 2] ?? 0) - blue)) > tolerance) return;
    pixels[at + 3] = 0;
    queue.push(index);
  };
  for (let x = 0; x < width; x++) { visit(x); visit((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { visit(y * width); visit(y * width + width - 1); }
  for (let index = queue.pop(); index !== undefined; index = queue.pop()) {
    const x = index % width, y = (index - x) / width;
    if (x > 0) visit(index - 1);
    if (x < width - 1) visit(index + 1);
    if (y > 0) visit(index - width);
    if (y < height - 1) visit(index + width);
  }
}

export function withoutBackground(picture: HTMLCanvasElement): HTMLCanvasElement {
  const [canvas, context] = surface(picture.width, picture.height);
  context.drawImage(picture, 0, 0);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  clearPlainBackground(image.data, canvas.width, canvas.height);
  context.putImageData(image, 0, 0);
  return canvas;
}

export function drawSticker(target: HTMLCanvasElement, picture: HTMLCanvasElement, { zoom, x, y }: Framing): void {
  const context = target.getContext("2d");
  if (context === null) return;
  const side = target.width;
  const scale = (side / Math.min(picture.width, picture.height)) * zoom;
  const width = picture.width * scale, height = picture.height * scale;
  context.clearRect(0, 0, side, side);
  context.drawImage(picture, side / 2 - width / 2 + x * side, side / 2 - height / 2 + y * side, width, height);
}

/** The smallest zoom that still shows the whole picture. */
export const wholeZoom = (picture: HTMLCanvasElement): number =>
  Math.min(picture.width, picture.height) / Math.max(picture.width, picture.height);

const toWebp = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, "image/webp", quality); });

/** `null` when this browser cannot write WebP (it answers with another type instead). */
export async function encodeSticker(picture: HTMLCanvasElement, framing: Framing): Promise<Uint8Array | null> {
  for (const side of [STICKER_SIDE, 384, 256]) {
    const [canvas] = surface(side, side);
    drawSticker(canvas, picture, framing);
    for (const quality of [0.9, 0.75, 0.55]) {
      const blob = await toWebp(canvas, quality);
      if (blob === null || blob.type !== "image/webp") return null;
      if (blob.size <= STICKER_MAX_BYTES) return new Uint8Array(await blob.arrayBuffer());
    }
  }
  return null;
}
