// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testHomeCopy } from "./__fixtures__/copy";
import { HomeScreen, type HomeSettingsServices, type MediaChoice, type MediaChoiceResult, type MediaChoiceServices } from "./index";

afterEach(cleanup);

const ok = (c: MediaChoice, used = 1_250_000_000): MediaChoiceResult => ({
  kind: "ok", state: { ...c, usedBytes: used, budgetBytes: 900_000_000 + (c.pastAllowance === "pay" ? c.monthlyLimitUsd * 20_000_000_000 : 0), resetsAt: Date.UTC(2027, 0, 1) / 1000 },
});

function host(media: MediaChoiceServices): HomeSettingsServices {
  return {
    current: { baseUrl: undefined, source: "none", hasDefault: false },
    probe: () => Promise.resolve({ kind: "unreachable" }), save: () => Promise.resolve(true), clear: () => Promise.resolve(true),
    lostMailboxes: () => [], reconnect: vi.fn(), media,
  };
}

function media(first: MediaChoiceResult = ok({ pastAllowance: "end", monthlyLimitUsd: 0 })) {
  const saved: MediaChoice[] = [];
  const m: MediaChoiceServices = {
    gbPerUsd: 20, maxUsd: 10_000,
    read: vi.fn(() => Promise.resolve(first)),
    save: vi.fn((c: MediaChoice) => { saved.push(c); return Promise.resolve(ok(c)); }),
  };
  return { m, saved };
}

describe("Calls past the free allowance", () => {
  it("shows this month's use with ending large calls chosen by default; accessible", async () => {
    const { m } = media();
    const { container } = render(<HomeScreen services={host(m)} copy={testHomeCopy} />);
    expect(await screen.findByText("1.3 GB of 0.9 GB used Resets 2027-01-01")).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /End large calls/ }).checked).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("paying needs a whole-dollar limit within range, then saves it; going back to ending saves a zero limit", async () => {
    const { m, saved } = media();
    render(<HomeScreen services={host(m)} copy={testHomeCopy} />);
    await userEvent.click(await screen.findByRole("radio", { name: /Keep going/ }));
    const save = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    expect(save().disabled).toBe(true);
    const limit = screen.getByLabelText("Monthly limit");
    for (const bad of ["0", "1.5", "10001", "-3", "ten"]) {
      await userEvent.clear(limit);
      await userEvent.type(limit, bad);
      expect(save().disabled).toBe(true);
      expect(screen.getByText("Whole dollars, 1 to 10000")).toBeTruthy();
    }
    await userEvent.clear(limit);
    await userEvent.type(limit, "25");
    await userEvent.click(save());
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(saved).toEqual([{ pastAllowance: "pay", monthlyLimitUsd: 25 }]);
    expect(screen.getByText(/of 500\.9 GB used/)).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: /End large calls/ }));
    await userEvent.click(save());
    await waitFor(() => { expect(saved).toEqual([{ pastAllowance: "pay", monthlyLimitUsd: 25 }, { pastAllowance: "end", monthlyLimitUsd: 0 }]); });
  });

  it("shows nothing when it isn't this device's to choose, and offers a retry when the service can't be asked", async () => {
    const hidden = media({ kind: "unavailable" });
    const { unmount } = render(<HomeScreen services={host(hidden.m)} copy={testHomeCopy} />);
    await waitFor(() => { expect(hidden.m.read).toHaveBeenCalled(); });
    await waitFor(() => { expect(screen.queryByRole("heading", { name: "Large calls" })).toBeNull(); });
    unmount();

    const failing = media({ kind: "failed" });
    render(<HomeScreen services={host(failing.m)} copy={testHomeCopy} />);
    expect(await screen.findByText("Couldn't check calls")).toBeTruthy();
    vi.mocked(failing.m.read).mockResolvedValueOnce(ok({ pastAllowance: "pay", monthlyLimitUsd: 3 }));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await screen.findByRole<HTMLInputElement>("radio", { name: /Keep going/ })).checked).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Monthly limit").value).toBe("3");
  });
});
