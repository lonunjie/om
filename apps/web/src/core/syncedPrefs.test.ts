import { afterEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, type ConversationId, type CoreIntent, type ProfileExecutionContext, type SyncedEntry } from "@om/platform-api";
import { createSyncedPrefs, DRAFT_AFTER_MS, type SyncedPrefs } from "./syncedPrefs";
import type { DraftSync } from "./Shell";
import { DEFAULT_DISPLAY, type DisplayPrefs } from "./displayPrefs";

const ann = asConversationId("ann");
const ctx = {} as ProfileExecutionContext;

function setup(entries: SyncedEntry[] = []) {
  const sent: CoreIntent[] = [];
  const saved: [string, ...unknown[]][] = [];
  let versions: ReadonlyMap<string, string> = new Map();
  let display: DisplayPrefs = DEFAULT_DISPLAY;
  const log = (name: string) => (...args: unknown[]): void => { saved.push([name, ...args]); };
  const base: DraftSync = {
    load: () => Promise.resolve(new Map()),
    save: log("draft"),
    saveMuted: log("mute"),
    savePinned: log("pin"),
    loadArchived: () => Promise.resolve(new Map([[ann, 5]])),
    saveArchived: log("archive"),
    saveStarred: log("star"),
    loadFolders: () => Promise.resolve([]),
    saveFolders: log("folders"),
  };
  const synced: SyncedPrefs = createSyncedPrefs({
    base, ctx,
    versions: { load: () => Promise.resolve(versions), save: (v) => { versions = v; } },
    client: {
      dispatch: (intent) => { sent.push(intent); return Promise.resolve({ operationId: asOperationId("x"), profileId: "p" as never }); },
      query: (() => Promise.resolve({ entries })) as never,
      subscribe: () => () => undefined,
    },
    display: { get: () => display, set: (next) => { display = next; } },
    localDrafts: new Set(["notes-to-self"]),
  });
  const changes = () => sent.flatMap((i) => (i.kind === "SetSynced" ? i.changes : []));
  const settled = () => new Promise<void>((done) => { setTimeout(done, 0); });
  return { synced, saved, changes, settled, display: () => display };
}

const entry = (key: SyncedEntry["key"], value: string | null, version = "a:1"): SyncedEntry => ({ key, value, version });

afterEach(() => { vi.useRealTimers(); });

describe("what follows the person (ADR-0428)", () => {
  it("writes a draft once typing pauses, a send at once, and never the notes to self", async () => {
    vi.useFakeTimers();
    const s = setup();
    s.synced.sync.save(ann, "H");
    s.synced.sync.save(ann, "Hi");
    s.synced.sync.save(asConversationId("notes-to-self"), "mine");
    await vi.advanceTimersByTimeAsync(DRAFT_AFTER_MS - 1);
    expect(s.changes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.changes()).toEqual([{ key: { kind: "draft", conversationId: ann }, value: "Hi" }]);
    s.synced.sync.save(ann, "");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.changes().at(-1)).toEqual({ key: { kind: "draft", conversationId: ann }, value: null });
  });

  it("tells the other devices what the person did, not what the list did by itself", async () => {
    const s = setup();
    s.synced.sync.saveMuted?.(ann, 99);
    s.synced.sync.savePinned?.(ann, false);
    s.synced.sync.saveStarred?.("ann\nm1", true);
    s.synced.sync.saveArchived?.(ann, 5);
    s.synced.sync.saveArchived?.(ann, null, true);
    s.synced.sync.saveFolders?.([{ id: "f1", name: "Family", chats: [ann] }]);
    s.synced.sync.saveFolders?.([]);
    s.synced.lookChanged(DEFAULT_DISPLAY, { ...DEFAULT_DISPLAY, appearance: "dark", textSize: "large" });
    await s.settled();
    expect(s.changes().map((c) => [c.key.kind, c.value])).toEqual([
      ["mute", "99"], ["pin", null], ["star", "1"], ["archive", "1"],
      ["folder", "Family"], ["folderChat", "1"], ["folder", null], ["folderChat", null],
      ["look", "dark"],
    ]);
  });

  it("takes what another device changed, once, folders before their chats", async () => {
    const soon = String(Date.now() + 60_000);
    const s = setup([
      entry({ kind: "folderChat", folderId: "f1", conversationId: ann }, "1"),
      entry({ kind: "folder", folderId: "f1" }, "Family"),
      entry({ kind: "mute", conversationId: ann }, soon),
      entry({ kind: "archive", conversationId: ann }, "-1"),
      entry({ kind: "star", conversationId: ann, messageId: "m1" }, null),
      entry({ kind: "draft", conversationId: ann }, "from the laptop"),
      entry({ kind: "look", name: "wallpaper" }, "dots"),
    ]);
    const heard: ReadonlyMap<ConversationId, string>[] = [];
    s.synced.sync.onRemote?.((drafts) => heard.push(drafts));
    await s.synced.pull();
    await s.synced.pull();
    expect(heard).toEqual([new Map([[ann, "from the laptop"]])]);
    expect(s.saved).toContainEqual(["folders", [{ id: "f1", name: "Family", chats: [ann] }]]);
    expect(s.saved).toContainEqual(["mute", ann, Number(soon)]);
    expect(s.saved).toContainEqual(["star", "ann\nm1", false]);
    // An archive made before any message keeps the mark this device already had.
    expect(s.saved.filter(([name]) => name === "archive")).toEqual([]);
    expect(s.display().wallpaper).toBe("dots");
    expect(s.synced.fromElsewhere("ann")).toBe(true);
    s.synced.sync.save(ann, "from the laptop, and here");
    expect(s.synced.fromElsewhere("ann")).toBe(false);
  });

  it("does not write over words being typed; a later write hands back what it had seen", async () => {
    vi.useFakeTimers();
    const s = setup([entry({ kind: "draft", conversationId: ann }, "theirs", "b:4")]);
    s.synced.sync.save(ann, "mine");
    await s.synced.pull();
    expect(s.saved).toEqual([["draft", ann, "mine"]]);
    await vi.advanceTimersByTimeAsync(DRAFT_AFTER_MS);
    expect(s.changes()).toEqual([{ key: { kind: "draft", conversationId: ann }, value: "mine" }]);
    await s.synced.pull();
    s.synced.sync.save(ann, "");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.changes().at(-1)).toEqual({ key: { kind: "draft", conversationId: ann }, value: null, base: "b:4" });
  });
});
