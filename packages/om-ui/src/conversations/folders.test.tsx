// @vitest-environment jsdom
// Folders for chats (ADR-0386): the rules, and the choices and sheets by keyboard.
import { asConversationId } from "@om/platform-api";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { addFolder, folderName, inFolder, MAX_FOLDERS, removeFolder, renameFolder, setInFolder, type ChatFolder } from "./folders";
import { ChatFoldersSheet, EditFoldersSheet, FolderBar } from "./Folders";

afterEach(cleanup);

const ann = asConversationId("ann");
const bob = asConversationId("bob");
const copy = testCopy.folders;

describe("folders (ADR-0386)", () => {
  it("keeps a chat in several folders and deleting a folder leaves the rows", () => {
    let folders = addFolder(addFolder([], "w", "  Work  "), "h", "Home", [ann]);
    folders = setInFolder(setInFolder(folders, "w", ann, true), "w", ann, true);
    expect(folders.map((f) => [f.name, f.chats])).toEqual([["Work", [ann]], ["Home", [ann]]]);
    const rows = [{ id: ann }, { id: bob }];
    expect(inFolder(rows, folders[0])).toEqual([{ id: ann }]);
    expect(inFolder(rows, undefined)).toBe(rows);
    expect(setInFolder(folders, "w", ann, false)[0]?.chats).toEqual([]);
    expect(renameFolder(folders, "w", "Team")[0]?.name).toBe("Team");
    expect(renameFolder(folders, "w", "   ")).toBe(folders);
    expect(removeFolder(folders, "w").map((f) => f.id)).toEqual(["h"]);
    expect(folderName("x".repeat(99))).toHaveLength(40);
    const full = Array.from({ length: MAX_FOLDERS }, (_, i) => ({ id: String(i), name: "n", chats: [] }));
    expect(addFolder(full, "more", "More")).toBe(full);
  });

  it("draws no folder choices until there is a folder", async () => {
    const onSelect = vi.fn();
    const { container, rerender } = render(<FolderBar folders={[]} selectedId={null} onSelect={onSelect} onEdit={() => undefined} copy={copy} />);
    expect(container.firstChild).toBeNull();
    rerender(<FolderBar folders={[{ id: "w", name: "Work", chats: [] }]} selectedId={null} onSelect={onSelect} onEdit={() => undefined} copy={copy} />);
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.setup().click(screen.getByRole("button", { name: "Work" }));
    expect(onSelect).toHaveBeenCalledWith("w");
  });

  it("creates, fills, renames and deletes a folder from the sheets by keyboard", async () => {
    let now: readonly ChatFolder[] = [];
    function Host({ chat }: { readonly chat: boolean }) {
      const [folders, set] = useState<readonly ChatFolder[]>(now);
      const change = (next: readonly ChatFolder[]): void => { now = next; set(next); };
      return chat ? <ChatFoldersSheet folders={folders} chat={ann} name="Ann" copy={copy} onChange={change} onClose={() => undefined} />
        : <EditFoldersSheet folders={folders} copy={copy} onChange={change} onClose={() => undefined} />;
    }
    const user = userEvent.setup();
    const first = render(<Host chat />);
    await user.type(screen.getByRole("textbox", { name: "New folder name" }), "Work{Enter}");
    expect(now.map((f) => [f.name, f.chats])).toEqual([["Work", [ann]]]);
    await user.click(screen.getByRole("checkbox", { name: "Work" }));
    expect(now[0]?.chats).toEqual([]);
    first.unmount();
    render(<Host chat={false} />);
    const name = screen.getByRole("textbox", { name: "Name of Work" });
    await user.clear(name);
    await user.type(name, "Team{Enter}");
    expect(now[0]?.name).toBe("Team");
    await user.click(screen.getByRole("button", { name: "Delete Team" }));
    expect(now).toHaveLength(1); // asked first
    await user.click(screen.getByRole("button", { name: "Delete folder" }));
    expect(now).toEqual([]);
  });
});
