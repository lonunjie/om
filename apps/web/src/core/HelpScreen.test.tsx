// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { helpCopy } from "../copy/en";
import { HELP_ICONS, HelpScreen, platformLabel, withVersion } from "./HelpScreen";
import { createDiagLog } from "./diagLog";

afterEach(cleanup);

describe("Settings > Help and about: Get help", () => {
  it("offers a problem report, an idea (in Discussions), the list and a private security route, all on GitHub and opened in a new tab", async () => {
    const { container } = render(<HelpScreen version="9.9.9" build="dev" platform="Firefox on Linux" />);
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(4);
    for (const a of links) {
      const url = new URL(a.getAttribute("href") ?? "");
      expect(url.origin).toBe("https://github.com");
      expect(url.pathname.startsWith("/lonunjie/om/")).toBe(true);
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    }
    expect(screen.getByRole("link", { name: new RegExp(helpCopy.actions.problem.title) }).getAttribute("href")).toBe("https://github.com/lonunjie/om/issues/new?template=bug.yml&version=9.9.9&build=dev&device=Firefox+on+Linux");
    expect(screen.getByText(helpCopy.privacy)).toBeTruthy();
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

  it("fills the problem form with version, build and device, saying when OM is installed, and nothing more", () => {
    expect(withVersion("https://github.com/lonunjie/om/issues/new?template=bug.yml", "1.2.3", "Safari on iOS", { build: "abc1234", installed: true }))
      .toBe("https://github.com/lonunjie/om/issues/new?template=bug.yml&version=1.2.3&build=abc1234&device=Safari+on+iOS%2C+installed+app");
  });

  it("gives the security report its own warning-tinted broken shield, and every row its own icon", () => {
    render(<HelpScreen version="1" platform="x" />);
    expect(HELP_ICONS.security).toBe("shieldX");
    expect(new Set(Object.values(HELP_ICONS)).size).toBe(Object.keys(HELP_ICONS).length);
    expect(screen.getByRole("link", { name: new RegExp(helpCopy.actions.security.title) }).getAttribute("data-tint")).toBe("warning");
  });

  it("shows the whole diagnostic log before anything is copied, copies only on request, and clears it", async () => {
    const kept = new Map<string, string>();
    const log = createDiagLog({ get: () => kept.get("k") ?? null, set: (v) => { kept.set("k", v); }, remove: () => { kept.delete("k"); } }, () => new Date("2026-12-21T10:00:00Z"));
    log.add("open", { place: "settings/help" });
    const copied: string[] = [];
    const { container } = render(<HelpScreen version="9.9.9" build="abc1234" platform="Firefox on Linux" installed={false} log={log} copyText={(t) => { copied.push(t); return Promise.resolve(true); }} />);
    const row = screen.getByRole("button", { name: new RegExp(helpCopy.log.title) });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(row);
    const shown = screen.getByLabelText(helpCopy.log.title).textContent;
    expect(shown).toContain("OM web 9.9.9, build abc1234, Firefox on Linux, browser tab");
    expect(shown).toContain("2026-12-21T10:00:00Z open place=settings/help");
    expect(copied).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: helpCopy.log.copy }));
    expect(copied).toEqual([shown]);
    expect(await screen.findByText(helpCopy.log.copied)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: helpCopy.log.clear }));
    expect(log.events()).toEqual([]);
    expect(screen.getByLabelText(helpCopy.log.title).textContent).toContain(helpCopy.log.empty);
    const violations = (await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations;
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});
