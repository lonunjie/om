// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
// Keyboard and screen-reader focus: an action that removes or switches off the control just used must leave focus somewhere useful.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { DeleteConfirm, EditForm, ReactionControl } from "./chatContext";
import { RecordingBar, StagedTray, type StagedItem } from "./staging";

afterEach(cleanup);

function Deleting() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => { setOpen(true); }}>trash</button>
      {open ? <DeleteConfirm copy={testCopy.change} onForMe={() => undefined} onCancel={() => { setOpen(false); }} /> : null}
    </>
  );
}

function Deleted() {
  const [open, setOpen] = useState(true);
  return (
    <ul>
      <li aria-label="message">{open ? <DeleteConfirm copy={testCopy.change} onForMe={() => undefined} onForEveryone={() => { setOpen(false); }} onCancel={() => undefined} /> : "Message deleted"}</li>
    </ul>
  );
}

function Editing() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => { setOpen(true); }}>pencil</button>
      {open ? <EditForm copy={testCopy.change} text="hi" onChange={() => undefined} onSave={() => undefined} onCancel={() => { setOpen(false); }} /> : null}
    </>
  );
}

function Reacting() {
  const [open, setOpen] = useState(false);
  return <ReactionControl copy={testCopy.react} gist="hi" open={open} onToggle={() => { setOpen((v) => !v); }} onClose={() => { setOpen(false); }} onPick={() => { setOpen(false); }} isMine={() => false} />;
}

function Recording() {
  const [on, setOn] = useState(false);
  return (
    <form>
      <RecordingBar recording={on ? { status: "on", startedAt: 0, rec: { stop: () => Promise.reject(new Error("unused")), cancel: () => undefined } } : null} elapsed={0} att={testCopy.attachments} onStop={() => undefined} onDiscard={() => { setOn(false); }} />
      <button type="button" className="om-composer__send" disabled={on} onClick={() => { setOn(true); }}>mic</button>
    </form>
  );
}

function Tray() {
  const [items, setItems] = useState<readonly StagedItem[]>(["a", "b"].map((id) => ({ id, kind: "file" as const, name: `${id}.txt`, mediaType: "text/plain", size: 1, bytes: new Uint8Array(1) })));
  return (
    <form>
      <StagedTray items={items} att={testCopy.attachments} disabled={false} onRemove={(id) => { setItems(items.filter((i) => i.id !== id)); }} onQuality={() => undefined} />
      <textarea className="om-composer__input" aria-label="box" />
    </form>
  );
}

describe("focus after an action", () => {
  it("stays on the message once it is deleted for everyone", async () => {
    render(<Deleted />);
    await userEvent.setup().click(screen.getByRole("button", { name: testCopy.change.deleteConfirm }));
    expect(document.activeElement).toBe(screen.getByRole("listitem", { name: "message" }));
  });

  it("goes to Cancel on a delete question, and back to the button that asked", async () => {
    render(<Deleting />);
    await userEvent.click(screen.getByRole("button", { name: "trash" }));
    expect(screen.getByRole("group", { name: testCopy.change.deleteTitle })).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: testCopy.change.cancel }));
    await userEvent.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "trash" }));
  });

  it("goes into an edit box, and back when it is left with Escape", async () => {
    render(<Editing />);
    await userEvent.click(screen.getByRole("button", { name: "pencil" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: testCopy.change.editLabel }));
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "pencil" }));
  });

  it("returns to React after a reaction is chosen", async () => {
    render(<Reacting />);
    const toggle = screen.getByRole("button", { name: `${testCopy.react.action}: hi` });
    await userEvent.click(toggle);
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => { expect(document.activeElement).toBe(toggle); });
  });

  it("moves to Stop while recording, and to the composer button afterwards", async () => {
    render(<Recording />);
    await userEvent.click(screen.getByRole("button", { name: "mic" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: testCopy.attachments.voice.stop }));
    await userEvent.click(screen.getByRole("button", { name: testCopy.attachments.voice.discard }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "mic" }));
  });

  it("goes to the next file, then the box, as files are removed", async () => {
    render(<Tray />);
    await userEvent.click(screen.getByRole("button", { name: testCopy.attachments.removeStaged("a.txt") }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: testCopy.attachments.removeStaged("b.txt") }));
    await userEvent.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "box" }));
  });
});
