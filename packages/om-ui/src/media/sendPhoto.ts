// SPDX-License-Identifier: MPL-2.0
/**
 * A photo made ready to send in a chat (ADR-0406): drawn again at most 2560 pixels on its longest side and saved as WebP
 * (JPEG where the browser cannot write WebP). Drawing it again keeps only the pixels, so the place where it was taken and
 * the camera's details are not sent. The person can send the file as it is instead.
 */
import { decodePicture } from "./decode";
import { looksLikeHeic } from "./heif";

export const SEND_PHOTO_MAX_SIDE = 2560;
/** A PNG, WebP or AVIF under this size and side is sent as it is: it carries no camera details worth a second encoding. */
export const SEND_PHOTO_KEEP_BYTES = 1024 * 1024;

export type PictureKind = "jpeg" | "png" | "webp" | "avif" | "heic";

const ascii = (b: Uint8Array, at: number, n: number): string => String.fromCharCode(...b.subarray(at, at + n));

/** What the first bytes say this is; a file's name and claimed type are not trusted. GIFs and moving pictures answer `null`: they are never redrawn. */
export function stillPictureKind(b: Uint8Array): PictureKind | null {
  if (b.length < 16) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b[0] === 0x89 && ascii(b, 1, 3) === "PNG") {
    // An animated PNG says so (acTL) before its first image data.
    const head = ascii(b, 0, Math.min(b.length, 4096));
    return head.includes("acTL") ? null : "png";
  }
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return ascii(b, 12, 4) === "VP8X" && ((b[20] ?? 0) & 2) !== 0 ? null : "webp";
  if (looksLikeHeic(b.subarray(0, 64))) return "heic";
  if (ascii(b, 4, 4) === "ftyp" && ascii(b, 8, 4) === "avif") return "avif";
  return null;
}

export interface SendablePhoto {
  readonly name: string;
  readonly mediaType: "image/webp" | "image/jpeg";
  readonly bytes: Uint8Array;
}

/** `smaller`: the photo to send instead. `as_is`: send the file unchanged. `heic_unsupported`: unchanged too, and worth saying. */
export type PreparedForSending = SendablePhoto | "as_is" | "heic_unsupported";

const encode = (canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => { canvas.toBlob(resolve, type, quality); });

export async function photoForSending(name: string, bytes: Uint8Array): Promise<PreparedForSending> {
  const kind = stillPictureKind(bytes);
  if (kind === null || typeof createImageBitmap !== "function") return "as_is";
  const bitmap = await decodePicture(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  if (typeof bitmap === "string") return bitmap === "heic_unsupported" ? bitmap : "as_is";
  try {
    const camera = kind === "jpeg" || kind === "heic"; // what cameras write: these carry the place and time
    const long = Math.max(bitmap.width, bitmap.height);
    if (long === 0 || (!camera && bytes.length <= SEND_PHOTO_KEEP_BYTES && long <= SEND_PHOTO_MAX_SIDE)) return "as_is";
    const scale = Math.min(1, SEND_PHOTO_MAX_SIDE / long);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext("2d");
    if (g === null) return "as_is";
    g.imageSmoothingQuality = "high";
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // JPEG has no see-through, so only a camera photo may fall back to it.
    for (const [type, quality] of camera ? [["image/webp", 0.85], ["image/jpeg", 0.87]] as const : [["image/webp", 0.9]] as const) {
      const blob = await encode(canvas, type, quality);
      // A browser that cannot write the type hands back PNG: try the next one.
      if (blob === null || blob.type !== type) continue;
      if (!camera && blob.size >= bytes.length) return "as_is";
      const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, "") || name;
      return { name: `${base}.${type === "image/webp" ? "webp" : "jpg"}`, mediaType: type, bytes: new Uint8Array(await blob.arrayBuffer()) };
    }
    return "as_is";
  } finally {
    bitmap.close();
  }
}
