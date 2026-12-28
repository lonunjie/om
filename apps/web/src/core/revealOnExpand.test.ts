// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { revealOnExpand } from "./revealOnExpand";

const nextFrame = (): Promise<void> => new Promise((resolve) => { requestAnimationFrame(() => { resolve(); }); });

describe("revealOnExpand", () => {
  let off: () => void = () => undefined;
  afterEach(() => { off(); document.body.replaceChildren(); delete document.documentElement.dataset["motion"]; });

  it("scrolls an opened disclosure into view, only as far as needed, and leaves a closed one and a menu alone", async () => {
    document.body.innerHTML = '<details><summary>More</summary><p>Hidden</p></details><button aria-haspopup="menu" aria-expanded="true">Menu</button>';
    const details = document.querySelector("details") as HTMLDetailsElement;
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    document.documentElement.dataset["motion"] = "reduced";
    off = revealOnExpand();
    document.querySelector("summary")?.click();
    await nextFrame();
    expect(details.open).toBe(true);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest", behavior: "auto" });
    scroll.mockClear();
    document.querySelector("summary")?.click();
    document.querySelector("button")?.click();
    await nextFrame();
    expect(scroll).not.toHaveBeenCalled();
  });
});
