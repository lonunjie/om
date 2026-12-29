// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationId, ConversationSummary, MessageId } from "@om/platform-api";
import { testCopy } from "./__fixtures__/copy";
import { MessageAttachments } from "./Attachments";
import { ShareContactRow } from "./ContactCard";
import { MessageRequest } from "./MessageRequest";
import type { ConversationServices } from "./index";

afterEach(cleanup);

const client = { query: () => Promise.resolve([{ id: "c9", displayName: "Ana" }]), observe: () => () => undefined, subscribe: () => () => undefined };
const services = { ctx: {}, client } as unknown as ConversationServices;
const show = (state: "connect" | "requested" | "shared") => render(
  <MessageAttachments services={services} conversationId={"c1" as ConversationId} copy={testCopy.attachments} cardCopy={testCopy.contactCard}
    item={{ messageId: "m1" as MessageId, presentation: { contactCard: { name: "Ana", expiresAt: 1, state } } }} />,
);

describe("shared contact cards (ADR-0401)", () => {
  it("offers Connect only while it can be used, and says the name is unchecked", () => {
    show("connect");
    expect(screen.getByRole("button", { name: testCopy.contactCard.connect })).toBeTruthy();
    expect(screen.getByText(testCopy.contactCard.unchecked)).toBeTruthy();
  });

  it("says where it stands instead of offering it again", () => {
    show("requested");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(testCopy.contactCard.requested)).toBeTruthy();
  });

  it("gives the person who shared it nothing to press", () => {
    show("shared");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Ana")).toBeTruthy();
  });
});

describe("saying who introduced someone (ADR-0435)", () => {
  it("is a switch on the share, off until chosen", () => {
    render(<ShareContactRow services={services} summary={{ id: "c1", personId: "p1", displayName: "Ana" } as unknown as ConversationSummary} copy={testCopy.contactCard} />);
    fireEvent.click(screen.getByRole("button", { name: testCopy.contactCard.share }));
    const toggle = screen.getByRole<HTMLInputElement>("switch", { name: testCopy.contactCard.introduce("Ana") });
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
    // Closing and opening starts over.
    fireEvent.click(screen.getByRole("button", { name: testCopy.contactCard.share }));
    fireEvent.click(screen.getByRole("button", { name: testCopy.contactCard.share }));
    expect(screen.getByRole<HTMLInputElement>("switch").checked).toBe(false);
  });

  it("is named on the request only when Core checked it", () => {
    const request = { id: "r1", from: "p2", displayName: "Bo", verification: "unverified", viaContactCard: true } as const;
    const show = (introducedBy?: string) => render(<MessageRequest services={services} copy={testCopy} onIgnore={() => undefined}
      request={{ ...request, ...(introducedBy === undefined ? {} : { introducedBy }) } as never} />);
    show();
    expect(screen.queryByText(testCopy.request.introducedBy("Carol"))).toBeNull();
    cleanup();
    show("Carol");
    expect(screen.getByText(testCopy.request.introducedBy("Carol"))).toBeTruthy();
  });
});
