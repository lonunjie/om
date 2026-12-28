// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { textWithMentions } from "./mentions";
import { continueList, withoutEmptyItem } from "./markup";
import { RichText } from "./richtext";
import { testCopy } from "./__fixtures__/copy";

const Box = ({ start }: { start: string }): React.ReactNode => {
  const [value, setValue] = useState(start);
  return <textarea aria-label="box" value={value} onChange={(e) => { setValue(e.target.value); }} onKeyDown={(e) => { if (e.key === "Enter") continueList(e, setValue); }} />;
};

const enter = (start: string): string => {
  const view = render(<Box start={start} />);
  const box = view.getByLabelText("box") as HTMLTextAreaElement;
  box.setSelectionRange(start.length, start.length);
  fireEvent.keyDown(box, { key: "Enter" });
  const value = box.value;
  // The caret is where the next letter goes, at once.
  expect(box.selectionStart).toBe(value === start ? start.length : value.length);
  view.unmount();
  return value;
};

describe("lists while writing", () => {
  it("shows the lines Core names as a list, without their markers", () => {
    const doc = textWithMentions("Shopping:\n- *eggs*\n  - brown\n- milk\n3. tea", [], undefined, [
      { line: 1, lines: 1, depth: 0 }, { line: 2, lines: 1, depth: 1 }, { line: 3, lines: 1, depth: 0 }, { line: 4, lines: 1, depth: 0, ordinal: 3 },
    ]);
    const view = render(<RichText doc={doc} copy={testCopy.richText} />);
    const lists = view.container.querySelectorAll("ul, ol");
    expect([...lists].map((l) => l.tagName)).toEqual(["UL", "UL", "OL"]);
    expect([...view.container.querySelectorAll("li")].map((li) => li.firstChild?.textContent)).toEqual(["eggs", "brown", "milk", "tea"]);
    expect(view.container.querySelector("li strong")?.textContent).toBe("eggs");
    expect(view.container.querySelector("ol li")?.getAttribute("value")).toBe("3");
    expect(view.container.querySelector("p")?.textContent).toBe("Shopping:");
  });

  it("keeps a mention inside its item", () => {
    const doc = textWithMentions("- ask @Ana", [{ start: 6, end: 10, account: "a" }], undefined, [{ line: 0, lines: 1, depth: 0 }]);
    const view = render(<RichText doc={doc} copy={testCopy.richText} />);
    expect(view.container.querySelector("li .om-richtext__mention")?.textContent).toBe("@Ana");
  });

  it("starts the next item on Enter, and ends the list on an empty one", () => {
    expect(enter("- eggs")).toBe("- eggs\n- ");
    expect(enter("  9. eggs")).toBe("  9. eggs\n  10. ");
    expect(enter("- eggs\n- ")).toBe("- eggs\n");
    expect(enter("eggs")).toBe("eggs");
  });

  it("does not send the empty item Enter left", () => {
    expect(withoutEmptyItem("- eggs\n- ")).toBe("- eggs");
    expect(withoutEmptyItem("1. eggs\n2.")).toBe("1. eggs");
    expect(withoutEmptyItem("well\n-")).toBe("well\n-");
  });
});
