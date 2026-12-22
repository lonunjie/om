// SPDX-License-Identifier: MPL-2.0
// The browser's own file picker and download for the history import and export host (ADR-0342: release builds use it for Settings >
// Import and export; the engineering build also uses "Send again" below). Nothing is kept: a picked file's bytes go to the caller, and a
// saved file is handed to the browser's download.
import type { FileHost } from "../host/portability/portability";
import { downloadBytes } from "./backupServices";

/** Largest file the picker reads into memory; a larger one is treated as no file (the archive reader refuses big inputs anyway). */
export const MAX_PICKED_BYTES = 64 * 1024 * 1024;

export function createBrowserFileHost(doc: Document = document): FileHost {
  return {
    pick: () => new Promise((resolve) => {
      const input = doc.createElement("input");
      input.type = "file";
      input.accept = ".zip,.omarchive,application/zip,application/octet-stream";
      const done = (file: File | null): void => {
        input.remove();
        if (file === null || file.size > MAX_PICKED_BYTES) { resolve(null); return; }
        file.arrayBuffer().then((b) => { resolve({ name: file.name, bytes: new Uint8Array(b) }); }, () => { resolve(null); });
      };
      input.addEventListener("change", () => { done(input.files?.[0] ?? null); }, { once: true });
      input.addEventListener("cancel", () => { done(null); }, { once: true });
      input.hidden = true;
      doc.body.append(input);
      input.click();
    }),
    save: async (_ctx, _format, files) => {
      for (const file of files) {
        const outcome = await downloadBytes(file.bytes, file.name);
        if (outcome === "failed") throw new Error("save_failed");
        if (outcome === "cancelled") return "cancelled";
      }
      return files.length === 0 ? "cancelled" : "saved";
    },
  };
}

/** "Send again" for a direct file (D112): the browser's picker for any file, read into memory and handed to Core to seal afresh. */
export function pickAttachment(doc: Document = document): () => Promise<{ readonly bytes: Uint8Array; readonly meta: { readonly mediaType: string; readonly filename: string } } | null> {
  return () => new Promise((resolve) => {
    const input = doc.createElement("input");
    input.type = "file";
    const done = (file: File | null): void => {
      input.remove();
      if (file === null || file.size > MAX_PICKED_BYTES) { resolve(null); return; }
      file.arrayBuffer().then((b) => {
        resolve({ bytes: new Uint8Array(b), meta: { mediaType: file.type === "" ? "application/octet-stream" : file.type, filename: file.name } });
      }, () => { resolve(null); });
    };
    input.addEventListener("change", () => { done(input.files?.[0] ?? null); }, { once: true });
    input.addEventListener("cancel", () => { done(null); }, { once: true });
    input.hidden = true;
    doc.body.append(input);
    input.click();
  });
}
