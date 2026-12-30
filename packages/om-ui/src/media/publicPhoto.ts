// SPDX-License-Identifier: MPL-2.0
/**
 * A photo made ready for a channel post (ADR-0450). Unlike a chat photo it is never sent as the file it was: it is always
 * drawn again, so the place where it was taken and the camera's details never become public.
 */
import { decodePicture } from "./decode";
import { stillPictureKind } from "./sendPhoto";

export const PUBLIC_PHOTO_MAX_SIDE = 1600;
/** What the photo is squeezed towards; a post's photo may not pass 1 MiB (Core). */
export const PUBLIC_PHOTO_TARGET_BYTES = 400 * 1024;
const LIMIT_BYTES = 1024 * 1024;

export interface PublicPhoto {
  readonly bytes: Uint8Array;
  readonly mediaType: "image/webp" | "image/jpeg";
  readonly width: number;
  readonly height: number;
}

export type PublicPhotoProblem = "not_a_photo" | "heic_unsupported";

const encode = (canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> =>
  new Promise((resolve) => { canvas.toBlob(resolve, type, quality); });

/** Moving pictures and anything that is not a still photo answer `not_a_photo`. */
export async function publicPhoto(file: Blob): Promise<PublicPhoto | PublicPhotoProblem> {
  const kind = stillPictureKind(new Uint8Array(await file.slice(0, 4096).arrayBuffer()));
  if (kind === null || typeof createImageBitmap !== "function") return "not_a_photo";
  const bitmap = await decodePicture(file);
  if (typeof bitmap === "string") return bitmap === "heic_unsupported" ? bitmap : "not_a_photo";
  try {
    const long = Math.max(bitmap.width, bitmap.height);
    if (long === 0) return "not_a_photo";
    const canvas = document.createElement("canvas");
    for (let side = Math.min(long, PUBLIC_PHOTO_MAX_SIDE), quality = 0.82; ; side = Math.round(side * 0.75), quality = 0.75) {
      const scale = side / long;
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const g = canvas.getContext("2d");
      if (g === null) return "not_a_photo";
      // JPEG, where WebP cannot be written, has no see-through: paint white behind.
      g.fillStyle = "#fff";
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.imageSmoothingQuality = "high";
      g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const type of ["image/webp", "image/jpeg"] as const) {
        const blob = await encode(canvas, type, quality);
        // A browser that cannot write the type hands back PNG: try the next one.
        if (blob === null || blob.type !== type) continue;
        if (blob.size > (side > 640 ? PUBLIC_PHOTO_TARGET_BYTES : LIMIT_BYTES)) break;
        return { bytes: new Uint8Array(await blob.arrayBuffer()), mediaType: type, width: canvas.width, height: canvas.height };
      }
      if (side <= 640) return "not_a_photo";
    }
  } finally {
    bitmap.close();
  }
}
