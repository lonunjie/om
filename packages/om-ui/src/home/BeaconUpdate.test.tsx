// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCopy } from "../onboarding/__fixtures__/copy";
import type { CloudflareSetupOutcome } from "../onboarding/CloudflareSignIn";
import { BeaconUpdate, type BeaconUpdateServices } from "./BeaconUpdate";

afterEach(cleanup);
const signInCopy = testCopy.relay.cloudflare.signIn;
const copy = { heading: "New version", body: "Chats stay", done: "Up to date", signIn: { ...signInCopy, start: "Update now" } };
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

  it("finishes a return from the sign-in page at once and then says the Beacon is up to date", async () => {
    const s = services({ isReturn: true });
    render(<BeaconUpdate services={s} copy={copy} />);
    expect((await screen.findByText("Up to date")).getAttribute("role")).toBe("status");
    expect(s.signIn.finish).toHaveBeenCalledOnce();
  });

  it("keeps the card with the reason when it failed", async () => {
    render(<BeaconUpdate services={services({ isReturn: true, outcome: { kind: "failed", reason: "wrong_account", revokeFailed: true } })} copy={copy} />);
    expect((await screen.findByRole("alert")).textContent).toBe(signInCopy.failed.wrong_account);
    expect(screen.getByRole("note").textContent).toBe(signInCopy.revokeFailed);
  });
});
