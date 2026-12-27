// @vitest-environment jsdom
// Settings > Help and about: "What OM is made of" (ROADMAP) and "Support OM" (operator brief, 2026-12-21).
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { madeOfCopy, supportCopy } from "../copy/en";
import { MadeOf, SupportOm } from "./SupportScreen";
import { PLACES, PUBLIC_SITE, allPosts, composePost, placeUrl, supportUrl, withoutLink } from "./supportShare";

afterEach(cleanup);
const noAxeNoise = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };
const allText = (o: unknown): string[] => (typeof o === "string" ? [o] : Array.isArray(o) ? o.flatMap(allText) : o !== null && typeof o === "object" ? Object.values(o).flatMap(allText) : []);

describe("What OM is made of", () => {
  it("opens in place from one row, and names the app, your Beacon and your keys, with the beta line", async () => {
    const { container } = render(<MadeOf />);
    const row = screen.getByRole("button", { name: new RegExp(madeOfCopy.title) });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    for (const part of madeOfCopy.parts) expect(screen.getByRole("heading", { name: part.heading })).toBeTruthy();
    expect(screen.getByText(madeOfCopy.beta)).toBeTruthy();
    expect((await axe.run(container, noAxeNoise)).violations.map((v) => v.id)).toEqual([]);
  });

  it("uses everyday words: Beacon yes, relay, Worker, Home and security claims no", () => {
    const text = allText(madeOfCopy).join("\n");
    expect(text).not.toMatch(/\b(?:relay|Worker|Home|Cloudflare|encrypt\w*|secure|unbreakable|guarantee\w*)\b/i);
    expect(text).toMatch(/Beacon/);
    expect(madeOfCopy.beta).toMatch(/not been independently audited/);
    expect(madeOfCopy.title.endsWith(".")).toBe(false);
    expect(madeOfCopy.hint.endsWith(".")).toBe(false);
  });
});

describe("Support OM", () => {
  it("offers the personal invite, the public post and other ways; the money entry hides while no link is set", async () => {
    const onInvite = vi.fn();
    const { container } = render(<SupportOm onInvite={onInvite} money={null} />);
    const row = screen.getByRole("button", { name: new RegExp(supportCopy.heading) });
    expect(screen.queryByRole("button", { name: new RegExp(supportCopy.invite.title) })).toBeNull();
    await userEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: new RegExp(supportCopy.invite.title) }));
    expect(onInvite).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(supportCopy.money.title)).toBeNull();
    expect((await axe.run(container, noAxeNoise)).violations.map((v) => v.id)).toEqual([]);
  });

  it("shows the money entry last, quiet, opened in a new tab, only with an https link", async () => {
    expect(supportUrl("http://example.test/give")).toBeNull();
    expect(supportUrl("not a url")).toBeNull();
    expect(supportUrl(null)).toBeNull();
    expect(supportUrl("https://example.test/give")).toBe("https://example.test/give");
    render(<SupportOm money="https://example.test/give" />);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(supportCopy.heading) }));
    const link = screen.getByRole("link", { name: new RegExp(supportCopy.money.title) });
    expect(link.getAttribute("href")).toBe("https://example.test/give");
    expect(link.getAttribute("target")).toBe("_blank");
    const rows = screen.getAllByRole("listitem");
    expect(rows[rows.length - 1]?.contains(link)).toBe(true);
  });

  it("leaves the invite out where the host has no invite", async () => {
    render(<SupportOm money={null} />);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(supportCopy.heading) }));
    expect(screen.queryByRole("button", { name: new RegExp(supportCopy.invite.title) })).toBeNull();
  });

  it("builds an editable post that links to OM's site, not a personal invite, and opens each place only on a press", async () => {
    const copyText = vi.fn(() => Promise.resolve(true));
    const share = vi.fn(() => Promise.resolve("shared" as const));
    const { container } = render(<SupportOm open="post" copyText={copyText} share={share} random={() => 0} money={null} />);
    const box = screen.getByRole("textbox", { name: supportCopy.post.label });
    expect((box as HTMLTextAreaElement).value).toContain(PUBLIC_SITE);
    expect((box as HTMLTextAreaElement).value).not.toMatch(/#invite\//);
    await userEvent.clear(box);
    await userEvent.type(box, "Come chat with me on OM {Enter}" + PUBLIC_SITE);
    const x = screen.getByRole("link", { name: /^X/ });
    expect(new URL(x.getAttribute("href") ?? "").searchParams.get("text")).toBe(`Come chat with me on OM \n${PUBLIC_SITE}`);
    expect(x.getAttribute("target")).toBe("_blank");
    await userEvent.click(screen.getByRole("button", { name: supportCopy.post.copy }));
    expect(copyText).toHaveBeenCalledWith(`Come chat with me on OM \n${PUBLIC_SITE}`);
    expect(screen.getByRole("status").textContent).toBe(supportCopy.post.copied);
    await userEvent.click(screen.getByRole("button", { name: supportCopy.post.share }));
    expect(share).toHaveBeenCalledWith({ title: supportCopy.post.title, text: `Come chat with me on OM \n${PUBLIC_SITE}`, url: PUBLIC_SITE });
    expect(share).toHaveBeenCalledTimes(1);
    expect((await axe.run(container, noAxeNoise)).violations.map((v) => v.id)).toEqual([]);
  });

  it("copies for places with no web composer and says where to paste; says a failed copy plainly", async () => {
    const copyText = vi.fn(() => Promise.resolve(false));
    render(<SupportOm open="post" copyText={copyText} random={() => 0} money={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Instagram" }));
    expect(screen.getByRole("alert").textContent).toBe(supportCopy.post.copyFailed);
    copyText.mockResolvedValue(true);
    await userEvent.click(screen.getByRole("button", { name: "TikTok" }));
    expect(screen.getByRole("status").textContent).toBe(supportCopy.post.pasteIn("TikTok"));
  });

  it("offers no share button where the device has no share sheet, and nothing to press on an empty post", async () => {
    render(<SupportOm open="post" copyText={() => Promise.resolve(true)} random={() => 0} money={null} />);
    expect(screen.queryByRole("button", { name: supportCopy.post.share })).toBeNull();
    await userEvent.clear(screen.getByRole("textbox", { name: supportCopy.post.label }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: supportCopy.post.copy }).disabled).toBe(true);
    expect(screen.getByText("X").closest("a")?.getAttribute("href")).toBeNull();
    expect(screen.getByText("X").closest("a")?.getAttribute("aria-disabled")).toBe("true");
  });

  it("shuffles to another wording", async () => {
    let n = 0;
    const seq = [0, 0, 0, 0, 0, 0.99, 0.99, 0.99, 0.99, 0.99];
    render(<SupportOm open="post" random={() => seq[n++ % seq.length] ?? 0} money={null} />);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: supportCopy.post.label });
    const first = box.value;
    await userEvent.click(screen.getByRole("button", { name: supportCopy.post.shuffle }));
    expect(box.value).not.toBe(first);
  });
});

describe("the post's wordings and places", () => {
  it("every wording fits the strictest place, ends with the site's link, and makes no security claims", () => {
    const posts = allPosts();
    expect(posts.length).toBeGreaterThan(100);
    for (const p of posts) {
      expect(p.length, p).toBeLessThanOrEqual(280);
      expect(p.endsWith(PUBLIC_SITE), p).toBe(true);
      expect(p).not.toMatch(/\b(?:secure|security|encrypt\w*|unbreakable|guarantee\w*|relay|Worker|Home)\b/i);
    }
    expect(composePost(() => 0.5)).toContain(PUBLIC_SITE);
  });

  it("puts the text where each site's composer takes it, the link alone for link-only places, nothing for paste-only ones", () => {
    const text = `Hello there\n\nCome say hi: ${PUBLIC_SITE}`;
    for (const place of PLACES) {
      const url = placeUrl(place, text);
      if (place.kind === "paste") { expect(url).toBeNull(); continue; }
      const u = new URL(url ?? "");
      expect(u.protocol).toBe("https:");
      const values = [...u.searchParams.values()].join("\n");
      expect(values, place.id).toContain(PUBLIC_SITE);
      if (place.kind === "text") expect(values, place.id).toContain("Hello there");
      else expect(values).not.toContain("Hello there");
    }
    expect(withoutLink(text, PUBLIC_SITE)).toBe("Hello there\n\nCome say hi:");
    expect(PLACES.filter((p) => p.main).map((p) => p.id)).toEqual(["whatsapp", "facebook", "x", "threads"]);
  });

  it("words the section's own lines without full stops on titles and buttons", () => {
    for (const s of [supportCopy.heading, supportCopy.line, supportCopy.invite.title, supportCopy.invite.hint, supportCopy.post.title, supportCopy.post.hint, supportCopy.post.shuffle, supportCopy.post.share, supportCopy.post.copy, supportCopy.otherWays.title, supportCopy.otherWays.hint, supportCopy.money.title, supportCopy.money.hint]) {
      expect(s.endsWith("."), s).toBe(false);
    }
  });
});
