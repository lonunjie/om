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
  });
});
