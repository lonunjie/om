// Files dragged from the desktop onto OM go to the open chat, staged like picked ones: nothing is sent until Send. A file dropped
// anywhere else does nothing; without this the browser would open it in place of OM. Attach stays the way for keyboard and touch.
import { useEffect, useRef } from "react";
import type { PickedFile } from "@om/platform-api";

const isFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes("Files") === true;
const inDialog = (e: DragEvent): boolean => e.target instanceof Element && e.target.closest("[role='dialog'], dialog") !== null;

/** `take` is undefined while nothing on screen can attach a file. */
export function useFileDrop(take: ((files: readonly PickedFile[]) => void) | undefined): void {
  const latest = useRef(take);
  latest.current = take;
  useEffect(() => {
    const over = (e: DragEvent): void => {
      // A place that takes drops itself (adding a sticker pack) has already claimed it.
      if (e.defaultPrevented || !isFiles(e) || e.dataTransfer === null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = latest.current === undefined || inDialog(e) ? "none" : "copy";
    };
    const drop = (e: DragEvent): void => {
      if (e.defaultPrevented || !isFiles(e) || e.dataTransfer === null) return;
      e.preventDefault();
      const files = [...e.dataTransfer.files].map((f): PickedFile => ({ name: f.name, size: f.size, mimeType: f.type, bytes: async () => new Uint8Array(await f.arrayBuffer()), slice: async (start, end) => new Uint8Array(await f.slice(start, end).arrayBuffer()) }));
      if (files.length > 0 && !inDialog(e)) latest.current?.(files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("drop", drop); };
  }, []);
}
