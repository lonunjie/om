// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANNOUNCE_CLEAR_MS, ANNOUNCE_DELAY_MS, announceMountedStatuses } from "./announce";

let stop = (): void => undefined;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { stop(); cleanup(); vi.useRealTimers(); });

const start = (): HTMLElement => { const a = announceMountedStatuses(); stop = a.stop; return a.region; };
/** MutationObserver delivers on a microtask; then the two waits. */
const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(ANNOUNCE_DELAY_MS * 2); };

describe("announceMountedStatuses", () => {
  it("says a status line that arrives already worded, once, and empties itself later", async () => {
    const region = start();
    render(<div><p role="status">Waiting for an admin</p></div>);
    await settle();
    expect(region.textContent).toBe("Waiting for an admin");
    await vi.advanceTimersByTimeAsync(ANNOUNCE_CLEAR_MS);
    expect(region.textContent).toBe("");
  });

  it("leaves out what is hidden from screen readers inside the line", async () => {
    const region = start();
    render(<div role="status">Getting OM ready <p aria-hidden="true">Warming up the pigeons</p></div>);
    await settle();
    expect(region.textContent).toBe("Getting OM ready");
  });

  it("leaves alone empty, hidden and focused lines", async () => {
    const region = start();
    render(<><p role="status" /><div hidden><p role="status">Hidden</p></div><details><p role="status">Closed</p></details><p role="status" tabIndex={-1} ref={(el) => { el?.focus(); }}>Focused</p></>);
    await settle();
    expect(region.textContent).toBe("");
  });

  it("speaks inside a modal surface that offers a place for it", async () => {
    const page = start();
    const view = render(<div role="dialog" aria-modal="true"><div data-om-announcer="" /></div>);
    await settle();
    view.rerender(<div role="dialog" aria-modal="true"><p role="status">Sending</p><div data-om-announcer="" /></div>);
    await settle();
    expect(page.textContent).toBe("");
  });
});
