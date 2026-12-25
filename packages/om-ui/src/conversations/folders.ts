// Folders for chats and groups on this device (ADR-0386). Organizational view state only: a folder is a name and a list of chat
// ids. It changes no conversation, delivery, read or notification state, deleting it deletes no chat, and nothing is sent to anyone.
import type { ConversationId, ConversationSummary } from "@om/platform-api";

export interface ChatFolder {
  readonly id: string;
  readonly name: string;
  /** A chat may be in several folders. */
  readonly chats: readonly ConversationId[];
}

export const MAX_FOLDERS = 32;
export const MAX_FOLDER_NAME = 40;
export const MAX_FOLDER_CHATS = 4096;

/** The name as kept: trimmed and bounded. Empty means it cannot be used. */
export function folderName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_FOLDER_NAME).trim();
}

export function addFolder(folders: readonly ChatFolder[], id: string, name: string, chats: readonly ConversationId[] = []): readonly ChatFolder[] {
  const kept = folderName(name);
  if (kept === "" || folders.length >= MAX_FOLDERS) return folders;
  return [...folders, { id, name: kept, chats }];
}

export function renameFolder(folders: readonly ChatFolder[], id: string, name: string): readonly ChatFolder[] {
  const kept = folderName(name);
  return kept === "" ? folders : folders.map((f) => (f.id === id ? { ...f, name: kept } : f));
}

/** Removes the folder only; its chats stay where they are. */
export function removeFolder(folders: readonly ChatFolder[], id: string): readonly ChatFolder[] {
  return folders.filter((f) => f.id !== id);
}

export function setInFolder(folders: readonly ChatFolder[], id: string, chat: ConversationId, on: boolean): readonly ChatFolder[] {
  return folders.map((f) => {
    if (f.id !== id || f.chats.includes(chat) === on || (on && f.chats.length >= MAX_FOLDER_CHATS)) return f;
    return { ...f, chats: on ? [...f.chats, chat] : f.chats.filter((c) => c !== chat) };
  });
}

/** The rows of one folder, in the given order; without a folder, all of them. */
export function inFolder<R extends Pick<ConversationSummary, "id">>(rows: readonly R[], folder: ChatFolder | undefined): readonly R[] {
  if (folder === undefined) return rows;
  const wanted = new Set(folder.chats);
  return rows.filter((r) => wanted.has(r.id));
}
