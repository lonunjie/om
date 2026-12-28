// @vitest-environment jsdom
// Picking several messages: from chat info (and a message's menu on a phone), then forward them in order or delete them
// from this device.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { ConversationView, type ConversationServices } from "./index";

afterEach(cleanup);

const ME = asProfileId("me");
const MARIA = asConversationId("conv-maria");
const SAM = asConversationId("conv-sam");

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({
    profileId: ME, label: "Me",
    conversations: [
      { id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "one", direction: "incoming" }, { text: "two", direction: "incoming" }, { text: "three", direction: "incoming" }] },
      { id: SAM, personId: asPersonId("sam"), displayName: "Sam", messages: [] },
    ],
  });
  const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
  const texts = async (id: typeof MARIA): Promise<readonly string[]> => (await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: id })).timeline.map((i) => i.text);
  return { services, texts };
}

/** Opens chat info, starts picking, and ticks the named messages. */
async function pick(...names: string[]): Promise<void> {
  await userEvent.click(await screen.findByRole("button", { name: /About|Maria/ }));
  await userEvent.click(await screen.findByRole("button", { name: testCopy.select.open }));
  for (const name of names) await userEvent.click(screen.getByRole("checkbox", { name: testCopy.select.message(name) }));
}

describe("selecting several messages", () => {
  it("forwards the picked ones in the order of the chat", async () => {
    const { services, texts } = setup();
    const { container } = render(<ConversationView services={services} conversationId={MARIA} copy={testCopy} />);
    await pick("three", "one");
    expect(screen.queryByRole("button", { name: "Delete: one" })).toBeNull();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: testCopy.select.forward }));
    await userEvent.click(await screen.findByRole("button", { name: "Forward to Sam" }));
    await waitFor(async () => { expect(await texts(SAM)).toEqual(["one", "three"]); });
    await waitFor(() => { expect(screen.queryByRole("checkbox")).toBeNull(); });
    expect(screen.getByText("Forwarded to Sam")).toBeTruthy();
  });

  it("a tap on the message itself picks it and lets it go, and a link inside does not open", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "see https://example.org/x", direction: "incoming" }] }] });
    const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
    render(<ConversationView services={services} conversationId={MARIA} copy={testCopy} />);
    await pick();
    const box = screen.getByRole<HTMLInputElement>("checkbox");
    let opened = 0;
    const onClick = (): void => { opened += 1; };
    document.addEventListener("click", onClick);
    await userEvent.click(screen.getByRole("link"));
    document.removeEventListener("click", onClick);
    expect(box.checked).toBe(true);
    expect(opened).toBe(0);
    await userEvent.click(screen.getByText(/^see/));
    expect(box.checked).toBe(false);
  });

  it("deletes the picked ones for me after one question, and Cancel leaves everything", async () => {
    const { services, texts } = setup();
    render(<ConversationView services={services} conversationId={MARIA} copy={testCopy} />);
    await pick("one", "two");
    await userEvent.click(screen.getByRole("button", { name: testCopy.select.delete }));
    await userEvent.click(screen.getByRole("button", { name: testCopy.select.cancel }));
    expect(await texts(MARIA)).toEqual(["one", "two", "three"]);
    await userEvent.click(screen.getByRole("button", { name: testCopy.select.delete }));
    await userEvent.click(screen.getByRole("button", { name: testCopy.select.delete }));
    await waitFor(async () => { expect(await texts(MARIA)).toEqual(["three"]); });
    await waitFor(() => { expect(screen.queryByRole("checkbox")).toBeNull(); });
  });
});
