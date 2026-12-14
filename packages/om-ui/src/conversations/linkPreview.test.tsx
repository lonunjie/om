// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageId } from "@om/platform-api";
import { testCopy } from "./__fixtures__/copy";
import { MessageAttachments } from "./Attachments";
import type { ConversationServices } from "./index";

afterEach(cleanup);

const services = {} as ConversationServices;
const id = "msg-1" as MessageId;

describe("link previews (ADR-0320)", () => {
  it("draws the sender's card as inert text, with the real host apart from the title, and fetches nothing", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.reject(new Error("no fetch")));
    render(<MessageAttachments services={services} copy={testCopy.attachments} item={{
      messageId: id,
      presentation: { linkPreview: { url: "https://example.org/a", host: "example.org", title: "Your bank: sign in", description: "Click here" } },
    }} />);
    const card = screen.getByRole("group", { name: "Link preview from example.org" });
    expect(card.textContent).toContain("example.org");
    expect(card.textContent).toContain("Your bank: sign in");
    expect(card.textContent).toContain("Click here");
    expect(card.querySelector("a, img, iframe")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("draws nothing when the message has no card", () => {
    const { container } = render(<MessageAttachments services={services} copy={testCopy.attachments} item={{ messageId: id }} />);
    expect(container.innerHTML).toBe("");
  });
});
