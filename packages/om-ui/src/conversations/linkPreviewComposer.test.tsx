// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asPersonId, asProfileId, type CoreIntent } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { Composer, LinkPreviewSetting, cleanTitle, previewFromPaste, type ConversationServices } from "./index";

afterEach(cleanup);

const ME = asProfileId("me");
const CONV = asConversationId("conv-1");
const URL_A = "https://example.org/news/1";
// What a browser puts in the clipboard when its address bar is copied: the bare address, and a link to it titled with the page.
const PASTE_HTML = `<meta charset="utf-8"><a href="${URL_A}">Rain due all week <img src="https://tracker.example/p.gif"><script>globalThis.ran = 1</script></a>`;

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: CONV, personId: asPersonId("maria"), displayName: "Maria", messages: [] }] });
  const sent: CoreIntent[] = [];
  const client = { ...h, dispatch: (i: CoreIntent) => { sent.push(i); return h.dispatch(i); } } as typeof h;
  const services: ConversationServices = { client, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
  return { services, sent };
}

function Box({ services, on }: { readonly services: ConversationServices; readonly on: boolean }) {
  const [draft, setDraft] = useState("");
  return <Composer services={services} conversationId={CONV} copy={testCopy} draft={draft} onDraftChange={setDraft} linkPreviews={on} />;
}

const paste = (box: HTMLElement, plain: string, html: string): void => {
  const data = { getData: (t: string) => (t === "text/html" ? html : t === "text/plain" ? plain : "") };
  fireEvent.paste(box, { clipboardData: data });
  fireEvent.change(box, { target: { value: plain } });
};

describe("sending link previews without fetching (ADR-0327)", () => {
  it("offers the title a paste brought, shows the real host, sends it sealed with the message, and fetches nothing", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.reject(new Error("no fetch")));
    const { services, sent } = setup();
    const { container } = render(<Box services={services} on />);
    paste(screen.getByLabelText("Message"), URL_A, PASTE_HTML);
    const card = await screen.findByRole("group", { name: "Link preview from example.org" });
    expect(card.textContent).toContain("example.org");
    expect(screen.getByLabelText<HTMLInputElement>("Preview title").value).toBe("Rain due all week");
    expect(card.querySelector("img, script, a")).toBeNull();
    expect((globalThis as { ran?: number }).ran).toBeUndefined();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(sent).toHaveLength(1); });
    expect(sent[0]).toMatchObject({ kind: "SendMessageWithLinkPreview", draft: { text: URL_A }, linkPreview: { url: URL_A, title: "Rain due all week" } });
    await waitFor(() => { expect(screen.queryByRole("group", { name: /Link preview/ })).toBeNull(); });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("Remove sends the plain message, and a card goes away when its link leaves the draft", async () => {
    const { services, sent } = setup();
    render(<Box services={services} on />);
    const box = screen.getByLabelText("Message");
    paste(box, URL_A, PASTE_HTML);
    await screen.findByRole("group", { name: "Link preview from example.org" });
    fireEvent.change(box, { target: { value: "never mind" } });
    expect(screen.queryByRole("group", { name: /Link preview/ })).toBeNull();
    fireEvent.change(box, { target: { value: URL_A } });
    await userEvent.click(await screen.findByRole("button", { name: "Remove preview" }));
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(sent).toHaveLength(1); });
    expect(sent[0]?.kind).toBe("SendMessage");
  });

  it("Add link preview lets the person type the title; an empty title sends no card", async () => {
    const { services, sent } = setup();
    render(<Box services={services} on />);
    const box = screen.getByLabelText("Message");
    fireEvent.change(box, { target: { value: `look ${URL_A}` } });
    await userEvent.click(screen.getByRole("button", { name: "Add link preview" }));
    await userEvent.type(screen.getByLabelText("Preview title"), "Weather");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(sent).toHaveLength(1); });
    expect(sent[0]).toMatchObject({ kind: "SendMessageWithLinkPreview", linkPreview: { url: URL_A, title: "Weather" } });
  });

  it("offers nothing while the switch is off", () => {
    const { services } = setup();
    render(<Box services={services} on={false} />);
    paste(screen.getByLabelText("Message"), URL_A, PASTE_HTML);
    expect(screen.queryByRole("group", { name: /Link preview/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add link preview" })).toBeNull();
  });

  it("the switch is off until turned on and says what it does", async () => {
    const onChange = vi.fn();
    render(<LinkPreviewSetting on={false} onChange={onChange} copy={testCopy.attachments.linkPreview.setting} />);
    const sw = screen.getByRole("switch", { name: "Offer a preview for links I send" });
    expect((sw as HTMLInputElement).checked).toBe(false);
    await userEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe("reading a paste (ADR-0327)", () => {
  it("takes the title only from a link to an address the pasted words carry", () => {
    expect(previewFromPaste(PASTE_HTML, URL_A)).toEqual({ url: URL_A, title: "Rain due all week" });
    expect(previewFromPaste(`<a href="https://other.example/">Rain</a>`, URL_A)).toBeNull();
    expect(previewFromPaste(`<a href="${URL_A}">${URL_A}</a>`, URL_A)).toBeNull();
    expect(previewFromPaste(PASTE_HTML, "no link here")).toBeNull();
    expect(previewFromPaste(`<a href="javascript:alert(1)">x</a>`, "javascript:alert(1)")).toBeNull();
    expect(previewFromPaste(undefined, URL_A)).toBeNull();
    expect(previewFromPaste(`<a href="${URL_A}">${"x".repeat(70_000)}</a>`, URL_A)).toBeNull();
  });

  it("cleans a title the way Core bounds it", () => {
    expect(cleanTitle("  a\u0000b\n\tc\u202e  ")).toBe("a b c");
    expect(new TextEncoder().encode(cleanTitle("\u00e9".repeat(300))).length).toBeLessThanOrEqual(256);
  });
});

describe("the send-message action (ADR-0327)", () => {
  const reg = createActionRegistry({});
  const ctx = { profileId: ME } as never;
  const resolve = (params: Record<string, unknown>) => reg.resolve({ actionId: "send-message", params, ctx, origin: "direct" });
  it("refuses a card whose link is not a word of the text, is not http(s), or has no title", () => {
    for (const linkPreview of [{ url: "https://x.example/", title: "T" }, { url: "ftp://example.org/", title: "T" }, { url: URL_A, title: " " }, { url: URL_A, title: "T", description: "d" }, "x"]) {
      expect(resolve({ conversationId: CONV, text: `${URL_A} ftp://example.org/`, linkPreview }).status).not.toBe("intent");
    }
  });
});
