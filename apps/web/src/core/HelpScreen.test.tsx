// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { helpCopy } from "../copy/en";
import { HelpScreen, platformLabel, withVersion } from "./HelpScreen";

afterEach(cleanup);

describe("Settings > Help and feedback", () => {
  it("offers a problem report, an idea (in Discussions), the list and a private security route, all on GitHub and opened in a new tab", async () => {
    const { container } = render(<HelpScreen version="9.9.9" platform="Firefox on Linux" />);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(4);
    for (const a of links) {
      const url = new URL(a.getAttribute("href") ?? "");
      expect(url.origin).toBe("https://github.com");
      expect(url.pathname.startsWith("/lonunjie/om/")).toBe(true);
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    }
    expect(screen.getByRole("link", { name: new RegExp(helpCopy.actions.problem.title) }).getAttribute("href")).toBe("https://github.com/lonunjie/om/issues/new?template=bug.yml&version=9.9.9&device=Firefox+on+Linux");
    expect(screen.getByText(helpCopy.privacy)).toBeTruthy();
    expect(screen.getByText(helpCopy.version("9.9.9"))).toBeTruthy();
    const violations = (await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations;
    expect(violations.map((v) => v.id)).toEqual([]);
  });

  it("adds the version only to the report forms, and nothing else about the person", () => {
    expect(withVersion("https://github.com/lonunjie/om/issues", "1.2.3")).toBe("https://github.com/lonunjie/om/issues");
    expect(withVersion("https://github.com/lonunjie/om/security/advisories/new", "1.2.3")).toBe("https://github.com/lonunjie/om/security/advisories/new");
    expect(withVersion("https://github.com/lonunjie/om/issues/new?template=bug.yml", "1.2.3")).toBe("https://github.com/lonunjie/om/issues/new?template=bug.yml&version=1.2.3");
    expect(withVersion("https://github.com/lonunjie/om/discussions/new?category=ideas", "1.2.3")).toBe("https://github.com/lonunjie/om/discussions/new?category=ideas");
  });

  it("names only the browser and system family, with no version", () => {
    expect(platformLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toBe("Chrome on macOS");
    expect(platformLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe("Safari on iOS");
    expect(platformLabel("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(platformLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox on Windows");
    expect(platformLabel("")).toBe("another browser on another system");
    expect(withVersion("https://github.com/lonunjie/om/issues/new?template=bug.yml", "1.2.3", "Chrome on macOS")).toBe("https://github.com/lonunjie/om/issues/new?template=bug.yml&version=1.2.3&device=Chrome+on+macOS");
  });
});
