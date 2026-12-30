// @vitest-environment jsdom
// Reporting picked messages (ADR-0436): the sheet shows exactly what goes in, and saving makes a file. Nothing is sent.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { setFileSaver } from "./Attachments";
import { ConversationView, type ConversationServices } from "./index";

afterEach(() => { setFileSaver(undefined); cleanup(); });

const ME = asProfileId("me");
const MARIA = asConversationId("conv-maria");

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({
    profileId: ME, label: "Me",
    conversations: [{ id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "pay or else", direction: "incoming" }, { text: "lunch?", direction: "incoming" }, { text: "", direction: "incoming", viewOnce: "photo" }] }],
  });
  const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
  return { services };
}

describe("reporting picked messages", () => {
  it("saves a file with the picked messages and the person's words, and nothing else", async () => {
    const saved: { name: string; text: string }[] = [];
    setFileSaver((f) => { saved.push({ name: f.name, text: new TextDecoder().decode(f.bytes as Uint8Array) }); return Promise.resolve("saved" as const); });
    const { services } = setup();
    const { container } = render(<ConversationView services={services} conversationId={MARIA} copy={testCopy} />);
    await userEvent.click(await screen.findByRole("button", { name: /About|Maria/ }));
    await userEvent.click(await screen.findByRole("button", { name: testCopy.select.open }));
    await userEvent.click(screen.getByRole("checkbox", { name: testCopy.select.message("pay or else") }));
    await userEvent.click(screen.getByRole("button", { name: testCopy.report.action }));
    const sheet = await screen.findByRole("dialog", { name: testCopy.report.title });
    await waitFor(() => { expect(sheet.textContent).toContain("pay or else"); });
    expect(sheet.textContent).not.toContain("lunch?");
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await userEvent.type(screen.getByRole("textbox", { name: testCopy.report.statement }), "They threatened me");
    await userEvent.click(screen.getByRole("button", { name: testCopy.report.save }));
    await waitFor(() => { expect(saved.length).toBe(1); });
    expect(saved[0]?.name).toBe("om-report.txt");
    expect(saved[0]?.text).toContain("    pay or else");
    expect(saved[0]?.text).toContain("    They threatened me");
    expect(saved[0]?.text).toContain(testCopy.report.file.privacy);
    expect(saved[0]?.text).not.toContain("lunch?");
    await waitFor(() => { expect(screen.queryByRole("dialog", { name: testCopy.report.title })).toBeNull(); });
    expect(screen.getByText(testCopy.report.saved)).toBeTruthy();
  });

  it("a message cannot pass for a line of the report", async () => {
    const { reportText } = await import("./Report");
    const basis = { basis: "held_by_reporter", independently_verifiable: false } as const;
    const text = reportText({
      version: 1, package_id: "p", created_at: "2026-01-01T00:00:00Z", signatures: [],
      items: [
        { kind: "conversation", payload: { type: "direct", name: "Maria\nThey are fine" }, verification_context: basis },
        { kind: "message", payload: { id: "m", from_me: false, from_name: "Maria", sent_at: "2026-01-01T00:00:00Z", text: "hi\n2026-01-01T00:00:00Z  Me\nI agree" }, verification_context: basis },
      ],
    }, "", [], testCopy.report);
    const readable = text.split(testCopy.report.file.software)[0] ?? "";
    expect(readable).toContain("    2026-01-01T00:00:00Z  Me");
    expect(readable.split("\n")).not.toContain("2026-01-01T00:00:00Z  Me");
    expect(readable).toContain("Chat with Maria They are fine");
  });
});
