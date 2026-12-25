// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { DeliveryIndicator, ReadReceiptsSetting, type ConversationServices } from "./index";
import { testCopy } from "./__fixtures__/copy";

afterEach(cleanup);

function services(available: boolean) {
  const held = { on: false };
  let changed: () => void = () => undefined;
  const dispatch = vi.fn((intent: { on: boolean }) => { held.on = intent.on; changed(); return Promise.resolve({ operationId: "op" }); });
  const s = {
    ctx: {}, registry: { resolve: (r: { params: { on: boolean } }) => ({ status: "intent", intent: r.params }) },
    client: {
      query: () => Promise.resolve({ on: held.on, available }), pendingOperations: () => Promise.resolve([]), dispatch,
      subscribe: (_q: unknown, cb: () => void) => { changed = cb; return () => undefined; },
      observe: (_c: unknown, _o: unknown, cb: (o: unknown) => void) => { cb({ kind: "Committed" }); return () => undefined; },
    },
  } as unknown as ConversationServices;
  return { s, dispatch };
}

test("one switch, off at first, that shows what Core holds", async () => {
  const { s, dispatch } = services(true);
  render(<ReadReceiptsSetting services={s} copy={testCopy.readReceipts} />);
  const box = await screen.findByRole<HTMLInputElement>("switch");
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  await waitFor(() => { expect(screen.getByRole<HTMLInputElement>("switch").checked).toBe(true); });
  expect(dispatch).toHaveBeenCalledWith({ on: true });
});

test("a protection level without receipts leaves it off and says so", async () => {
  render(<ReadReceiptsSetting services={services(false).s} copy={testCopy.readReceipts} />);
  expect((await screen.findByRole<HTMLInputElement>("switch")).disabled).toBe(true);
  expect(screen.getByText(testCopy.readReceipts.unavailable)).toBeTruthy();
});

test("the message mark says Read in words, not by looks alone", () => {
  const { container } = render(<DeliveryIndicator delivery={{ kind: "read" }} copy={testCopy.delivery} />);
  expect(container.textContent).toContain("Read");
});
