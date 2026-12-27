// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { sameDay, useFirstUnread } from "./dividers";

interface M { readonly id: string; readonly at: number; readonly mine?: boolean }
const theirs = (m: M) => (m.mine === true ? null : m.at);
const id = (m: M) => m.id;

test("marks the first of theirs that arrived since the last look, and the line stays put", () => {
  const h = renderHook(({ items }: { items: readonly M[] | null }) => useFirstUnread(10, items, theirs, id), { initialProps: { items: null as readonly M[] | null } });
  expect(h.result.current).toBeNull();
  h.rerender({ items: [{ id: "a", at: 5 }, { id: "b", at: 11, mine: true }, { id: "c", at: 12 }, { id: "d", at: 13 }] });
  expect(h.result.current).toBe("c");
  h.rerender({ items: [{ id: "c", at: 12 }, { id: "e", at: 20 }] });
  expect(h.result.current).toBe("c");
});

test("has no line when nothing was new on opening, also when something arrives later", () => {
  const h = renderHook(({ items }: { items: readonly M[] }) => useFirstUnread(10, items, theirs, id), { initialProps: { items: [{ id: "a", at: 5 }] as readonly M[] } });
  h.rerender({ items: [{ id: "a", at: 5 }, { id: "b", at: 30 }] });
  expect(h.result.current).toBeNull();
});

test("days are calendar days where the person is", () => {
  expect(sameDay(new Date(2026, 0, 1, 0, 1).getTime(), new Date(2026, 0, 1, 23, 59).getTime())).toBe(true);
  expect(sameDay(new Date(2026, 0, 1, 23, 59).getTime(), new Date(2026, 0, 2, 0, 1).getTime())).toBe(false);
});
