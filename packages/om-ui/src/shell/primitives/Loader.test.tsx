// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Loader } from "./Loader";
import { OmMark } from "./OmMark";

describe("Loader", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("names the wait for a screen reader and shows the first line, hidden from assistive tech", () => {
    render(<Loader label="Getting OM ready" lines={["one", "two"]} start={0} />);
    expect(screen.getByRole("status").textContent).toContain("Getting OM ready");
    expect(screen.getByText("one").getAttribute("aria-hidden")).toBe("true");
  });

  it("crossfades to the next line and wraps round", () => {
    render(<Loader label="x" lines={["one", "two"]} start={0} everyMs={1000} />);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText("one").hasAttribute("data-hidden")).toBe(true);
    act(() => { vi.advanceTimersByTime(700); });
    expect(screen.getByText("two").hasAttribute("data-hidden")).toBe(false);
    act(() => { vi.advanceTimersByTime(1700); });
    expect(screen.getByText("one")).toBeTruthy();
  });

  it("announces the real step instead of the label", () => {
    render(<Loader label="Getting OM ready" status="Signing you in" lines={["one"]} />);
    expect(screen.getByRole("status").textContent).toContain("Signing you in");
    expect(screen.getByRole("status").textContent).not.toContain("Getting OM ready");
  });

  it("gives the mark a size SVG accepts; the screen's cap is in CSS", () => {
    const { container } = render(<Loader label="x" lines={["one"]} start={0} />);
    const mark = container.querySelector("svg.om-mark");
    expect(mark?.getAttribute("width")).toBe("7rem"); // min() is not a length here: WebKit drops it and draws the mark full width
    expect(mark?.classList.contains("om-loader__mark")).toBe(true);
  });

  it("draws the still logo unless asked to be live, with no inline style", () => {
    const { container } = render(<OmMark />);
    expect(container.querySelector(".om-mark--live")).toBeNull();
    expect(container.querySelector("[style]")).toBeNull();
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
});
