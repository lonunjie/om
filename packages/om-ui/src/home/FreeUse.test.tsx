// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FreeUse, type FreeUseCopy, type FreeUseResult, type FreeUseView } from "./index";

afterEach(cleanup);

const copy: FreeUseCopy = {
  heading: "Free use",
  today: (p, cf) => `${cf ? "Cloudflare " : ""}Today: ${String(p)}% of your free use`,
  loading: "Checking",
  readFailed: "Couldn't check",
  retry: "Try again",
  metric: { requests: "Requests", storage: "Storage requests", rows: "Changes", stored: "Stored on your Beacon" },
  storedOf: (u, c) => `${u} of ${c}`,
  storedNote: "This doesn't reset daily",
  storedNearTitle: "Nearly out of space",
  storedNearBody: "Uploads wait",
  storedFullTitle: "Out of space",
  storedFullBody: "Messages wait",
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

  const stored = (used: number, state: FreeUseView["state"]): FreeUseResult => ({
    kind: "ok",
    view: { percent: 10, state, resetsAt: 86_400, metrics: [{ name: "rows", used: 10_000, ceiling: 100_000 }, { name: "stored", used, ceiling: 5_000_000_000 }] },
  });

  it("shows rows and stored data in the details, saying stored data does not reset", async () => {
    const user = userEvent.setup();
    render(<FreeUse services={services(stored(12_000_000, "healthy"))} copy={copy} />);
    await user.click(await screen.findByRole("button", { name: "Today: 10% of your free use" }));
    expect(screen.getByText("12 MB of 5 GB")).toBeTruthy();
    expect(screen.getByText("10,000 of 100,000")).toBeTruthy();
    expect(screen.getByText("This doesn't reset daily")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("has its own notices for stored data, with no start-again time", async () => {
    render(<FreeUse services={services(stored(4_600_000_000, "soft"))} copy={copy} />);
    expect(await screen.findByText("Nearly out of space")).toBeTruthy();
    expect(screen.queryByText("Most of today's free use is gone")).toBeNull();
    cleanup();
    render(<FreeUse services={services(stored(4_900_000_000, "hard"))} copy={copy} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Out of space")).toBeTruthy();
    expect(screen.queryByText("New messages are waiting")).toBeNull();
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
