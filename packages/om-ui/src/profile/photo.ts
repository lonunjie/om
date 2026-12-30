/**
 * A profile photo made ready on this device before Core sees it (ADR-0357): cropped to a square (the part the person chose, else the middle), drawn
 * at 256 by 256 pixels and saved again as WebP (JPEG where the browser cannot write WebP). Drawing it again keeps only
 * the pixels, so EXIF data such as the place and the camera is gone. The result stays under Core's 32 KiB cap.
 */
import { decodePicture, type DecodeProblem } from "../media/decode";

export const PHOTO_SIDE = 256;
export const PHOTO_MAX_BYTES = 32 * 1024;
/** Pictures larger than this are refused before decoding, so a huge file cannot stall the device. Phone cameras stay well under it. */
export const PHOTO_MAX_INPUT_BYTES = 60 * 1024 * 1024;

export interface PreparedPhoto {
  readonly mediaType: "image/webp" | "image/jpeg";
  /** Lowercase hex of the picture, as `SetProfilePhoto` takes it. */
  readonly data: string;
  /** A data URL of the same picture, to show at once. */
  readonly url: string;
}

export type PhotoProblem = DecodeProblem | "too_large";

const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const toBase64 = (b: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/** The part of a picture that becomes the photo, in the picture's own pixels. */
export interface PhotoSquare { readonly sx: number; readonly sy: number; readonly side: number }

/** How far the person may zoom in when choosing the part. */
export const PHOTO_MAX_ZOOM = 4;

/** Where the person has moved the picture: how far zoomed in, and which point of the picture is in the middle of the circle. */
export interface PhotoView { readonly zoom: number; readonly cx: number; readonly cy: number }

/** `view` kept inside a `w` by `h` picture, so the circle never shows past an edge. */
export function clampView(w: number, h: number, view: PhotoView): PhotoView {
  const zoom = Math.min(PHOTO_MAX_ZOOM, Math.max(1, view.zoom));
  const half = Math.min(w, h) / zoom / 2;
  return { zoom, cx: Math.min(w - half, Math.max(half, view.cx)), cy: Math.min(h - half, Math.max(half, view.cy)) };
}

/** The square a view shows. */
export function viewSquare(w: number, h: number, view: PhotoView): PhotoSquare {
  const v = clampView(w, h, view);
  const side = Math.min(w, h) / v.zoom;
  return { sx: v.cx - side / 2, sy: v.cy - side / 2, side };
}

/** The square from the middle of a `w` by `h` picture: where to cut and how big. */
export function centreSquare(w: number, h: number): { readonly sx: number; readonly sy: number; readonly side: number } {
  const side = Math.min(w, h);
  return { sx: Math.floor((w - side) / 2), sy: Math.floor((h - side) / 2), side };
}

const encode = (canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => { canvas.toBlob(resolve, type, quality); });

/** A picture file opened for choosing from: size and kind checked before anything is decoded. The caller closes it. */
export async function openPhoto(file: Blob): Promise<ImageBitmap | PhotoProblem> {
  if (file.size > PHOTO_MAX_INPUT_BYTES) return "too_large";
  // Some Android pickers hand a HEIC over with no type, or as plain bytes.
  if (file.type !== "" && file.type !== "application/octet-stream" && !file.type.startsWith("image/")) return "not_a_picture";
  return decodePicture(file);
}

/** The chosen square of an opened picture, made into the photo Core takes. The picture stays open. */
export async function encodePhoto(bitmap: ImageBitmap, square: PhotoSquare): Promise<PreparedPhoto | PhotoProblem> {
  const { sx, sy, side } = square;
  const canvas = document.createElement("canvas");
  canvas.width = PHOTO_SIDE;
  canvas.height = PHOTO_SIDE;
  const g = canvas.getContext("2d");
  if (g === null || side <= 0) return "not_a_picture";
  g.imageSmoothingQuality = "high";
  g.drawImage(bitmap, sx, sy, side, side, 0, 0, PHOTO_SIDE, PHOTO_SIDE);
  for (const type of ["image/webp", "image/jpeg"] as const) {
    for (const quality of [0.82, 0.7, 0.55, 0.4]) {
      const blob = await encode(canvas, type, quality);
      // A browser that cannot write the type hands back PNG: try the next type.
      if (blob === null || blob.type !== type) break;
      if (blob.size > PHOTO_MAX_BYTES) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return { mediaType: type, data: toHex(bytes), url: `data:${type};base64,${toBase64(bytes)}` };
    }
  }
  return "too_large";
}

/** A picture made into a photo with no choosing: the square from its middle. */
export async function preparePhoto(file: Blob): Promise<PreparedPhoto | PhotoProblem> {
  const bitmap = await openPhoto(file);
  if (typeof bitmap === "string") return bitmap;
  const made = await encodePhoto(bitmap, centreSquare(bitmap.width, bitmap.height));
  bitmap.close();
  return made;
}
