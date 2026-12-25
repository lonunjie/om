// @vitest-environment jsdom
// Message info (ADR-0395): receipt times only where this device recorded them.
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { asMessageId, asOperationId, type ConversationTimelineItem } from "@om/platform-api";
import { testCopy } from "./__fixtures__/copy";
import { MessageInfoSheet } from "./MessageInfo";

afterEach(cleanup);

type Outgoing = ConversationTimelineItem & { readonly direction: "outgoing" };
const item = (more: Partial<Outgoing>): Outgoing => ({ direction: "outgoing", messageId: asMessageId("m1"), operationId: asOperationId("o1"), text: "hi", sentAt: 1000, delivery: { state: "sent" }, ...more });
const show = (more: Partial<Outgoing>) => render(<MessageInfoSheet item={item(more)} copy={testCopy} onClose={() => {}} />);

describe("message info", () => {
  it("shows only the sent time while no receipt has come", () => {
    show({});
    expect(screen.getByRole("dialog").textContent).toContain(testCopy.info.sent);
    expect(screen.queryByText(testCopy.info.delivered)).toBeNull();
    expect(screen.queryByText(testCopy.info.note)).toBeNull();
  });

  it("shows when each receipt arrived, and says what that time is", async () => {
    const { container } = show({ delivery: { state: "read" }, deliveredAt: 2000, readAt: 3000 });
    expect(container.ownerDocument.querySelectorAll("time")).toHaveLength(3);
    expect(screen.getByText(testCopy.info.read)).toBeTruthy();
    expect(screen.getByText(testCopy.info.note)).toBeTruthy();
    expect((await axe.run(container.ownerDocument.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id)).toEqual([]);
    await userEvent.setup().click(screen.getByRole("button", { name: testCopy.info.close }));
  });

  it("never guesses a time that was not recorded", () => {
    show({ delivery: { state: "delivered" } });
    expect(screen.getByText(testCopy.info.notKept)).toBeTruthy();
    expect(document.querySelectorAll("time")).toHaveLength(1);
  });
});
