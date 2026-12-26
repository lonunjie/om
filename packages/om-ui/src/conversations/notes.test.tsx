// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { MAX_NOTE_CHARS, NotesScreen, readNotes, type Note } from "./Notes";

afterEach(cleanup);

function Host({ onCopyText }: { readonly onCopyText?: (text: string) => Promise<boolean> }) {
  const [notes, setNotes] = useState<readonly Note[]>([]);
  const [draft, setDraft] = useState("");
  return <NotesScreen notes={notes} copy={testCopy} draft={draft} onDraftChange={setDraft} onBack={() => undefined}
    onAdd={(text) => { setNotes((n) => [...n, { id: String(n.length), at: 1, text }]); }} onRemove={(id) => { setNotes((n) => n.filter((x) => x.id !== id)); }}
    {...(onCopyText === undefined ? {} : { onCopyText })} />;
}

describe("notes to self (ADR-0397)", () => {
  it("keeps a typed note, says it stays on this device, and deletes only after a second press", () => {
    render(<Host />);
    expect(screen.getByText("Only on this device")).toBeTruthy();
    const input = screen.getByRole("textbox", { name: "Write a note" });
    fireEvent.change(input, { target: { value: "  milk  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("milk")).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Delete note: milk" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.getByText("milk")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete note: milk" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.queryByText("milk")).toBeNull();
  });

  it("drops anything malformed from a stored list", () => {
    const good = { id: "a", at: 1, text: "x" };
    expect(readNotes([good, good, null, { id: "", at: 1, text: "x" }, { id: "b", at: -1, text: "x" }, { id: "c", at: 1, text: "" }, { id: "d", at: 1, text: "y".repeat(MAX_NOTE_CHARS + 1) }])).toEqual([good]);
    expect(readNotes({})).toEqual([]);
  });
});
