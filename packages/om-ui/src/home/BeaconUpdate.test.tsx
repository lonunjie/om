// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCopy } from "../onboarding/__fixtures__/copy";
import type { CloudflareSetupOutcome } from "../onboarding/CloudflareSignIn";
import { BeaconUpdate, type BeaconUpdateServices } from "./BeaconUpdate";

afterEach(cleanup);
const signInCopy = testCopy.relay.cloudflare.signIn;
const copy = { heading: "New version", body: "Chats stay", done: "Up to date", working: "Updating", signIn: { ...signInCopy, start: "Update now" } };
const services = (over: { available?: boolean; isReturn?: boolean; outcome?: CloudflareSetupOutcome } = {}): BeaconUpdateServices => ({
  available: vi.fn(() => Promise.resolve(over.available ?? true)),
  signIn: { start: vi.fn(() => Promise.resolve(true)), isReturn: () => over.isReturn ?? false, finish: vi.fn(() => Promise.resolve(over.outcome ?? { kind: "connected", revokeFailed: false } as const)), check: vi.fn() },
});

describe("Update your Beacon", () => {
  it("shows nothing while the Beacon is up to date or cannot be asked", async () => {
    const none = services({ available: false });
    const { container, rerender } = render(<BeaconUpdate services={none} copy={copy} />);
    await vi.waitFor(() => { expect(none.available).toHaveBeenCalled(); });
    expect(container.innerHTML).toBe("");
    const broken = { ...services(), available: () => Promise.reject(new Error("offline")) };
    rerender(<BeaconUpdate services={broken} copy={copy} />);
    await Promise.resolve();
    expect(container.innerHTML).toBe("");
  });

  it("offers one button when a newer release exists, and starts nothing by itself", async () => {
    const s = services();
    render(<BeaconUpdate services={s} copy={copy} />);
    const button = await screen.findByRole("button", { name: /Update now/ });
    expect(s.signIn.start).not.toHaveBeenCalled();
    await userEvent.click(button);
    expect(s.signIn.start).toHaveBeenCalledOnce();
  });

  it("finishes a return from the sign-in page at once and then says the Beacon is up to date, and nothing about a new version", async () => {
    const s = services({ isReturn: true });
    render(<BeaconUpdate services={s} copy={copy} />);
    expect(await screen.findByRole("heading", { name: "Up to date" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "New version" })).toBeNull();
    expect(s.signIn.finish).toHaveBeenCalledOnce();
  });

  it("opens the sign-in by itself, once, when the alert's button was the press", async () => {
    const s = services({ available: false });
    const onStarted = vi.fn();
    const { rerender } = render(<BeaconUpdate services={s} copy={copy} startNow onStarted={onStarted} />);
    expect(screen.getByRole("heading", { name: "New version" })).toBeTruthy(); // on the page at once, before any answer
    await vi.waitFor(() => { expect(s.signIn.start).toHaveBeenCalledOnce(); });
    expect(onStarted).toHaveBeenCalled();
    rerender(<BeaconUpdate services={s} copy={copy} startNow={false} onStarted={onStarted} />);
    expect(s.signIn.start).toHaveBeenCalledOnce();
  });

  it("offers the button again when the sign-in page is left with Back and the page comes back as it was", async () => {
    const s = services();
    render(<BeaconUpdate services={s} copy={copy} startNow />);
    await vi.waitFor(() => { expect(screen.getByRole("status").textContent).toContain(signInCopy.opening); });
    // It covers the page from the press on, so nothing else is read while the sign-in page is on its way.
    expect(screen.getByRole("status").textContent).toContain("Updating");
    const event = new Event("pageshow");
    Object.defineProperty(event, "persisted", { value: true });
    act(() => { globalThis.dispatchEvent(event); });
    expect(screen.getByRole("button", { name: /Update now/ })).toBeTruthy();
  });

  it("is on the page at once when an alert led here, and starts nothing", () => {
    const s = services({ available: false });
    render(<BeaconUpdate services={s} copy={copy} asked />);
    expect(screen.getByRole("button", { name: /Update now/ })).toBeTruthy();
    expect(s.signIn.start).not.toHaveBeenCalled();
  });

  it("asks a silent Beacon again by itself, and says it is up to date when it answers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const s = services({ isReturn: true, outcome: { kind: "not_answering", baseUrl: "https://b.example", revokeFailed: false } });
    const check = vi.fn().mockResolvedValue({ kind: "connected", revokeFailed: false });
    render(<BeaconUpdate services={{ ...s, signIn: { ...s.signIn, check } }} copy={copy} />);
    await screen.findByText(signInCopy.notAnswering);
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(check).toHaveBeenCalledWith("https://b.example", expect.any(Function));
    expect((await screen.findByText("Up to date")).textContent).toBe("Up to date");
    vi.useRealTimers();
  });

  it("keeps the card with the reason when it failed", async () => {
    render(<BeaconUpdate services={services({ isReturn: true, outcome: { kind: "failed", reason: "wrong_account", revokeFailed: true } })} copy={copy} />);
    expect((await screen.findByRole("alert")).textContent).toBe(signInCopy.failed.wrong_account);
    expect(screen.getByRole("note").textContent).toBe(signInCopy.revokeFailed);
  });
});
