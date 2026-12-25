// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ConversationServices } from "@om/ui";
import type { ConversationId } from "@om/platform-api";
import { useReadReceipts } from "./useReadReceipts";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const flush = () => act(async () => { await Promise.resolve(); });
const A = "a" as ConversationId;

function setup(on: boolean) {
  const seen: string[] = [];
  const s = {
    ctx: {}, registry: { resolve: (r: { params: { conversationId: string } }) => ({ status: "intent", intent: r.params.conversationId }) },
    client: { query: () => Promise.resolve({ on, available: true }), subscribe: () => () => undefined, dispatch: (i: string) => { seen.push(i); return Promise.resolve(); } },
  } as unknown as ConversationServices;
  const first: { open: ConversationId | null; at: readonly number[] } = { open: A, at: [1] };
  const h = renderHook(({ open, at }: { open: ConversationId | null; at: readonly number[] }) => { useReadReceipts(s, open, at); }, { initialProps: first });
  return { seen, h };
}

test("nothing is told while read receipts are off", async () => {
  const { seen, h } = setup(false);
  await flush();
  h.rerender({ open: A, at: [1, 2] });
  await flush();
  expect(seen).toEqual([]);
});

test("an open chat is told once for what came, and again for something new", async () => {
  const { seen, h } = setup(true);
  await flush();
  h.rerender({ open: A, at: [1] });
  expect(seen).toEqual([A]);
  h.rerender({ open: A, at: [1, 2] });
  expect(seen).toEqual([A, A]);
  h.rerender({ open: null, at: [1, 2, 3] });
  expect(seen).toHaveLength(2);
});

test("a hidden window has read nothing until it shows again", async () => {
  const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const { seen } = setup(true);
  await flush();
  expect(seen).toEqual([]);
  state.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(seen).toEqual([A]);
});
