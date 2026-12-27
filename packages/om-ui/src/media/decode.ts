// SPDX-License-Identifier: MPL-2.0
import { decodeHeic, looksLikeHeic } from "./heif";

/** Why a picture could not be opened: not a picture at all, or a HEIC photo this device has no decoder for. */
export type DecodeProblem = "not_a_picture" | "heic_unsupported";

/** The longest side a HEIC photo is drawn at before anything else is done with it (a camera can make far more). */
const HEIC_MAX_SIDE = 4096;

/**
 * A picture file as pixels, the camera's turn applied: by the browser first (JPEG, PNG, WebP, AVIF, GIF, and HEIC on
 * Apple devices), else, for HEIC, by the device's HEVC decoder (ADR-0406).
 */
export async function decodePicture(file: Blob): Promise<ImageBitmap | DecodeProblem> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    try {
      if (!looksLikeHeic(new Uint8Array(await file.slice(0, 64).arrayBuffer()))) return "not_a_picture";
      const canvas = await decodeHeic(new Uint8Array(await file.arrayBuffer()), HEIC_MAX_SIDE);
      return canvas === undefined ? "heic_unsupported" : await createImageBitmap(canvas);
    } catch {
      return "heic_unsupported";
    }
  }
}
