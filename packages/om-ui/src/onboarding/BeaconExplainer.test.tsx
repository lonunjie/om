// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BeaconExplainer, type BeaconExplainerCopy } from "./BeaconExplainer";

const copy: BeaconExplainerCopy = {
  open: "What is a Beacon?", heading: "What is a Beacon?", close: "Close", picture: "A mailbox", lines: ["A mailbox of your own."],
  link: "How OM works", url: "https://example.test/how", opensNewTab: "(opens in a new tab)",
};

afterEach(cleanup);

describe("BeaconExplainer", () => {
  it("opens a named dialog, links out in a new tab, and Escape closes it and returns focus", () => {
    render(<BeaconExplainer copy={copy} />);
    const open = screen.getByRole("button", { name: copy.open });
    expect(screen.queryByRole("dialog")).toBeNull();
    open.focus();
    fireEvent.click(open);
    const dialog = screen.getByRole("dialog", { name: copy.heading });
    expect(screen.getByRole("img", { name: copy.picture })).toBeTruthy();
    const link = screen.getByRole("link", { name: /How OM works/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(open);
  });
});
