// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import type { AudioRecording, CoreClient, FilesApi, LocationApi, MessageId, MicrophoneApi, PickedFile } from "@om/platform-api";
import { createHarness, type HarnessOptions, type SeedMessage } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { Composer, ConversationView, type ComposerCapture, type ConversationServices } from "./index";
import { safeFileName } from "./Attachments";
import * as sendPhoto from "../media/sendPhoto";

vi.mock("../media/sendPhoto", async (original) => {
  const real = await original<typeof sendPhoto>();
  return { ...real, photoForSending: vi.fn(real.photoForSending) };
});

afterEach(cleanup);
const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const ALICE = asProfileId("alice");
const CONV = asConversationId("conv-ab");
const bytes = (n: number): Uint8Array => new Uint8Array(n).fill(7);

function setup(messages: readonly SeedMessage[] = [], options: HarnessOptions = {}) {
  const h = createHarness({ env: {}, clock: () => 1_700_000_000_000, ...options });
  h.seedProfile({ profileId: ALICE, label: "Alice", conversations: [{ id: CONV, personId: asPersonId("bob-person"), displayName: "Bob", messages }] });
  let n = 0;
  const registry = createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) });
  const make = (client: CoreClient): ConversationServices => ({ client, registry, ctx: h.contextFor(ALICE) });
  return { h, make };
}

const picked = (name: string, size: number, mimeType = "text/plain"): PickedFile => ({ name, size, mimeType, bytes: () => Promise.resolve(bytes(size)) });
const files = (...f: PickedFile[]): FilesApi => ({ pick: vi.fn(() => Promise.resolve(f)) });

function recorder(): { readonly mic: MicrophoneApi; readonly stop: ReturnType<typeof vi.fn>; readonly cancel: ReturnType<typeof vi.fn>; readonly started: ReturnType<typeof vi.fn> } {
  const stop = vi.fn(() => Promise.resolve({ bytes: bytes(120), mimeType: "audio/webm", durationMs: 4200 }));
  const cancel = vi.fn();
  const rec: AudioRecording = { stop, cancel };
  const started = vi.fn(() => Promise.resolve(rec));
  return { mic: { requestAccess: () => Promise.resolve("granted" as const), startRecording: started }, stop, cancel, started };
}

function Screen({ services, capture }: { readonly services: ConversationServices; readonly capture: ComposerCapture }) {
  const [draft, setDraft] = useState("");
  return (
    <ConversationView services={services} conversationId={CONV} copy={testCopy}
      footer={<Composer services={services} conversationId={CONV} copy={testCopy} draft={draft} onDraftChange={setDraft} capture={capture} />} />
  );
}

beforeEach(() => {
  // jsdom has no object URLs and does not navigate on a download click.
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
});

it("says a file is not here when history brought a message without it", async () => {
  const { h, make } = setup([{ text: "", direction: "incoming" }]);
  render(<ConversationView services={make(h)} conversationId={CONV} copy={testCopy} />);
  expect(await screen.findByText(testCopy.view.notHere)).toBeTruthy();
});

/** Everything but typing, voice and Send sits behind the composer's "+". */
const openMore = async (): Promise<void> => { await userEvent.click(await screen.findByRole("button", { name: "More" })); };
const fromMore = async (name: string): Promise<void> => {
  await openMore();
  await userEvent.click(await screen.findByRole("button", { name }));
};

describe("attaching files", () => {
  it("shows what is picked, sends it, and the message carries name, size and how long it is kept", async () => {
    const { h, make } = setup();
    const services = make(h);
    const { container } = render(<Screen services={services} capture={{ files: files(picked("notes.txt", 300)) }} />);
    await fromMore("Attach a file");
    const tray = await screen.findByRole("list", { name: "Ready to send" });
    expect(within(tray).getByText("notes.txt")).toBeTruthy();
    expect(within(tray).getByText("300 bytes")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    // A file alone is enough to send.
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const log = await screen.findByRole("log");
    await waitFor(() => { expect(within(log).getByText("notes.txt")).toBeTruthy(); });
    expect(within(log).getByText(/300 bytes · Kept until day/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Ready to send" })).toBeNull();
    // Nothing waits to be downloaded on our own copy: it is ours.
    expect(within(log).queryByRole("button", { name: /Download/ })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("refuses a file over the delivery service's ceiling before reading it, in plain words, with no retry", async () => {
    const { h, make } = setup([], { attachmentLimits: { maxBlobBytes: 116 } });
    const big = picked("huge.bin", 500);
    const readBytes = vi.spyOn(big, "bytes");
    render(<Screen services={make(h)} capture={{ files: files(big) }} />);
    await fromMore("Attach a file");
    // Core says it may still go straight to them, but this host has no way to do that: say both, promise nothing.
    expect((await screen.findByRole("alert")).textContent).toBe("Too big for the service, not sent. Up to 100. Straight to them: not available here yet.");
    expect(readBytes).not.toHaveBeenCalled();
    expect(screen.queryByRole("list", { name: "Ready to send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry sending" })).toBeNull();
  });

  it("when Core refuses a file as too large at send time it leaves the tray and nothing offers a retry; the words stay", async () => {
    const { h, make } = setup();
    const client: CoreClient = { ...h, attachments: { ...h.attachments, limits: () => null, prepare: () => Promise.resolve({ ok: false, refusal: { error: "too_large", max: 50 } }) } };
    render(<Screen services={make(client)} capture={{ files: files(picked("big.bin", 900)) }} />);
    await userEvent.type(await screen.findByRole("textbox", { name: "Message" }), "here you go");
    await fromMore("Attach a file");
    await screen.findByRole("list", { name: "Ready to send" });
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Too big: 50");
    expect(screen.queryByRole("list", { name: "Ready to send" })).toBeNull();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe("here you go");
    expect(screen.queryByRole("button", { name: "Retry sending" })).toBeNull();
  });

  it("another refusal keeps the file in the tray so the same send can be tried again", async () => {
    const { h, make } = setup();
    let calls = 0;
    const client: CoreClient = { ...h, attachments: { ...h.attachments, prepare: (ctx, b, m) => (++calls === 1 ? Promise.resolve({ ok: false, refusal: { error: "unavailable" } }) : h.attachments.prepare(ctx, b, m)) } };
    render(<Screen services={make(client)} capture={{ files: files(picked("a.txt", 20)) }} />);
    await fromMore("Attach a file");
    await userEvent.click(await screen.findByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Refused: unavailable");
    expect(screen.getByRole("list", { name: "Ready to send" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(screen.queryByRole("list", { name: "Ready to send" })).toBeNull(); });
    expect(within(screen.getByRole("log")).getByText("a.txt")).toBeTruthy();
  });

  it("a file Core no longer holds is sealed again by the next Send", async () => {
    const { h, make } = setup();
    const prepare = vi.spyOn(h.attachments, "prepare").mockResolvedValueOnce({ ok: true, blobId: "ff".repeat(32) });
    render(<Screen services={make(h)} capture={{ files: files(picked("a.txt", 20)) }} />);
    await fromMore("Attach a file");
    await userEvent.click(await screen.findByRole("button", { name: "Send" }));
    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(screen.queryByRole("list", { name: "Ready to send" })).toBeNull(); });
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("the tray item can be removed, and controls appear only for what the device and Core support", async () => {
    const { h, make } = setup();
    const { rerender } = render(<Screen services={make(h)} capture={{ files: files() }} />);
    expect(screen.queryByRole("button", { name: "More" })).toBeNull(); // nothing to offer: no "+" at all
    expect(screen.queryByRole("button", { name: "Record a voice note" })).toBeNull();
    // A Core with no file path offers neither files nor voice, but location still works (it is text).
    const rest: Record<string, unknown> = { ...h };
    delete rest["attachments"];
    const noFiles = rest as unknown as CoreClient;
    rerender(<Screen services={make(noFiles)} capture={{ files: files(), microphone: recorder().mic, location: { current: () => Promise.resolve("unavailable") } }} />);
    await openMore();
    expect(await screen.findByRole("button", { name: "Share your location" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Attach a file" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Record a voice note" })).toBeNull();
    await userEvent.click(within(screen.getByRole("dialog", { name: "More" })).getByRole("button", { name: "Close" }));
    rerender(<Screen services={make(h)} capture={{ files: files(picked("x.txt", 5)) }} />);
    await fromMore("Attach a file");
    await userEvent.click(await screen.findByRole("button", { name: "Remove x.txt" }));
    expect(screen.queryByRole("list", { name: "Ready to send" })).toBeNull();
  });
});

describe("voice notes", () => {
  it("record, review, then an explicit send; the microphone is released and nothing is sent before Send", async () => {
    const { h, make } = setup();
    const r = recorder();
    const dispatch = vi.spyOn(h, "dispatch");
    const { container } = render(<Screen services={make(h)} capture={{ microphone: r.mic }} />);
    expect(r.started).not.toHaveBeenCalled(); // no microphone request until the person starts
    await userEvent.click(await screen.findByRole("button", { name: "Record a voice note" }));
    const bar = await screen.findByRole("group", { name: "Recording" });
    expect(within(bar).getByRole("status").textContent).toBe("Recording");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Record a voice note" })).toBeNull(); // Send holds the place while recording
    await userEvent.click(within(bar).getByRole("button", { name: "Stop recording" }));
    expect(r.stop).toHaveBeenCalledOnce();
    const tray = await screen.findByRole("list", { name: "Ready to send" });
    expect(within(tray).getByText("Listen before you send")).toBeTruthy();
    expect(tray.querySelector("audio")).not.toBeNull();
    expect(screen.queryByRole("group", { name: "Recording" })).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const log = screen.getByRole("log");
    await waitFor(() => { expect(within(log).getByText("Voice note")).toBeTruthy(); });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ kind: "SendAttachments", attachments: [{ voiceNote: {} }] });
    expect(r.cancel).not.toHaveBeenCalled();
  });

  it("discarding drops the recording and releases the microphone; a refusal to record says why in plain words", async () => {
    const { h, make } = setup();
    const r = recorder();
    const { rerender } = render(<Screen services={make(h)} capture={{ microphone: r.mic }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Record a voice note" }));
    await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(r.cancel).toHaveBeenCalledOnce();
    expect(screen.queryByRole("group", { name: "Recording" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Ready to send" })).toBeNull();
    rerender(<Screen services={make(h)} capture={{ microphone: { requestAccess: () => Promise.resolve("denied"), startRecording: () => Promise.resolve("denied") } }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Record a voice note" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Microphone blocked");
  });

  it("discarding while the microphone is still being asked for lets it go when it answers", async () => {
    const { h, make } = setup();
    const r = recorder();
    let allow = (): void => undefined;
    const mic: MicrophoneApi = { ...r.mic, startRecording: () => new Promise((resolve) => { allow = () => { void r.mic.startRecording().then(resolve); }; }) };
    render(<Screen services={make(h)} capture={{ microphone: mic }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Record a voice note" }));
    await userEvent.click(await screen.findByRole("button", { name: "Discard" }));
    allow();
    await waitFor(() => { expect(r.cancel).toHaveBeenCalledOnce(); });
    expect(screen.queryByRole("group", { name: "Recording" })).toBeNull();
  });

  it("a recording that ends by itself goes to review", async () => {
    const { h, make } = setup();
    const r = recorder();
    let end = (): void => undefined;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const mic: MicrophoneApi = { ...r.mic, startRecording: () => Promise.resolve({ stop: r.stop, cancel: r.cancel, ended } as AudioRecording) };
    render(<Screen services={make(h)} capture={{ microphone: mic }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Record a voice note" }));
    await screen.findByRole("group", { name: "Recording" });
    end();
    expect(await screen.findByRole("list", { name: "Ready to send" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Recording" })).toBeNull();
  });

  it("leaving the conversation while recording ends the recording", async () => {
    const { h, make } = setup();
    const r = recorder();
    const { unmount } = render(<Screen services={make(h)} capture={{ microphone: r.mic }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Record a voice note" }));
    await screen.findByRole("group", { name: "Recording" });
    unmount();
    expect(r.cancel).toHaveBeenCalledOnce();
  });
});

describe("location cards", () => {
  const where: LocationApi = { current: () => Promise.resolve({ latE7: 515_074_000, lonE7: -1_278_000, accuracyM: 24.4 }) };

  it("asks first, sends nothing until confirmed, and then sends one fixed point (not live)", async () => {
    const { h, make } = setup();
    const dispatch = vi.spyOn(h, "dispatch");
    const { container } = render(<Screen services={make(h)} capture={{ location: where }} />);
    await fromMore("Share your location");
    const panel = await screen.findByRole("group", { name: "Share your location?" });
    expect(panel.textContent).toContain("51.5074, -0.1278");
    expect(panel.textContent).toContain("About 24 m");
    expect(panel.textContent).toContain("once");
    expect(document.activeElement).toBe(panel);
    expect(dispatch).not.toHaveBeenCalled();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Share your location?" })).toBeNull();
    await fromMore("Share your location");
    await userEvent.click(await screen.findByRole("button", { name: "Send location" }));
    const log = screen.getByRole("log");
    await waitFor(() => { expect(within(log).getByRole("group", { name: "Location" })).toBeTruthy(); });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ kind: "SendLocation", latE7: 515_074_000, lonE7: -1_278_000, accuracyM: 24 });
    expect(screen.queryByRole("group", { name: "Share your location?" })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("explains a refusal or a failure to find the position", async () => {
    const { h, make } = setup();
    const { rerender } = render(<Screen services={make(h)} capture={{ location: { current: () => Promise.resolve("denied") } }} />);
    await fromMore("Share your location");
    expect((await screen.findByRole("alert")).textContent).toBe("Location blocked");
    rerender(<Screen services={make(h)} capture={{ location: { current: () => Promise.resolve("unavailable") } }} />);
    await fromMore("Share your location");
    await waitFor(() => { expect(screen.getByRole("alert").textContent).toBe("Location unavailable"); });
  });
});

describe("opening what someone sent", () => {
  const incoming: SeedMessage[] = [
    { text: "the report", direction: "incoming", attachments: [{ filename: "../../report.pdf", mediaType: "application/pdf", bytes: bytes(2048) }] },
    { text: "", direction: "incoming", attachments: [{ mediaType: "audio/webm", bytes: bytes(300), durationMs: 5000 }], voiceNote: 0 },
    { text: "geo:51.5,-0.1", direction: "incoming", locationCard: { latE7: 515_000_000, lonE7: -1_000_000, accuracyM: 10, label: "Cafe" } },
  ];

  it("fetches only when asked, saves under a safe name, and never renders the file", async () => {
    const { h, make } = setup(incoming);
    const open = vi.spyOn(h.attachments, "open");
    const { container } = render(<Screen services={make(h)} capture={{ files: files() }} />);
    const log = await screen.findByRole("log");
    await waitFor(() => { expect(within(log).getByText("report.pdf")).toBeTruthy(); });
    expect(open).not.toHaveBeenCalled(); // opening the chat fetches nothing
    expect(within(log).getByText("2048 bytes")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    const anchors: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { anchors.push(this); });
    await userEvent.click(within(log).getByRole("button", { name: "Download report.pdf" }));
    await waitFor(() => { expect(within(log).getByText("Download started")).toBeTruthy(); });
    expect(open).toHaveBeenCalledOnce();
    expect(anchors[0]?.download).toBe("report.pdf");
    expect(log.querySelector("img, iframe, object, embed")).toBeNull();
  });

  it("a voice note plays on request only, and a damaged or missing file is said plainly", async () => {
    const { h, make } = setup(incoming);
    render(<Screen services={make(h)} capture={{ files: files() }} />);
    const log = await screen.findByRole("log");
    expect(log.querySelector("audio")).toBeNull();
    await userEvent.click(await within(log).findByRole("button", { name: "Play voice note" }));
    await waitFor(() => { expect(log.querySelector("audio")).not.toBeNull(); });
    cleanup();
    const failing: CoreClient = { ...h, attachments: { ...h.attachments, open: () => Promise.resolve({ ok: false, refusal: { error: "integrity_failure" } }) } };
    render(<Screen services={make(failing)} capture={{}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Download report.pdf" }));
    expect((await screen.findAllByRole("status")).some((s) => s.textContent === "Refused: integrity_failure")).toBe(true);
  });

  it("a location card shows the point, label and accuracy as text, without fetching a map", async () => {
    const { h, make } = setup(incoming);
    render(<Screen services={make(h)} capture={{ files: files() }} />);
    const card = await screen.findByRole("group", { name: "Location" });
    expect(card.textContent).toContain("Cafe");
    expect(card.textContent).toContain("51.5000, -0.1000");
    expect(card.textContent).toContain("About 10 m");
    expect(card.querySelector("img, iframe")).toBeNull();
  });
});

describe("a file too big for the delivery service, sent straight to them", () => {
  const LIMITS = { attachmentLimits: { maxBlobBytes: 116 } } as const;

  it("with a way to send it, the refusal says so, the file waits in the tray and goes in a message of its own: waiting, nothing kept for later, then taken back", async () => {
    const { h, make } = setup([], LIMITS);
    const services = { ...make(h), directChannel: true };
    const { container } = render(<Screen services={services} capture={{ files: files(picked("film.mov", 500)) }} />);
    await fromMore("Attach a file");
    expect((await screen.findByRole("alert")).textContent).toBe("Too big for the service, not sent. Up to 100. Send it straight to them while they are online.");
    const tray = await screen.findByRole("list", { name: "Ready to send" });
    expect(within(tray).getByText(/500 bytes · Send it straight to them/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const log = await screen.findByRole("log");
    await waitFor(() => { expect(within(log).getByText(/500 bytes · Waiting for them/)).toBeTruthy(); });
    expect(within(log).queryByText(/Kept until/)).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(log).getByRole("button", { name: "Take it back" }));
    await waitFor(() => { expect(within(log).getByText(/No longer offered/)).toBeTruthy(); });
    expect(within(log).queryByRole("button", { name: "Take it back" })).toBeNull();
    expect(await h.query({ kind: "GetDirectOffers", ctx: services.ctx })).toMatchObject([{ state: "not_offered", size: 500 }]);
  });

  it("a file that fits the service is untouched by all this; a file too big for anything is refused outright", async () => {
    const { h, make } = setup([], { attachmentLimits: { maxBlobBytes: 116 } });
    const services = { ...make(h), directChannel: true };
    render(<Screen services={services} capture={{ files: files(picked("ok.txt", 50), picked("enormous.bin", 17 * 1024 * 1024)) }} />);
    await fromMore("Attach a file");
    const tray = await screen.findByRole("list", { name: "Ready to send" });
    expect(within(tray).getByText("ok.txt")).toBeTruthy();
    expect(within(tray).queryByText("enormous.bin")).toBeNull();
    expect((await screen.findByRole("alert")).textContent).toBe("This file is too big to send right now. Up to 100 bytes.");
  });

  it("a straight-to-them file cannot share a message with ordinary files", async () => {
    const { h, make } = setup([], LIMITS);
    render(<Screen services={{ ...make(h), directChannel: true }} capture={{ files: files(picked("small.txt", 50), picked("film.mov", 500)) }} />);
    await fromMore("Attach a file");
    await screen.findByRole("list", { name: "Ready to send" });
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Straight-to-them files go alone.");
    expect(await h.query({ kind: "GetDirectOffers", ctx: make(h).ctx })).toEqual([]);
  });

  const seeded = (state: "waiting_for_recipient" | "transferring" | "peer_says_received" | "delivered_locally" | "not_confirmed" | "not_offered" | "remote_direct", direct: boolean) => {
    const { h, make } = setup([{ direction: state === "remote_direct" ? "incoming" : "outgoing", text: "big", attachments: [{ filename: "film.mov", mediaType: "video/mp4", bytes: bytes(500) }] }], LIMITS);
    // The harness shows seeded files as remote or stored; show the state under test the way Core reports it.
    const client: CoreClient = {
      ...h,
      query: async (q: { readonly kind: string }) => {
        const r: unknown = await h.query(q as never);
        if (q.kind !== "GetConversationView") return r;
        const v = r as { timeline: { attachments?: { state: string }[] }[] };
        return { ...v, timeline: v.timeline.map((t) => ({ ...t, attachments: t.attachments?.map((a) => ({ ...a, state })) })) };
      },
    } as unknown as CoreClient;
    return { services: { ...make(client), directChannel: direct } };
  };

  it.each([
    ["waiting_for_recipient", true, /Waiting for them/],
    ["waiting_for_recipient", false, /Not sent: no way to send straight to them here\./],
    ["transferring", true, /Sending now/],
    ["peer_says_received", true, /They say they have it, waiting for their device to confirm/],
    ["delivered_locally", true, /They have it/],
    ["not_confirmed", true, /They said they received it, but OM could not check it/],
    ["not_offered", true, /No longer offered/],
    ["remote_direct", true, /Available while they are online/],
    ["remote_direct", false, /cannot receive here yet/],
  ] as const)("states plainly: %s (way to send: %s)", async (state, direct, words) => {
    const { services } = seeded(state, direct);
    const { container } = render(<Screen services={services} capture={{}} />);
    const log = await screen.findByRole("log");
    await waitFor(() => { expect(within(log).getByText(words)).toBeTruthy(); });
    // A download for a direct file only with a way to receive it, and never a withdraw for one that is not ours or no longer waiting.
    expect(!!within(log).queryByRole("button", { name: /Download/ })).toBe(state === "remote_direct" && direct);
    expect(!!within(log).queryByRole("button", { name: "Take it back" })).toBe(state === "waiting_for_recipient" || state === "transferring" || state === "peer_says_received");
    // A claim is never worded as delivery, and "Send again" needs a host that can start another send.
    if (state === "peer_says_received") expect(within(log).queryByText(/^They have it/)).toBeNull();
    expect(within(log).queryByRole("button", { name: "Send again" })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("offers Send again only for an unconfirmed claim and only when the host can start it", async () => {
    const sendAgain = vi.fn();
    const { services } = seeded("not_confirmed", true);
    render(<Screen services={{ ...services, sendAgain }} capture={{}} />);
    const log = await screen.findByRole("log");
    await userEvent.click(await within(log).findByRole("button", { name: "Send again" }));
    expect(sendAgain).toHaveBeenCalledTimes(1);
    expect(within(log).queryByRole("button", { name: "Take it back" })).toBeNull();
  });
});

describe("pasting a GIF (ADR-0399)", () => {
  it("stages a pasted file and leaves pasted words to the box", async () => {
    const { make, h } = setup();
    render(<Screen services={make(h)} capture={{ files: files() }} />);
    const box = await screen.findByRole("textbox");
    const file = new File([new Uint8Array(8)], "party.gif", { type: "image/gif" });
    fireEvent.paste(box, { clipboardData: { files: [file], getData: () => "words" } });
    expect(screen.queryByText("party.gif")).toBeNull();
    fireEvent.paste(box, { clipboardData: { files: [file], getData: () => "" } });
    expect(await screen.findByText("party.gif")).toBeTruthy();
  });
});

describe("a received GIF (ADR-0399)", () => {
  it("is fetched and moves only on a press, and can be stopped", async () => {
    const { make, h } = setup([{ text: "", direction: "incoming", attachments: [{ filename: "party.gif", mediaType: "image/gif", bytes: bytes(64) }] }]);
    const open = vi.spyOn(h.attachments, "open");
    const { container } = render(<ConversationView services={make(h)} conversationId={CONV} copy={testCopy} />);
    const play = await screen.findByRole("button", { name: "Play party.gif" });
    expect(open).not.toHaveBeenCalled();
    expect(container.querySelector("img.om-file__gif")).toBeNull();
    await userEvent.click(play);
    await waitFor(() => { expect(container.querySelector("img.om-file__gif")).not.toBeNull(); });
    await userEvent.click(screen.getByRole("button", { name: "Stop party.gif" }));
    expect(container.querySelector("img.om-file__gif")).toBeNull();
    // Nothing was downloaded, so nothing says so.
    expect(screen.queryByText(testCopy.attachments.downloaded)).toBeNull();
  });
});

it("keeps full quality on for a photo added after it was chosen (ADR-0406)", async () => {
  const smaller = { name: "beach.webp", mediaType: "image/webp" as const, bytes: bytes(10) };
  vi.mocked(sendPhoto.photoForSending).mockResolvedValueOnce(smaller).mockResolvedValueOnce(smaller);
  const { h, make } = setup();
  render(<Screen services={make(h)} capture={{ files: files(picked("beach.jpg", 64, "image/jpeg")) }} />);
  await fromMore(testCopy.attachments.attach);
  const full = await screen.findByLabelText<HTMLInputElement>(testCopy.attachments.fullQuality);
  await userEvent.click(full);
  await fromMore(testCopy.attachments.attach);
  const tray = screen.getByRole("list", { name: "Ready to send" });
  await waitFor(() => { expect(within(tray).getAllByText("beach.jpg")).toHaveLength(2); });
  expect(full.checked).toBe(true);
});

describe("view once (ADR-0400)", () => {
  it("is sent from the composer without a file name, and the sender gets no file to open", async () => {
    const { make, h } = setup();
    const prepare = vi.spyOn(h.attachments, "prepare");
    const dispatch = vi.spyOn(h, "dispatch");
    render(<Screen services={make(h)} capture={{ files: files(picked("beach.png", 64, "image/png")) }} />);
    await fromMore(testCopy.attachments.attach);
    await userEvent.click(await screen.findByRole("switch", { name: "View once" }));
    await userEvent.click(screen.getByRole("button", { name: testCopy.composer.send }));
    await screen.findByText("View once photo");
    expect(dispatch.mock.calls.some((c) => c[0].kind === "SendViewOnce")).toBe(true);
    expect(prepare.mock.calls[0]?.[2]).not.toHaveProperty("filename");
    expect(screen.queryByRole("button", { name: "Open once" })).toBeNull();
    // Words are never added to it afterwards.
    expect(screen.queryByRole("button", { name: /^Edit:/ })).toBeNull();
  });

  it("opens one time: recorded first, then shown, and gone when closed", async () => {
    const { make, h } = setup([{ text: "", direction: "incoming", attachments: [{ mediaType: "image/png", bytes: bytes(64) }], viewOnce: "photo" }]);
    const { container } = render(<ConversationView services={make(h)} conversationId={CONV} copy={testCopy} />);
    await userEvent.click(await screen.findByRole("button", { name: "Open once" }));
    const dialog = await screen.findByRole("dialog", { name: "View once photo" });
    // Drawn at the top of the page, so nothing around the message can hold it under the app's bars.
    expect(dialog.closest(".om-photo")?.parentElement).toBe(document.body);
    expect(dialog.querySelector("img")).not.toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: testCopy.attachments.photo.close }));
    await screen.findByText("Opened");
    expect(screen.queryByRole("button", { name: "Open once" })).toBeNull();
    expect(container.querySelector("img.om-photo__image")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });
});

it("a recording this browser cannot play becomes a file to save, with an ending that opens elsewhere", async () => {
  const { h, make } = setup([{ text: "", direction: "incoming", attachments: [{ mediaType: "audio/webm", bytes: bytes(64), durationMs: 900 }], voiceNote: 0 }]);
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
  const { container } = render(<ConversationView services={make(h)} conversationId={CONV} copy={testCopy} />);
  await userEvent.click(await screen.findByRole("button", { name: testCopy.attachments.voice.play }));
  await waitFor(() => { expect(container.querySelector("audio")).not.toBeNull(); });
  fireEvent.error(container.querySelector("audio") as HTMLAudioElement);
  await userEvent.click(await screen.findByRole("button", { name: /Download/ }));
  await waitFor(() => { expect(names).toEqual([`${testCopy.attachments.voice.note}.webm`]); });
});

it("a view-once picture is not spent when the person leaves while it is fetched", async () => {
  const { make, h } = setup([{ text: "", direction: "incoming", attachments: [{ mediaType: "image/png", bytes: bytes(64) }], viewOnce: "photo" }]);
  const open = h.attachments.open.bind(h.attachments);
  let arrive = (): void => undefined;
  const held = new Promise<void>((resolve) => { arrive = resolve; });
  const fetched = vi.spyOn(h.attachments, "open").mockImplementation(async (...a) => { await held; return open(...a); });
  const dispatch = vi.spyOn(h, "dispatch");
  const { unmount } = render(<ConversationView services={make(h)} conversationId={CONV} copy={testCopy} />);
  await userEvent.click(await screen.findByRole("button", { name: "Open once" }));
  unmount();
  arrive();
  await fetched.mock.results[0]?.value;
  await new Promise((resolve) => { setTimeout(resolve, 10); });
  expect(dispatch.mock.calls.map(([i]) => i.kind)).toEqual([]);
});

it("a long file name keeps its ending, within what Core keeps", () => {
  expect(safeFileName(`${"a".repeat(200)}.pdf`, "File")).toBe(`${"a".repeat(116)}.pdf`);
  const wide = safeFileName(`${"報".repeat(110)}.docx`, "File");
  expect(wide.endsWith("報.docx")).toBe(true);
  expect(new TextEncoder().encode(wide).length).toBeLessThanOrEqual(255);
  expect(safeFileName("notes.txt", "File")).toBe("notes.txt");
});

it("a file and reply answered after the box was replaced are reported, so they are not left behind", async () => {
  const { h, make } = setup([{ text: "Hello", direction: "incoming" }]);
  const view = await h.query({ kind: "GetConversationView", ctx: h.contextFor(ALICE), conversationId: CONV });
  const messageId = view.timeline[0]?.messageId as MessageId;
  const dispatch = h.dispatch.bind(h);
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const spy = vi.spyOn(h, "dispatch").mockImplementation(async (intent) => { await held; return dispatch(intent); });
  const onSentAway = vi.fn();
  const reply = { messageId, outgoing: false, preview: "Hello", hasAttachment: false };
  const { unmount } = render(<Composer services={make(h)} conversationId={CONV} copy={testCopy} draft="" onDraftChange={() => undefined}
    replyTo={reply} onSentAway={onSentAway} capture={{ files: files(picked("notes.txt", 30)) }} />);
  await fromMore(testCopy.attachments.attach);
  await screen.findByText("notes.txt");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => { expect(spy).toHaveBeenCalled(); });
  unmount();
  release();
  await waitFor(() => { expect(onSentAway).toHaveBeenCalledOnce(); });
  expect(onSentAway.mock.calls[0]?.[0]).toMatchObject({ replyTo: messageId });
  expect((onSentAway.mock.calls[0]?.[0] as { fileIds: string[] }).fileIds).toHaveLength(1);
});

describe("files that take a moment to read", () => {
  /** A file whose bytes arrive when the test says so, as a large one does on a phone. */
  const slow = (name: string): { readonly file: PickedFile; readonly arrive: () => void } => {
    let arrive = (): void => undefined;
    const read = new Promise<Uint8Array>((resolve) => { arrive = () => { resolve(bytes(20)); }; });
    return { file: { name, size: 20, mimeType: "text/plain", bytes: () => read }, arrive: () => { arrive(); } };
  };
  const pickInTurn = (...rounds: PickedFile[][]): FilesApi => { let n = 0; return { pick: () => Promise.resolve(rounds[n++] ?? []) }; };

  it("keeps both of two choices made before the first was read", async () => {
    const { h, make } = setup();
    const [a, b] = [slow("a.txt"), slow("b.txt")];
    render(<Screen services={make(h)} capture={{ files: pickInTurn([a.file], [b.file]) }} />);
    await fromMore("Attach a file");
    await fromMore("Attach a file");
    b.arrive();
    await screen.findByText("b.txt");
    a.arrive();
    await screen.findByText("a.txt");
    expect(screen.getByText("b.txt")).toBeTruthy();
  });

  it("does not bring back a file that was sent while the next one was read", async () => {
    const { h, make } = setup();
    const late = slow("late.txt");
    render(<Screen services={make(h)} capture={{ files: pickInTurn([picked("first.txt", 20)], [late.file]) }} />);
    await fromMore("Attach a file");
    await screen.findByText("first.txt");
    await fromMore("Attach a file");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(screen.queryByRole("list", { name: "Ready to send" })).toBeNull(); });
    late.arrive();
    const tray = await screen.findByRole("list", { name: "Ready to send" });
    expect(within(tray).getByText("late.txt")).toBeTruthy();
    expect(within(tray).queryByText("first.txt")).toBeNull();
  });

  it("says that files past the eighth were left out", async () => {
    const { h, make } = setup();
    render(<Screen services={make(h)} capture={{ files: files(...Array.from({ length: 10 }, (_, i) => picked(`f${String(i)}.txt`, 5))) }} />);
    await fromMore("Attach a file");
    const tray = await screen.findByRole("list", { name: "Ready to send" });
    expect(within(tray).getAllByRole("listitem")).toHaveLength(8);
    expect(screen.getByRole("alert").textContent).toBe("Up to 8 files");
  });
});

describe("a large file in pieces (ADR-0422)", () => {
  const PIECE = 16 * 1024 * 1024 - 16;
  const large = (name: string, size: number): PickedFile => ({ name, size, mimeType: "video/mp4", bytes: () => Promise.reject(new Error("never read whole")), slice: (start, end) => Promise.resolve(new Uint8Array(end - start)) });

  it("seals it a piece at a time, sends the pieces in one message and shows one file", async () => {
    const { h, make } = setup([], { attachmentLimits: { maxBlobBytes: 16 * 1024 * 1024 } });
    const prepared: number[] = [];
    const client: CoreClient = { ...h, attachments: { ...h.attachments, limits: h.attachments.limits.bind(h.attachments), prepare: (ctx, b, meta) => { expect(meta.piece).toBe(true); prepared.push(b.length); return h.attachments.prepare(ctx, b, meta); } } };
    render(<Screen services={make(client)} capture={{ files: files(large("trip.mp4", PIECE + 5)) }} />);
    await fromMore("Attach a file");
    await screen.findByRole("list", { name: "Ready to send" });
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const log = await screen.findByRole("log");
    await waitFor(() => { expect(within(log).getAllByText(/trip\.mp4/)).toHaveLength(1); });
    expect(within(log).getByText(/16777205 bytes/)).toBeTruthy();
    expect(prepared).toEqual([PIECE, 5]);
  }, 30_000);

  it("saves it whole, handing the browser the pieces rather than one joined copy", async () => {
    const { h, make } = setup([], { attachmentLimits: { maxBlobBytes: 16 * 1024 * 1024 } });
    // The harness keeps our own file as stored; show it the way the person receiving it sees it.
    const client = { ...h, query: async (q: { readonly kind: string }) => {
      const r: unknown = await h.query(q as never);
      if (q.kind !== "GetConversationView") return r;
      const v = r as { timeline: { attachments?: { state: string }[] }[] };
      return { ...v, timeline: v.timeline.map((t) => ({ ...t, attachments: t.attachments?.map((a) => ({ ...a, state: "remote" })) })) };
    } } as unknown as CoreClient;
    const made: Blob[] = [];
    URL.createObjectURL = (b) => { made.push(b as Blob); return "blob:test"; };
    render(<Screen services={make(client)} capture={{ files: files(large("trip.mp4", PIECE + 5)) }} />);
    await fromMore("Attach a file");
    await screen.findByRole("list", { name: "Ready to send" });
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const log = await screen.findByRole("log");
    await userEvent.click(await within(log).findByRole("button", { name: /Download/ }));
    await waitFor(() => { expect(made.at(-1)?.size).toBe(PIECE + 5); });
  }, 30_000);

  it("goes on its own", async () => {
    const { h, make } = setup([], { attachmentLimits: { maxBlobBytes: 16 * 1024 * 1024 } });
    render(<Screen services={make(h)} capture={{ files: files(large("trip.mp4", PIECE + 5), picked("a.txt", 3)) }} />);
    await fromMore("Attach a file");
    await screen.findByRole("list", { name: "Ready to send" });
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toContain("go alone");
  }, 30_000);
});

describe("a file too big for one object, sent straight to them in pieces (ADR-0465)", () => {
  const PIECE = 16 * 1024 * 1024 - 16;
  const LIMITS = { attachmentLimits: { maxBlobBytes: 4 * 1024 * 1024 } } as const;
  const large = (name: string, size: number): PickedFile => ({ name, size, mimeType: "video/mp4", bytes: () => Promise.reject(new Error("never read whole")), slice: (start, end) => Promise.resolve(new Uint8Array(end - start)) });
  const nearby = (enabled: boolean): NonNullable<ConversationServices["nearby"]> => ({ platform: "available", state: () => Promise.resolve({ enabled, available: true }), set: () => Promise.resolve({ enabled, available: true }) });
  const attach = async (services: ConversationServices, file: PickedFile) => {
    render(<Screen services={services} capture={{ files: files(file) }} />);
    await fromMore("Attach a file");
    return (await screen.findByRole("alert")).textContent;
  };

  it("says both must stay open, seals a piece at a time and offers the pieces in one message", async () => {
    const { h, make } = setup([], LIMITS);
    const prepared: number[] = [];
    const sent: unknown[] = [];
    const client: CoreClient = {
      ...h,
      dispatch: (intent) => { if (intent.kind === "SendAttachmentsDirect") sent.push(intent.attachments.map((a) => a.piece)); return h.dispatch(intent); },
      attachments: { ...h.attachments, limits: h.attachments.limits.bind(h.attachments), prepareDirect: (ctx, b, meta) => { expect(meta.piece).toBe(true); prepared.push(b.length); return h.attachments.prepare(ctx, new Uint8Array(1), meta); } },
    };
    expect(await attach({ ...make(client), directChannel: true, nearby: nearby(true) }, large("trip.mp4", PIECE + 5))).toBe("Keep both apps open until it arrives.");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(sent).toEqual([[true, true]]); });
    expect(prepared).toEqual([PIECE, 5]);
  }, 30_000);

  it("offers the pieces where there is no store at all", async () => {
    const { h, make } = setup([], { attachmentLimits: null });
    expect(await attach({ ...make(h), directChannel: true, nearby: nearby(true) }, large("trip.mp4", PIECE + 5))).toBe("Keep both apps open until it arrives.");
    expect(within(screen.getByRole("list", { name: "Ready to send" })).getByText("trip.mp4")).toBeTruthy();
  });

  it.each([
    ["no way to send straight on this device", false, undefined, PIECE + 5, "This file is too big to send right now. Up to 4194288 bytes."],
    ["same Wi-Fi off for the contact", true, false, PIECE + 5, "This file is too big to send right now. Up to 4194288 bytes. Turn on same Wi-Fi for them."],
    ["more than 16 pieces", true, true, 16 * PIECE + 1, `Too big even straight to them. Up to ${String(16 * PIECE)}.`],
  ] as const)("refuses: %s", async (_why, direct, wifi, size, words) => {
    const { h, make } = setup([], LIMITS);
    const services = { ...make(h), directChannel: direct, ...(wifi === undefined ? {} : { nearby: nearby(wifi) }) };
    expect(await attach(services, large("trip.mp4", size))).toBe(words);
    expect(screen.queryByRole("list", { name: "Ready to send" })).toBeNull();
  });

  it("is only as far along as its least advanced piece", async () => {
    const attachment = { filename: "film.mov", mediaType: "video/mp4", bytes: bytes(500) };
    const { h, make } = setup([{ direction: "outgoing", text: "big", attachments: [attachment, attachment] }], LIMITS);
    const client = { ...h, query: async (q: { readonly kind: string }) => {
      const r: unknown = await h.query(q as never);
      if (q.kind !== "GetConversationView") return r;
      const v = r as { timeline: { attachments?: object[] }[] };
      return { ...v, timeline: v.timeline.map((t) => ({ ...t, presentation: { filePieces: { size: 1000 } }, attachments: t.attachments?.map((a, i) => ({ ...a, state: i === 0 ? "delivered_locally" : "waiting_for_recipient" })) })) };
    } } as unknown as CoreClient;
    render(<Screen services={{ ...make(client), directChannel: true }} capture={{}} />);
    const log = await screen.findByRole("log");
    await waitFor(() => { expect(within(log).getByText(/Waiting for them · Keep both apps open/)).toBeTruthy(); });
    expect(within(log).queryByText(/They have it/)).toBeNull();
    expect(within(log).getByRole("button", { name: "Take it back" })).toBeTruthy();
  });
});
