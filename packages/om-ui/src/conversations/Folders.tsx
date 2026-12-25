import { useState, type SyntheticEvent } from "react";
import type { ConversationId } from "@om/platform-api";
import { Sheet } from "../shell/layout/Sheet";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import { InfoMore } from "../shell/primitives/InfoMore";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import { addFolder, folderName, MAX_FOLDER_NAME, MAX_FOLDERS, removeFolder, renameFolder, setInFolder, type ChatFolder } from "./folders";

type FolderCopy = ConversationCopy["folders"];

/** Switches the chat list between all chats and one folder. Draws nothing until there is a folder. */
export function FolderBar({ folders, selectedId, onSelect, onEdit, copy }: {
  readonly folders: readonly ChatFolder[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly onEdit: () => void;
  readonly copy: FolderCopy;
}) {
  if (folders.length === 0) return null;
  const choice = (id: string | null, name: string) => (
    <Button key={id ?? ""} variant="quiet" className="om-folders__choice" aria-pressed={selectedId === id} onClick={() => { onSelect(id); }}><bdi>{name}</bdi></Button>
  );
  return (
    <div className="om-folders">
      <div role="group" aria-label={copy.label} className="om-folders__bar">
        {choice(null, copy.all)}
        {folders.map((f) => choice(f.id, f.name))}
      </div>
      <IconButton label={copy.edit} icon={<Icon name="edit" />} onClick={onEdit} />
    </div>
  );
}

function NewFolder({ folders, copy, onAdd }: { readonly folders: readonly ChatFolder[]; readonly copy: FolderCopy; readonly onAdd: (name: string) => void }) {
  const [name, setName] = useState("");
  if (folders.length >= MAX_FOLDERS) return null;
  const submit = (e: SyntheticEvent): void => {
    e.preventDefault();
    if (folderName(name) === "") return;
    onAdd(name);
    setName("");
  };
  return (
    <form className="om-folders__form" onSubmit={submit}>
      <input className="om-folders__input" aria-label={copy.newName} placeholder={copy.newName} maxLength={MAX_FOLDER_NAME} value={name} onChange={(e) => { setName(e.target.value); }} />
      <Button type="submit" disabled={folderName(name) === ""}>{copy.create}</Button>
    </form>
  );
}

/** The folders one chat is in. A new folder made here starts with the chat in it. */
export function ChatFoldersSheet({ folders, chat, name, copy, onChange, onClose }: {
  readonly folders: readonly ChatFolder[];
  readonly chat: ConversationId;
  readonly name: string;
  readonly copy: FolderCopy;
  readonly onChange: (next: readonly ChatFolder[]) => void;
  readonly onClose: () => void;
}) {
  return (
    <Sheet title={copy.chatTitle(name)} closeLabel={copy.close} onClose={onClose}>
      <div className="om-folders__sheet">
        <InfoMore line={copy.line} more={copy.more} label={copy.moreLabel} />
        {folders.length === 0 ? null : (
          <ul className="om-folders__list">
            {folders.map((f) => (
              <li key={f.id}>
                <label className="om-folders__check">
                  <input type="checkbox" checked={f.chats.includes(chat)} onChange={(e) => { onChange(setInFolder(folders, f.id, chat, e.target.checked)); }} />
                  <bdi>{f.name}</bdi>
                </label>
              </li>
            ))}
          </ul>
        )}
        <NewFolder folders={folders} copy={copy} onAdd={(n) => { onChange(addFolder(folders, crypto.randomUUID(), n, [chat])); }} />
      </div>
    </Sheet>
  );
}

/** A button that goes away with its press leaves the keyboard on the sheet, not nowhere. */
const focusSheet = (from: Element): void => { from.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true }); };

function FolderRow({ folder, copy, onRename, onRemove }: { readonly folder: ChatFolder; readonly copy: FolderCopy; readonly onRename: (name: string) => void; readonly onRemove: () => void }) {
  const [name, setName] = useState(folder.name);
  const [asking, setAsking] = useState(false);
  const next = folderName(name);
  return (
    <li className="om-folders__item">
      <form className="om-folders__form" onSubmit={(e) => { e.preventDefault(); if (next === "") return; onRename(next); setName(next); e.currentTarget.querySelector("input")?.focus(); }}>
        <input className="om-folders__input" aria-label={copy.nameOf(folder.name)} maxLength={MAX_FOLDER_NAME} value={name} onChange={(e) => { setName(e.target.value); }} />
        {next === "" || next === folder.name ? null : <Button type="submit">{copy.rename}</Button>}
        <IconButton label={copy.remove(folder.name)} icon={<Icon name="trash" />} aria-expanded={asking} onClick={() => { setAsking((v) => !v); }} />
      </form>
      {!asking ? null : (
        <div className="om-folders__confirm">
          <Text as="p" size="sm">{copy.removeAsk(folder.name)}</Text>
          <Button variant="quiet" onClick={(e) => { focusSheet(e.currentTarget); setAsking(false); }}>{copy.keep}</Button>
          <Button variant="danger" onClick={(e) => { focusSheet(e.currentTarget); onRemove(); }}>{copy.removeConfirm}</Button>
        </div>
      )}
    </li>
  );
}

/** Create, rename and delete folders. */
export function EditFoldersSheet({ folders, copy, onChange, onClose }: {
  readonly folders: readonly ChatFolder[];
  readonly copy: FolderCopy;
  readonly onChange: (next: readonly ChatFolder[]) => void;
  readonly onClose: () => void;
}) {
  return (
    <Sheet title={copy.title} closeLabel={copy.close} onClose={onClose}>
      <div className="om-folders__sheet">
        <InfoMore line={copy.line} more={copy.more} label={copy.moreLabel} />
        {folders.length === 0 ? null : (
          <ul className="om-folders__list">
            {folders.map((f) => <FolderRow key={f.id} folder={f} copy={copy} onRename={(n) => { onChange(renameFolder(folders, f.id, n)); }} onRemove={() => { onChange(removeFolder(folders, f.id)); }} />)}
          </ul>
        )}
        <NewFolder folders={folders} copy={copy} onAdd={(n) => { onChange(addFolder(folders, crypto.randomUUID(), n)); }} />
      </div>
    </Sheet>
  );
}
