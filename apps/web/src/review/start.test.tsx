// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getPendingTestLink, setPendingTestLink } from "./link";
import { TesterStart } from "./start";
import { readTester } from "./tester";

const link = { token: "A".repeat(43), beacon: "https://review.example.test" };
const show = () => {
  const indexedDB = new IDBFactory();
  const fetch = vi.fn(() => Promise.resolve(new Response("{}", { status: 404 })));
  setPendingTestLink("#test/held");
  render(<TesterStart env={{ indexedDB, fetch }} link={link} fragment="#test/held" chosen={false} onJoined={() => undefined} />);
  return { indexedDB, fetch };
};

describe("a test link asks first (ADR-0461)", () => {
  afterEach(cleanup);

  it("contacts and saves nothing until Start test is pressed", async () => {
    const { indexedDB, fetch } = show();
    expect(screen.getByText(/throwaway test accounts/)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(fetch).not.toHaveBeenCalled();
    expect(await indexedDB.databases()).toEqual([]);
    expect(readTester()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start test" }));
    await waitFor(() => { expect(fetch).toHaveBeenCalledWith(`${link.beacon}/v1/review/redeem`, expect.anything()); });
  });

  it("Not now drops the link without asking anything", () => {
    const { fetch } = show();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(getPendingTestLink()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
