// What another Android app shared to OM, read from the host (ADR-0364).
import type { PickedFile } from "@om/platform-api";
import type { HostBridge } from "./bridge";

export interface HostShare {
  readonly title: string;
  readonly text: string;
  readonly files: readonly PickedFile[];
  /** Files the host left out: too many, too big or unreadable. */
  readonly skipped: number;
}

const word = (v: unknown): string => (typeof v === "string" ? v : "");

/** Takes the waiting share, if any, reading its files into memory; the host forgets it afterwards. */
export async function takeHostShare(bridge: HostBridge): Promise<HostShare | null> {
  const got = await bridge.request("share.take");
  const listed = Array.isArray(got.files) ? (got.files as readonly { name?: unknown; type?: unknown }[]) : [];
  if (got.pending !== true) return null;
  const files: PickedFile[] = [];
  let skipped = typeof got.skipped === "number" ? got.skipped : 0;
  for (const [index, file] of listed.entries()) {
    try {
      const parts: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const r = await bridge.request("share.read", { index });
        const part = Uint8Array.from(atob(word(r.data)), (c) => c.charCodeAt(0));
        parts.push(part);
        size += part.length;
        if (r.done === true) break;
      }
      const bytes = new Uint8Array(size);
      parts.reduce((at, p) => { bytes.set(p, at); return at + p.length; }, 0);
      files.push({ name: word(file.name), size, mimeType: word(file.type), bytes: () => Promise.resolve(bytes) });
    } catch {
      skipped += 1;
    }
  }
  await bridge.request("share.done");
  return { title: word(got.title), text: word(got.text), files, skipped };
}
