// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { DeleteContactRow } from "./DeleteContactRow";
import type { ConversationServices } from "./services";

const copy = testCopy.contact.remove;
afterEach(cleanup);

describe("DeleteContactRow (ADR-0476)", () => {
  it("asks once, says it is not a block, and keeping the contact sends nothing", async () => {
    const dispatch = vi.fn();
    const services = { client: { dispatch }, ctx: {} } as unknown as ConversationServices;
    render(<DeleteContactRow services={services} conversationId="conv-1" copy={copy} />);
    await userEvent.click(screen.getByRole("button", { name: copy.button }));
    expect(screen.getByText(copy.notBlock)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: copy.cancel }));
    expect(screen.queryByText(copy.notBlock)).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
