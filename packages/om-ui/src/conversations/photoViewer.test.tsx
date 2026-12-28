// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
import { asMessageId, type CoreClient } from "@om/platform-api";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { setFileSaver } from "./Attachments";
import { PhotoViewer, photosOf } from "./PhotoViewer";
import type { ConversationServices } from "./services";

const copy = testCopy.attachments;
const file = (index: number, mediaType: string, filename: string) => ({ index, blobId: `b${String(index)}`, mediaType, size: 3, filename, state: "remote" as const });
const items = [
  { messageId: asMessageId("m1"), attachments: [file(0, "image/jpeg", "one.jpg"), file(1, "application/pdf", "doc.pdf"), file(2, "image/svg+xml", "x.svg")] },
  { messageId: asMessageId("m2"), attachments: [file(0, "image/png", "two.png")] },
];

const revoke = vi.fn();
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = revoke;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
});
afterEach(() => { setFileSaver(undefined); cleanup(); vi.restoreAllMocks(); });

describe("photo viewer", () => {
  it("pages through raster pictures only", () => {
    expect(photosOf(items, "File").map((p) => p.name)).toEqual(["one.jpg", "two.png"]);
  });

  it("fetches a picture only when it is shown, pages, zooms, saves, and lets go of what it fetched", async () => {
    const open = vi.fn(() => Promise.resolve({ ok: true as const, bytes: new Uint8Array([1, 2, 3]), mediaType: "image/jpeg" }));
    const services = { client: { attachments: { open } } as unknown as CoreClient, ctx: {} } as unknown as ConversationServices;
    const onClose = vi.fn();
    const { container, unmount } = render(<PhotoViewer services={services} photos={photosOf(items, "File")} start={{ messageId: asMessageId("m1"), index: 0 }} copy={copy} onClose={onClose} />);
    expect(await screen.findByRole("img", { name: "one.jpg" })).toBeTruthy();
    expect(open).toHaveBeenCalledTimes(1);
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Zoom" }));
    expect(screen.getByRole("img").getAttribute("style")).toContain("scale(2.5)");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("img", { name: "two.png" })).toBeTruthy();
    expect(screen.getByRole("img").getAttribute("style")).toContain("scale(1)");
    expect(open).toHaveBeenCalledTimes(2);
    await userEvent.keyboard("{ArrowLeft}");
    expect(await screen.findByRole("img", { name: "one.jpg" })).toBeTruthy();
    expect(open).toHaveBeenCalledTimes(2);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Download started")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
    unmount();
    expect(revoke).toHaveBeenCalledWith("blob:x");
  });

  it("says what the host's saver answered, nothing for a cancel, and never over another picture", async () => {
    const answers: ((out: "saved" | "cancelled" | "failed") => void)[] = [];
    setFileSaver(() => new Promise((resolve) => { answers.push(resolve); }));
    const open = vi.fn(() => Promise.resolve({ ok: true as const, bytes: new Uint8Array([1]), mediaType: "image/jpeg" }));
    const services = { client: { attachments: { open } } as unknown as CoreClient, ctx: {} } as unknown as ConversationServices;
    render(<PhotoViewer services={services} photos={photosOf(items, "File")} start={{ messageId: asMessageId("m1"), index: 0 }} copy={copy} onClose={() => undefined} />);
    await screen.findByRole("img", { name: "one.jpg" });
    const save = async (out: "saved" | "cancelled" | "failed"): Promise<void> => {
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await act(async () => { answers.at(-1)?.(out); await Promise.resolve(); });
    };
    await save("saved");
    expect(screen.getByText(copy.saved)).toBeTruthy();
    await save("cancelled");
    expect(screen.queryByText(copy.saved)).toBeNull();
    expect(screen.queryByText(copy.notSaved)).toBeNull();
    expect(screen.queryByText(copy.downloaded)).toBeNull();
    await save("failed");
    expect(screen.getByText(copy.notSaved)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => { answers.at(-1)?.("saved"); await Promise.resolve(); });
    expect(screen.queryByText(copy.saved)).toBeNull();
    expect(screen.queryByText(copy.notSaved)).toBeNull();
  });

  it("asks again for a picture that could not be fetched when the person comes back to it", async () => {
    const open = vi.fn(() => Promise.resolve({ ok: true as const, bytes: new Uint8Array([1]), mediaType: "image/jpeg" }));
    open.mockResolvedValueOnce({ ok: false, refusal: { error: "unavailable" } } as never);
    const services = { client: { attachments: { open } } as unknown as CoreClient, ctx: {} } as unknown as ConversationServices;
    render(<PhotoViewer services={services} photos={photosOf(items, "File")} start={{ messageId: asMessageId("m1"), index: 0 }} copy={copy} onClose={() => undefined} />);
    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("img", { name: "two.png" });
    await userEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(await screen.findByRole("img", { name: "one.jpg" })).toBeTruthy();
    expect(open).toHaveBeenCalledTimes(3);
  });
});
