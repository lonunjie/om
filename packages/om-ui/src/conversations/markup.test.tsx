// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { formatShortcut, parseMarkup, plainOf, wrapSelection } from "./markup";
import { textWithMentions } from "./mentions";
import { RichText } from "./richtext";

afterEach(cleanup);

describe("typed formatting", () => {
  // The same cases as Core's `markup` tests: the two must read alike.
  it("pairs markers only around words", () => {
    const p = parseMarkup("a *bold* and _it_ ~no~");
    expect(p.plain).toBe("a bold and it no");
    expect(p.styles.map((s) => [s.start, s.end, s.mark])).toEqual(expect.arrayContaining([[2, 6, "strong"], [11, 13, "emphasis"], [14, 16, "strikethrough"]]));
    for (const plain of ["2*3*4", "snake_case_name", "** and __", "* not this *", "one *\ntwo*", "see https://example.org/_a_ now", "www.a.org/*x*", "a ~ b"]) expect(plainOf(plain)).toBe(plain);
    expect(plainOf("*_both_* (*x*) _https://a.org_")).toBe("both (x) https://a.org");
    expect(plainOf("*a _b* c_")).toBe("a _b c_");
    expect(parseMarkup("@_x_ hi", [[0, 4]]).plain).toBe("@_x_ hi");
  });

  it("shows marks and a mention inside them, never the markers", () => {
    const { container } = render(<RichText doc={textWithMentions("*hi @Bob* _now_", [{ start: 4, end: 8, account: "a" }])} copy={testCopy.richText} />);
    expect([...container.querySelectorAll("strong")].map((e) => e.textContent).join("")).toBe("hi @Bob");
    expect(container.querySelector("em")?.textContent).toBe("now");
    expect(container.textContent).toBe("hi @Bob now");
  });

  it("reads underline, spoiler, code, quotes and code blocks", () => {
    const p = parseMarkup("__u__ ||s *b*|| `a*b* _c_`");
    expect(p.plain).toBe("u s b a*b* _c_");
    expect(p.styles.map((s) => [s.start, s.end, s.mark])).toEqual(expect.arrayContaining([[0, 1, "underline"], [2, 5, "spoiler"], [4, 5, "strong"], [6, 14, "code"]]));
    const q = parseMarkup("hi\n> one *two*\n> three\n```rust\nlet a = *b*;\n\n```\nbye");
    expect(q.plain).toBe("hi\none two\nthree\nlet a = *b*;\n\nbye");
    expect(q.blocks.map((b) => b.kind)).toEqual(["paragraph", "quote", "code", "paragraph"]);
    for (const plain of ["a || b", "x||y||", "___three___", "> ", "```", "```\nnot closed", "```\n\n```"]) expect(parseMarkup(plain).plain).toBe(plain);
    expect(plainOf("it ||was *him*|| all along")).toBe("it \u2022\u2022\u2022 all along");
  });

  it("keeps hidden words covered until asked, and shows quotes and code", () => {
    const { container } = render(<RichText doc={textWithMentions("> q\nit was ||the *butler*||\n```\n*x* https://example.org\n```", [])} copy={testCopy.richText} />);
    expect(container.querySelector("blockquote")?.textContent).toBe("q");
    expect(container.querySelector("pre code")?.textContent).toBe("*x* https://example.org");
    expect(container.querySelector("pre a")).toBeNull();
    const hidden = screen.getByRole("button", { name: testCopy.richText.showHidden });
    expect(hidden.querySelector("[aria-hidden=true]")?.textContent).toBe("the butler");
    fireEvent.click(hidden);
    expect(screen.queryByRole("button", { name: testCopy.richText.showHidden })).toBeNull();
    expect(container.querySelector(".om-richtext__spoiler strong")?.textContent).toBe("butler");
  });

  it("puts the markers around the selected words from the keyboard", () => {
    expect(wrapSelection("say it now", 4, 7, "*")).toEqual({ text: "say *it* now", from: 5, to: 7 });
    expect(wrapSelection("say it", 3, 3, "_")).toBeNull();
    function Box() {
      const [text, setText] = useState("very good");
      return <textarea aria-label="box" value={text} onChange={(e) => { setText(e.target.value); }} onKeyDown={(e) => { formatShortcut(e, setText); }} />;
    }
    render(<Box />);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "box" });
    box.setSelectionRange(5, 9);
    fireEvent.keyDown(box, { key: "b", ctrlKey: true });
    expect(box.value).toBe("very *good*");
    box.setSelectionRange(0, 4);
    fireEvent.keyDown(box, { key: "i", metaKey: true });
    expect(box.value).toBe("_very_ *good*");
    box.setSelectionRange(1, 5);
    fireEvent.keyDown(box, { key: "p", ctrlKey: true, shiftKey: true });
    expect(box.value).toBe("_||very||_ *good*");
  });
});
