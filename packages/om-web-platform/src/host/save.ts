// "Save file" through the Android host's file saver (ADR-0364): the bytes go over the bridge in pieces.
import type { FilesApi } from "@om/platform-api";
import type { HostBridge } from "./bridge";

export type SaveFileOutcome = "saved" | "cancelled" | "failed";
/** `bytes` may be the file in pieces, so a large one is never joined into a second copy. */
export interface SaveFile { readonly name: string; readonly bytes: Uint8Array | readonly Uint8Array[]; readonly mediaType?: string }
/** The files capability of a page inside the host; a browser's has no `save`, and saving there is a download. */
export interface HostedFilesApi extends FilesApi {
  save?(file: SaveFile): Promise<SaveFileOutcome>;
}

export const SAVE_CHUNK_BYTES = 192 * 1024;

const base64 = (bytes: Uint8Array): string => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

export function hostSaver(bridge: HostBridge): (file: SaveFile) => Promise<SaveFileOutcome> {
  let last: Promise<unknown> = Promise.resolve();
  const save = async (file: SaveFile): Promise<SaveFileOutcome> => {
    try {
      await bridge.request("save.begin", { name: file.name, mime: file.mediaType ?? "application/octet-stream" });
      for (const part of file.bytes instanceof Uint8Array ? [file.bytes] : file.bytes) {
        for (let at = 0; at < part.length; at += SAVE_CHUNK_BYTES) await bridge.request("save.chunk", { data: base64(part.subarray(at, at + SAVE_CHUNK_BYTES)) });
      }
      await bridge.request("save.end");
      return "saved";
    } catch (e) {
      if (e instanceof Error && e.message === "cancelled") return "cancelled";
      await bridge.request("save.abort").catch(() => undefined);
      return "failed";
    }
  };
  // The system shows one saver at a time, so later saves wait for earlier ones.
  return (file) => {
    const next = last.then(() => save(file));
    last = next;
    return next;
  };
}
