// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
// Photos in the chat (ADR-0473): a kept one is shown with nothing fetched; others wait for a tap unless the person turned on
// showing them, and then only once on screen.
import { asMessageId, type CoreClient } from "@om/platform-api";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { MessageAttachments } from "./Attachments";
import type { ConversationServices } from "./services";

const item = { messageId: asMessageId("m1"), presentation: undefined, viewOnce: undefined, attachments: [{ index: 0, blobId: "b0", mediaType: "image/jpeg", size: 3, filename: "one.jpg", state: "remote" as const }] };
const got = { ok: true as const, bytes: new Uint8Array([1]), mediaType: "image/jpeg" };
const missing = { ok: false as const, refusal: { error: "not_found" as const } };

function show(kept: boolean, autoShowPhotos?: boolean) {
  const open = vi.fn((_ctx: unknown, _id: unknown, _index: number, options?: { keptOnly?: boolean }) => Promise.resolve(options?.keptOnly === true && !kept ? missing : got));
  const services = { client: { attachments: { open } } as unknown as CoreClient, ctx: {}, ...(autoShowPhotos === undefined ? {} : { autoShowPhotos }) } as unknown as ConversationServices;
  render(<MessageAttachments services={services} item={item as never} copy={testCopy.attachments} onViewPhoto={() => undefined} />);
  const fetches = () => open.mock.calls.filter((c) => c[3]?.keptOnly !== true).length;
  return { fetches };
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("a photo in the chat", () => {
  it("waits for a tap and fetches nothing, unless the person turned showing on", async () => {
    const { fetches } = show(false);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("img", { name: "one.jpg" })).toBeNull();
    expect(screen.getByText(testCopy.attachments.photo.tap)).toBeTruthy();
    expect(fetches()).toBe(0);
  });

  it("is shown again from the kept copy, with nothing fetched", async () => {
    const { fetches } = show(true);
    expect(await screen.findByRole("img", { name: "one.jpg" })).toBeTruthy();
    expect(fetches()).toBe(0);
  });

  it("is fetched once it is on screen when showing is on, and not before", async () => {
    let seen: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(on: (entries: { isIntersecting: boolean }[]) => void) { seen = on; }
      observe(): void {}
      disconnect(): void {}
    });
    const { fetches } = show(false, true);
    await act(async () => { await Promise.resolve(); });
    expect(fetches()).toBe(0);
    act(() => { seen?.([{ isIntersecting: true }]); });
    expect(await screen.findByRole("img", { name: "one.jpg" })).toBeTruthy();
    expect(fetches()).toBe(1);
  });
});
