// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationId, MessageId } from "@om/platform-api";
import { testCopy } from "./__fixtures__/copy";
import { MessageAttachments } from "./Attachments";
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
