// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ConversationDigest } from "@om/ui";
import type { ConversationId } from "@om/platform-api";
import { titleWithCount, useAppBadge, useUnreadCount } from "./useUnreadTitle";

const A = "a" as ConversationId;
const B = "b" as ConversationId;
const digest = (...at: number[]): ConversationDigest => ({ incomingAt: at }) as unknown as ConversationDigest;
function visibility(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
}
afterEach(() => { cleanup(); visibility("visible"); });

test("counts unread messages, not quiet chats, and the open chat only while out of sight", () => {
  const unread = new Map([[A, 2], [B, 5]]);
  const props = { open: "c" as ConversationId, digests: new Map([["c" as ConversationId, digest(1)]]) };
  const h = renderHook((p: typeof props) => useUnreadCount(unread, new Set([B]), p.open, p.digests), { initialProps: props });
  expect(h.result.current).toBe(2);
  visibility("hidden");
  h.rerender({ ...props, digests: new Map([["c" as ConversationId, digest(1, 2, 3)]]) });
  expect(h.result.current).toBe(4);
  visibility("visible");
  expect(h.result.current).toBe(2);
});

test("says the number on the icon where the system can, and takes it away when OM locks", () => {
  const set = vi.fn(() => Promise.resolve());
  const clear = vi.fn(() => Promise.resolve());
  Object.assign(navigator, { setAppBadge: set, clearAppBadge: clear });
  const h = renderHook((n: number) => { useAppBadge(n); }, { initialProps: 3 });
  expect(set).toHaveBeenLastCalledWith(3);
  h.unmount();
  expect(clear).toHaveBeenCalled();
  expect(titleWithCount("Chats · OM", 0)).toBe("Chats · OM");
  expect(titleWithCount("Chats · OM", 3)).toBe("(3) Chats · OM");
  expect(titleWithCount("Chats · OM", 140)).toBe("(99+) Chats · OM");
});
