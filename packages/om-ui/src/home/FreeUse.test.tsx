// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FreeUse, type FreeUseCopy, type FreeUseResult, type FreeUseView } from "./index";

afterEach(cleanup);

const copy: FreeUseCopy = {
  heading: "Free use",
  today: (p) => `Today: ${String(p)}% of your free use`,
  loading: "Checking",
  readFailed: "Couldn't check",
  retry: "Try again",
  metric: { requests: "Requests", storage: "Storage requests" },
  ofCeiling: (u, c) => `${u} of ${c}`,
  startsAgain: (t) => `Starts again ${String(t)}`,
  counted: "Counted by your Beacon",
  nearTitle: "Most of today's free use is gone",
  nearBody: (t) => `Near ${String(t)}`,
  uploadsTitle: "Photos and files are waiting",
  uploadsBody: (t) => `Uploads ${String(t)}`,
  fullTitle: "New messages are waiting",
  fullBody: (t) => `Full ${String(t)}`,
};

const view = (percent: number, state: FreeUseView["state"] = "healthy"): FreeUseResult => ({
  kind: "ok",
  view: { percent, state, resetsAt: 86_400, metrics: [{ name: "requests", used: percent * 1000, ceiling: 100_000 }, { name: "storage", used: 5000, ceiling: 100_000 }] },
});
const services = (r: FreeUseResult) => ({ read: vi.fn(() => Promise.resolve(r)) });

describe("Free use ring", () => {
  it("shows today's share; a tap opens the figures; accessible", async () => {
    const user = userEvent.setup();
    const { container } = render(<FreeUse services={services(view(12))} copy={copy} />);
    const toggle = await screen.findByRole("button", { name: "Today: 12% of your free use" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("status")).toBeNull();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("12,000 of 100,000")).toBeTruthy();
    expect(screen.getByText("Starts again 86400")).toBeTruthy();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations).toEqual([]);
  });

  it("gives a quiet notice from 80%", async () => {
    render(<FreeUse services={services(view(83, "soft"))} copy={copy} />);
    expect(await screen.findByText("Most of today's free use is gone")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says quietly from 90% that photos and files wait, while messages still arrive", async () => {
    render(<FreeUse services={services(view(92, "soft"))} copy={copy} />);
    expect(await screen.findByText("Photos and files are waiting")).toBeTruthy();
    expect(screen.getByText("Uploads 86400")).toBeTruthy();
    expect(screen.queryByText("Most of today's free use is gone")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says plainly when the Beacon holds new messages", async () => {
    render(<FreeUse services={services(view(97, "hard"))} copy={copy} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("New messages are waiting")).toBeTruthy();
    expect(screen.queryByText("Photos and files are waiting")).toBeNull();
    expect(screen.getByText("Full 86400")).toBeTruthy();
  });

  it("shows nothing where it is not this device's Beacon, and a retry when the read fails", async () => {
    const { container } = render(<FreeUse services={services({ kind: "unavailable" })} copy={copy} />);
    await waitFor(() => { expect(container.textContent).toBe(""); });
    cleanup();
    const user = userEvent.setup();
    const s = { read: vi.fn().mockResolvedValueOnce({ kind: "failed" }).mockResolvedValue(view(5)) };
    render(<FreeUse services={s} copy={copy} />);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Today: 5% of your free use" })).toBeTruthy();
  });
});
