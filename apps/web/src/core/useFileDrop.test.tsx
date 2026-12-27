// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { PickedFile } from "@om/platform-api";
import { useFileDrop } from "./useFileDrop";

afterEach(cleanup);

function drop(files: File[], target: Element = document.body, types = ["Files"]): Event {
  const e = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", { value: { types, files, dropEffect: "" } });
  target.dispatchEvent(e);
  return e;
}

test("gives dropped files to the open chat and never lets the browser open them", () => {
  const take = vi.fn<(files: readonly PickedFile[]) => void>();
  const h = renderHook((f: typeof take | undefined) => { useFileDrop(f); }, { initialProps: take as typeof take | undefined });
  const e = drop([new File(["hi"], "a.txt", { type: "text/plain" })]);
  expect(e.defaultPrevented).toBe(true);
  expect(take).toHaveBeenCalledTimes(1);
  expect(take.mock.calls[0]?.[0]?.[0]).toMatchObject({ name: "a.txt", size: 2, mimeType: "text/plain" });

  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("role", "dialog");
  expect(drop([new File(["x"], "b")], dialog).defaultPrevented).toBe(true);
  h.rerender(undefined);
  expect(drop([new File(["x"], "c")]).defaultPrevented).toBe(true);
  expect(take).toHaveBeenCalledTimes(1);
  expect(drop([], document.body, ["text/plain"]).defaultPrevented).toBe(false); // dragged words stay the browser's
  dialog.remove();
});
