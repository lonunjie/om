import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationId, EncryptedKv, ProfileId } from "@om/platform-api";
import { MUTE_ALWAYS } from "@om/ui";
import { createDraftStore, flushOnLeave, readArchived, readFlagged, readFolders, reloadKeepingDrafts, readMuted, readScheduled } from "./draftStore";

const alice = "p-alice" as ProfileId;
const bob = "p-bob" as ProfileId;
const chat = (n: string): ConversationId => n as ConversationId;

/** An in-memory EncryptedKv; `locked` makes every call fail like a vault that has been locked. */
function fakeKv() {
  const data = new Map<string, Uint8Array>();
  const state = { locked: false };
  const kv: EncryptedKv = {
    put: (k, v) => { if (state.locked) return Promise.resolve({ ok: false, reason: "locked" }); data.set(k, v); return Promise.resolve({ ok: true }); },
    get: (k) => Promise.resolve(state.locked ? { ok: false, reason: "locked" } : { ok: true, value: data.get(k) }),
    delete: (k) => { if (state.locked) return Promise.resolve({ ok: false, reason: "locked" }); data.delete(k); return Promise.resolve({ ok: true }); },
    list: () => Promise.resolve(state.locked ? { ok: false, reason: "locked" } : { ok: true, keys: [...data.keys()] }),
  };
  return { kv, data, state };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("draft store", () => {
  it("keeps notes to self sealed under their own key, restores them and clears the key when none are left (ADR-0397)", async () => {
    const { kv, data } = fakeKv();
    const note = { id: "n1", at: 5, text: "milk" };
    createDraftStore(() => kv).setNotes(alice, [note]);
    await vi.advanceTimersByTimeAsync(0);
    const second = createDraftStore(() => kv); // a reload
    expect(await second.loadNotes(alice)).toEqual([note]);
    second.setNotes(alice, []);
    await vi.advanceTimersByTimeAsync(0);
    expect([...data.keys()]).toEqual([]);
  });

  it("saves a draft shortly after typing stops, sealed under a key of its own, and restores it for a new session", async () => {
    const { kv, data } = fakeKv();
    const first = createDraftStore(() => kv);
    first.set(alice, chat("c1"), "see you at");
    first.set(alice, chat("c1"), "see you at six");
    expect(data.size).toBe(0);
    await vi.advanceTimersByTimeAsync(700);
    expect([...data.keys()]).toEqual(["ui/draft/c1"]);
    expect(new TextDecoder().decode(data.get("ui/draft/c1"))).toBe("see you at six");

    const second = createDraftStore(() => kv); // a reload
    expect((await second.load(alice)).get(chat("c1"))).toBe("see you at six");
  });

  it("what is typed while a save is still being written is saved too, so a reload does not lose it", async () => {
    const { kv, data } = fakeKv();
    let finish = (): void => undefined;
    const slow: EncryptedKv = { ...kv, put: (k, v) => new Promise((resolve) => { finish = () => { void kv.put(k, v).then(resolve); }; }) };
    const s = createDraftStore(() => slow);
    s.set(alice, chat("c1"), "see you");
    await vi.advanceTimersByTimeAsync(700); // the save has started
    s.set(alice, chat("c1"), "see you at six");
    finish();
    await vi.advanceTimersByTimeAsync(700);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(new TextDecoder().decode(data.get("ui/draft/c1"))).toBe("see you at six");
    expect(s.hasPending()).toBe(false);
  });

  it("what is typed while the saved draft is still being read is kept, not replaced by the saved one", async () => {
    const { kv, data } = fakeKv();
    data.set("ui/draft/c1", new TextEncoder().encode("old words"));
    let finish = (): void => undefined;
    const slow: EncryptedKv = { ...kv, get: (k) => new Promise((resolve) => { finish = () => { void kv.get(k).then(resolve); }; }) };
    const s = createDraftStore(() => slow);
    const loading = s.load(alice);
    await vi.advanceTimersByTimeAsync(0); // the read of the saved draft has started
    s.set(alice, chat("c1"), "new words");
    finish();
    expect((await loading).get(chat("c1"))).toBe("new words");
    await s.flush();
    expect(new TextDecoder().decode(data.get("ui/draft/c1"))).toBe("new words");
  });

  it("a send (empty text) removes the saved draft", async () => {
    const { kv, data } = fakeKv();
    const s = createDraftStore(() => kv);
    s.set(alice, chat("c1"), "hello");
    await s.flush();
    expect(data.size).toBe(1);
    s.set(alice, chat("c1"), "");
    await s.flush();
    expect(data.size).toBe(0);
    expect((await createDraftStore(() => kv).load(alice)).size).toBe(0);
  });

  it("flush before locking keeps the last keystrokes; forget drops them from memory; unlock brings them back", async () => {
    const { kv, state } = fakeKv();
    const s = createDraftStore(() => kv);
    s.set(alice, chat("c1"), "half a thought");
    await s.flush(); // what Lock now does before the vault locks
    state.locked = true;
    s.forget(alice);
    state.locked = false; // unlocked again
    expect((await s.load(alice)).get(chat("c1"))).toBe("half a thought");
  });

  it("text typed while the vault is locked stays pending and is written once it opens", async () => {
    const { kv, data, state } = fakeKv();
    const s = createDraftStore(() => kv);
    state.locked = true;
    s.set(alice, chat("c1"), "later");
    await s.flush();
    expect(data.size).toBe(0);
    state.locked = false;
    await s.flush();
    expect(new TextDecoder().decode(data.get("ui/draft/c1"))).toBe("later");
  });

  it("keeps identities apart and prefers what was typed since opening over what was saved", async () => {
    const a = fakeKv();
    const b = fakeKv();
    const s = createDraftStore((p) => (p === alice ? a.kv : b.kv));
    a.data.set("ui/draft/c1", new TextEncoder().encode("old"));
    a.data.set("core/not-a-draft", new Uint8Array([1]));
    s.set(alice, chat("c1"), "new");
    expect((await s.load(alice)).get(chat("c1"))).toBe("new");
    expect((await s.load(bob)).size).toBe(0);
    await s.flush();
    expect(b.data.size).toBe(0);
    expect(a.data.has("core/not-a-draft")).toBe(true);
  });

  it("ignores a stored value that is not text", async () => {
    const { kv, data } = fakeKv();
    data.set("ui/draft/c1", new Uint8Array([0xff, 0xfe, 0xfd]));
    expect((await createDraftStore(() => kv).load(alice)).size).toBe(0);
  });
});

describe("seen markers", () => {
  it("are saved under their own key, only move forward, and come back after a reload", async () => {
    const { kv, data } = fakeKv();
    const s = createDraftStore(() => kv);
    s.setSeen(alice, chat("c1"), 50);
    s.setSeen(alice, chat("c1"), 20); // older: ignored
    await s.flush();
    expect([...data.keys()]).toEqual(["ui/seen/c1"]);
    const again = createDraftStore(() => kv);
    expect((await again.loadSeen(alice)).get(chat("c1"))).toBe(50);
    expect((await again.load(alice)).size).toBe(0); // a marker is not a draft
  });

  it("keeps muted chats sealed under one key, written at once, and drops ended or malformed mutes (ADR-0311)", async () => {
    vi.setSystemTime(1_800_000_000_000);
    const { kv, data } = fakeKv();
    const first = createDraftStore(() => kv);
    expect((await first.loadMuted(alice)).size).toBe(0);
    first.setMuted(alice, chat("c1"), Date.now() + 60_000);
    first.setMuted(alice, chat("c2"), MUTE_ALWAYS);
    first.setMuted(alice, chat("c3"), Date.now() - 1); // already ended: not kept
    await vi.advanceTimersByTimeAsync(0);
    expect([...data.keys()]).toEqual(["ui/muted"]);
    const second = createDraftStore(() => kv);
    expect([...(await second.loadMuted(alice))]).toEqual([[chat("c1"), Date.now() + 60_000], [chat("c2"), MUTE_ALWAYS]]);
    vi.setSystemTime(Date.now() + 120_000);
    const third = createDraftStore(() => kv);
    expect([...(await third.loadMuted(alice))]).toEqual([[chat("c2"), MUTE_ALWAYS]]); // the 1-minute mute has ended
    third.setMuted(alice, chat("c2"), null);
    await vi.advanceTimersByTimeAsync(0);
    expect(data.size).toBe(0);
    expect([...readMuted({ a: 5, b: "x", c: 1.5, d: Number.MAX_VALUE, "": MUTE_ALWAYS, e: MUTE_ALWAYS }, 0)]).toEqual([["a", 5], ["e", MUTE_ALWAYS]]);
    expect(readMuted([1], 0).size).toBe(0);
    expect(readMuted(null, 0).size).toBe(0);
  });

  it("keeps archived chats sealed under one key, written at once, and drops malformed marks (ADR-0316)", async () => {
    const { kv, data } = fakeKv();
    const first = createDraftStore(() => kv);
    expect((await first.loadArchived(alice)).size).toBe(0);
    first.setArchived(alice, chat("c1"), 50);
    first.setArchived(alice, chat("c2"), -1);
    await vi.advanceTimersByTimeAsync(0);
    expect([...data.keys()]).toEqual(["ui/archived"]);
    const second = createDraftStore(() => kv);
    expect([...(await second.loadArchived(alice))]).toEqual([[chat("c1"), 50], [chat("c2"), -1]]);
    second.setArchived(alice, chat("c1"), null);
    second.setArchived(alice, chat("c2"), null);
    await vi.advanceTimersByTimeAsync(0);
    expect(data.size).toBe(0);
    expect([...readArchived({ a: 5, b: "x", c: 1.5, d: -2, "": 3, e: -1 })]).toEqual([["a", 5], ["e", -1]]);
    expect(readArchived([1]).size).toBe(0);
  });

  it("keeps pinned chats and chats marked unread sealed, written at once, and drops malformed ids (ADR-0384)", async () => {
    const { kv, data } = fakeKv();
    const first = createDraftStore(() => kv);
    expect((await first.loadPinned(alice)).size).toBe(0);
    first.setPinned(alice, chat("c1"), true);
    first.setUnread(alice, chat("c2"), true);
    await first.flush();
    expect([...data.keys()].sort()).toEqual(["ui/pinned", "ui/unread"]);
    const second = createDraftStore(() => kv);
    expect([...(await second.loadPinned(alice))]).toEqual(["c1"]);
    expect([...(await second.loadUnread(alice))]).toEqual(["c2"]);
    second.setPinned(alice, chat("c1"), false);
    second.setUnread(alice, chat("c2"), false);
    await second.flush();
    expect(data.size).toBe(0);
    expect(second.hasPending()).toBe(false);
    expect([...readFlagged(["a", 1, "", null, "x".repeat(257), "b"])]).toEqual(["a", "b"]);
    expect(readFlagged({ a: true }).size).toBe(0);
  });

  it("keeps folders sealed, written at once, and drops what is malformed (ADR-0386)", async () => {
    const { kv, data } = fakeKv();
    const first = createDraftStore(() => kv);
    expect(await first.loadFolders(alice)).toEqual([]);
    first.setFolders(alice, [{ id: "f1", name: "Work", chats: [chat("c1")] }]);
    await first.flush();
    expect([...data.keys()]).toEqual(["ui/folders"]);
    const second = createDraftStore(() => kv);
    expect(await second.loadFolders(alice)).toEqual([{ id: "f1", name: "Work", chats: ["c1"] }]);
    second.setFolders(alice, []);
    await second.flush();
    expect(data.size).toBe(0);
    expect(second.hasPending()).toBe(false);
    expect(readFolders([1, null, { id: "", name: "a" }, { id: "a", name: "  " }, { id: "b", name: "B", chats: [1, "c"] }, { id: "b", name: "again" }])).toEqual([{ id: "b", name: "B", chats: ["c"] }]);
    expect(readFolders({})).toEqual([]);
  });

  it("keeps a star as a pointer to the message, sealed and written at once (ADR-0385)", async () => {
    const { kv, data } = fakeKv();
    const first = createDraftStore(() => kv);
    first.setStarred(alice, "c1\nm1", true);
    await first.flush();
    expect([...data.keys()]).toEqual(["ui/starred"]);
    const second = createDraftStore(() => kv);
    expect([...(await second.loadStarred(alice))]).toEqual(["c1\nm1"]);
    second.setStarred(alice, "c1\nm1", false);
    await second.flush();
    expect(data.size).toBe(0);
  });

  it("keeps a queued message's files sealed beside the queue, and deletes them when the message leaves it (ADR-0423)", async () => {
    const { kv, data } = fakeKv();
    const first = createDraftStore(() => kv);
    const item = { id: "s1", conversationId: chat("c1"), text: "", dueAt: 1_800_000_000_000, createdAt: 1, files: [{ kind: "file" as const, name: "a.pdf", mediaType: "application/pdf", size: 3 }] };
    expect(await first.saveScheduledFiles(alice, "s1", [new Uint8Array([1, 2, 3])])).toBe(true);
    first.setScheduled(alice, [item]);
    await vi.advanceTimersByTimeAsync(0);
    const second = createDraftStore(() => kv);
    expect(await second.loadScheduled(alice)).toEqual([item]);
    expect(await second.loadScheduledFiles(alice, "s1", 1)).toEqual([new Uint8Array([1, 2, 3])]);
    second.setScheduled(alice, []);
    await second.flush();
    expect([...data.keys()]).toEqual([]);
    // bytes whose message never made it into the queue are deleted at the next start
    await second.saveScheduledFiles(alice, "s2", [new Uint8Array([4])]);
    await createDraftStore(() => kv).loadScheduled(alice);
    expect([...data.keys()]).toEqual([]);
    expect(readScheduled([{ ...item, files: [{ kind: "script", name: "x", mediaType: "a/b", size: 1 }] }])[0]?.files).toBeUndefined();
  });

  it("keeps the scheduled queue sealed under its own key, restores it for a new session, and drops a malformed entry", async () => {
    const { kv, data } = fakeKv();
    const first = createDraftStore(() => kv);
    const item = { id: "s1", conversationId: chat("c1"), text: "happy birthday", dueAt: 1_800_000_000_000, createdAt: 1_790_000_000_000 };
    first.setScheduled(alice, [item]);
    await vi.advanceTimersByTimeAsync(0);
    expect([...data.keys()]).toEqual(["ui/scheduled"]);
    const second = createDraftStore(() => kv);
    expect(await second.loadScheduled(alice)).toEqual([item]);
    expect(await second.loadScheduled(bob)).toEqual([item]); // the store is per kv here; per-profile separation is the kv's (one vault per identity)
    expect(readScheduled([item, { id: 1 }, null, "x", { ...item, id: "s2", dueAt: Number.NaN }, { ...item, id: "x".repeat(65) }])).toEqual([item]);
    // a group topic and the people named are held too (ADR-0418); one bad range drops the names, never the words
    const named = { ...item, replyTo: "m1", topicId: "t1", mentions: [{ start: 0, end: 2, account: "ab" }] };
    expect(readScheduled([named])).toEqual([named]);
    expect(readScheduled([{ ...item, replyTo: "no spaces allowed", topicId: 7, mentions: [{ start: 0, end: 2, account: "ab" }, { start: 1, end: 3, account: "cd" }] }, { ...item, id: "s2", mentions: [{ start: 0, end: 4000, account: "ab" }] }])).toEqual([item, { ...item, id: "s2" }]);
    // the release journal (the attempt) survives the store; a malformed one is dropped, never trusted
    expect(readScheduled([{ ...item, attempt: 2 }, { ...item, id: "s3", attempt: -1 }, { ...item, id: "s4", attempt: 1.5 }]).map((x) => x.attempt)).toEqual([2, undefined, undefined]);
    first.setScheduled(alice, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(data.size).toBe(0);
  });
  it("reports unsealed work as pending until it is written, so an update waits for it", async () => {
    const { kv } = fakeKv();
    const store = createDraftStore(() => kv);
    expect(store.hasPending()).toBe(false);
    store.set(alice, chat("c1"), "half a thought");
    expect(store.hasPending()).toBe(true);
    await store.flush();
    expect(store.hasPending()).toBe(false);
    store.setScheduled(alice, [{ id: "s1", conversationId: chat("c1"), text: "later", dueAt: 5, createdAt: 1 }]);
    expect(store.hasPending()).toBe(true);
    await store.flush();
    expect(store.hasPending()).toBe(false);
  });
});

describe("leaving the page", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("writes what was just typed on pagehide even while the page still counts as visible", async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const tab = new EventTarget();
    vi.stubGlobal("document", page);
    vi.stubGlobal("addEventListener", tab.addEventListener.bind(tab));
    vi.stubGlobal("removeEventListener", tab.removeEventListener.bind(tab));
    const { kv, data } = fakeKv();
    const s = createDraftStore(() => kv);
    const stop = flushOnLeave(s);
    s.set(alice, chat("c1"), "half a sentence");
    tab.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0); // well before the save delay
    expect([...data.keys()]).toEqual(["ui/draft/c1"]);
    stop();
  });

  it("a reload the app asks for comes only after the typed words are written", async () => {
    const { kv, data } = fakeKv();
    let finish = (): void => undefined;
    const slow: EncryptedKv = { ...kv, put: (k, v) => new Promise((resolve) => { finish = () => { void kv.put(k, v).then(resolve); }; }) };
    const s = createDraftStore(() => slow);
    s.set(alice, chat("c1"), "see you");
    const written: number[] = [];
    const done = reloadKeepingDrafts(s, () => { written.push(data.size); });
    await vi.advanceTimersByTimeAsync(0);
    expect(written).toEqual([]);
    finish();
    await done;
    expect(written).toEqual([1]);
  });
});
