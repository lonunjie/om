// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { linkDestination, linked } from "./linkify";

afterEach(cleanup);
const show = (text: string) => render(<p>{linked(text, "(opens outside)")}</p>);
const hrefs = () => screen.queryAllByRole("link").map((a) => a.getAttribute("href"));

describe("addresses in messages", () => {
  it("links https addresses, keeps the sentence's punctuation out, and keeps every word", () => {
    const { container } = show("see https://example.org/a_(b)?q=1#x, or (https://example.com/menu).");
    expect(hrefs()).toEqual(["https://example.org/a_(b)?q=1#x", "https://example.com/menu"]);
    expect(container.textContent).toBe("see https://example.org/a_(b)?q=1#x (opens outside), or (https://example.com/menu (opens outside)).");
    const link = screen.getByRole("link", { name: /a_/ });
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("title")).toBe("https://example.org/a_(b)?q=1#x");
  });

  it("leaves as words anything that could open somewhere else than it reads", () => {
    for (const bad of [
      "https://аpple.com", // a Cyrillic letter
      "https://apple.com@evil.example", "https://user:pw@example.org", "https://ex%61mple.org", "https://0x7f.0.0.1", "https://localhost",
      "http://example.org", "javascript:alert(1)", "data:text/html,x", `https://example.org/${"a".repeat(2100)}`,
    ]) expect(linkDestination(bad), bad).toBeNull();
    show("https://example.org\u202egpj.exe and https://bank.example@evil.example/x");
    expect(hrefs()).toEqual(["https://example.org/"]); // the reordering mark ends the address; the rest stays words
  });

  it("leaves plain words alone", () => {
    expect(linked("no address here", "x")).toBe("no address here");
  });
});
