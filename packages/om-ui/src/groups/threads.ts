// SPDX-License-Identifier: MPL-2.0
// Reply threads under a group message (ADR-0426). Which thread is open is a view choice on this screen only, like the
// open topic: never saved and never sent. The timeline and the box to write in are placed apart, so both read it here.
import { useSyncExternalStore } from "react";
import type { GroupId, GroupMessageView } from "@om/platform-api";
import type { ConversationServices } from "../conversations/services";

const opened = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const keyOf = (services: ConversationServices, groupId: GroupId): string => `${services.ctx.profileId}:${groupId}`;

export function openThread(services: ConversationServices, groupId: GroupId, rootId: string | null): void {
  const key = keyOf(services, groupId);
  if ((opened.get(key) ?? null) === rootId) return;
  if (rootId === null) opened.delete(key);
  else opened.set(key, rootId);
  for (const l of listeners) l();
}

export function useThread(services: ConversationServices, groupId: GroupId): string | null {
  const key = keyOf(services, groupId);
  return useSyncExternalStore(subscribe, () => opened.get(key) ?? null, () => null);
}

/**
 * The thread each message is in: its first message's id, for every message whose first message is here. A thread whose
 * first message is gone (deleted, or from before this person joined) has none, so its replies show in the group.
 */
export function threadsOf(messages: readonly GroupMessageView[]): ReadonlyMap<string, string> {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const found = new Map<string, string>();
  for (const m of messages) {
    let root = m.threadRootId === undefined ? undefined : byId.get(m.threadRootId);
    // A thread is one level: a message another app rooted inside a thread joins that thread.
    const above = root?.threadRootId === undefined ? undefined : byId.get(root.threadRootId);
    if (above !== undefined && above.threadRootId === undefined) root = above;
    if (root !== undefined && root.id !== m.id) found.set(m.id, root.id);
  }
  return found;
}
