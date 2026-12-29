// @vitest-environment jsdom
// Message info (ADR-0395): receipt times only where this device recorded them.
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { MessageInfoSheet, type MessageDetails } from "./MessageInfo";

afterEach(cleanup);

const show = (more: Partial<MessageDetails>, state = "sent") => render(
  <MessageInfoSheet details={{ from: "You", sentAt: 1000, receipts: { state, deliveredAt: more.receipts?.deliveredAt, readAt: more.receipts?.readAt }, ...(more.expiresAt === undefined ? {} : { expiresAt: more.expiresAt }), ...(more.edited === undefined ? {} : { edited: more.edited }) }}
    copy={testCopy.info} formatTime={testCopy.view.formatTime} onClose={() => {}} />,
);

describe("message info", () => {
  it("shows only the sent time while no receipt has come", () => {
    show({});
    expect(screen.getByRole("dialog").textContent).toContain(testCopy.info.sent);
    expect(screen.queryByText(testCopy.info.delivered)).toBeNull();
    expect(screen.queryByText(testCopy.info.note)).toBeNull();
  });

  it("shows when each receipt arrived, and says what that time is", async () => {
    const { container } = show({ receipts: { state: "read", deliveredAt: 2000, readAt: 3000 } }, "read");
    expect(container.ownerDocument.querySelectorAll("time")).toHaveLength(3);
    expect(screen.getByText(testCopy.info.read)).toBeTruthy();
    expect(screen.getByText(testCopy.info.note)).toBeTruthy();
    expect((await axe.run(container.ownerDocument.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id)).toEqual([]);
    await userEvent.setup().click(screen.getByRole("button", { name: testCopy.info.close }));
  });

  it("never guesses a time that was not recorded", () => {
    show({}, "delivered");
    expect(screen.getByText(testCopy.info.notKept)).toBeTruthy();
    expect(document.querySelectorAll("time")).toHaveLength(1);
  });

  it("says who wrote someone else's message and when, and nothing of receipts", () => {
    render(<MessageInfoSheet details={{ from: "Maria", sentAt: 1000, edited: true, expiresAt: 9000 }} copy={testCopy.info} formatTime={testCopy.view.formatTime} onClose={() => {}} />);
    expect(screen.getByRole("dialog").textContent).toContain("Maria");
    expect(screen.getByText(testCopy.info.edited)).toBeTruthy();
    expect(screen.getByText(testCopy.info.disappears)).toBeTruthy();
    expect(screen.queryByText(testCopy.info.delivered)).toBeNull();
  });
});
