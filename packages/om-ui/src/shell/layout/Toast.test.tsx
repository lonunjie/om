// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, toastMs, useToast } from "./Toast";

function Trigger({ text, tone }: { readonly text: string; readonly tone?: "success" | "info" }) {
  const toast = useToast();
  return <button type="button" onClick={() => { toast?.show(text, tone); }}>go {text}</button>;
}
const mount = (...texts: string[]) => render(<ToastProvider dismissLabel="Dismiss">{texts.map((t) => <Trigger key={t} text={t} />)}</ToastProvider>);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Toast", () => {
  it("lives in a polite status region that exists before anything is said, shows the text, and leaves by itself", () => {
    mount("Link copied");
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
    fireEvent.click(screen.getByText("go Link copied"));
    expect(region.textContent).toContain("Link copied");
    act(() => { vi.advanceTimersByTime(3500); });
    expect(region.querySelector("[data-leaving]")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(200); });
    expect(region.textContent).toBe("");
  });

  it("shows one at a time: a new toast replaces the old", () => {
    mount("One", "Two");
    fireEvent.click(screen.getByText("go One"));
    fireEvent.click(screen.getByText("go Two"));
    const region = screen.getByRole("status");
    expect(region.textContent).toContain("Two");
    expect(region.textContent).not.toContain("One");
  });

  it("closes on its close button and on Escape", () => {
    mount("Hello");
    fireEvent.click(screen.getByText("go Hello"));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByRole("status").textContent).toBe("");
    fireEvent.click(screen.getByText("go Hello"));
    fireEvent.keyDown(document, { key: "Escape" });
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("waits while the pointer is over it", () => {
    mount("Hover");
    fireEvent.click(screen.getByText("go Hover"));
    const toast = screen.getByRole("status").querySelector(".om-toast") as HTMLElement;
    fireEvent.mouseEnter(toast);
    act(() => { vi.advanceTimersByTime(6000); });
    expect(screen.getByRole("status").textContent).toContain("Hover");
    fireEvent.mouseLeave(toast);
    act(() => { vi.advanceTimersByTime(1100); });
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("does nothing without a provider (the caller keeps its inline note) and gives long text more time", () => {
    function Bare() { return <p>{useToast() === null ? "inline" : "toast"}</p>; }
    render(<Bare />);
    expect(screen.getByText("inline")).toBeTruthy();
    expect(toastMs("short")).toBe(3500);
    expect(toastMs("x".repeat(140))).toBeGreaterThan(3500);
  });
});
