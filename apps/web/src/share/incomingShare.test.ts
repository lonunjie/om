import { describe, expect, it } from "vitest";
import { SHARE_KEEP_MS, SHARE_MAX_FILE_BYTES, receiveShare, type ShareRecord, type ShareSlot } from "../sw/shareInbox";
import { createShareStore, shareText, webShareInbox } from "./incomingShare";

function memorySlot(): ShareSlot {
  let held: ShareRecord | undefined;
  return {
    put: (r) => { held = r; return Promise.resolve(); },
    take: () => { const r = held; held = undefined; return Promise.resolve(r); },
  };
}
const posted = (parts: [string, string | File][]) => ({ formData: () => { const f = new FormData(); for (const [k, v] of parts) f.append(k, v); return Promise.resolve(f); } });

describe("sharing into OM (ADR-0364)", () => {
  it("joins title, text and link once each", () => {
    expect(shareText({ title: "A page", text: "Look https://e.test/x", url: "https://e.test/x" })).toBe("A page\nLook https://e.test/x");
    expect(shareText({ text: "  " })).toBe("");
  });
  it("keeps a posted share for the page, once, and answers with a redirect into the app", async () => {
    const slot = memorySlot();
    const big = new File(["x"], "big.bin");
    Object.defineProperty(big, "size", { value: SHARE_MAX_FILE_BYTES + 1 });
    const res = await receiveShare(posted([["text", "hello"], ["files", new File(["ab"], "a.txt", { type: "text/plain" })]]), slot, 1000);
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/");
    const inbox = webShareInbox(slot, () => 2000);
    const got = await inbox.take();
    expect(got?.text).toBe("hello");
    expect(got?.files.map((f) => [f.name, f.size, f.mimeType])).toEqual([["a.txt", 2, "text/plain"]]);
    expect(await inbox.take()).toBeNull();
  });
  it("drops a share nobody picked up in time", async () => {
    const slot = memorySlot();
    await receiveShare(posted([["text", "old"]]), slot, 0);
    expect(await webShareInbox(slot, () => SHARE_KEEP_MS + 1).take()).toBeNull();
  });
  it("holds the share until it is cleared", async () => {
    const slot = memorySlot();
    await receiveShare(posted([["url", "https://e.test/"]]), slot);
    const store = createShareStore(webShareInbox(slot));
    await new Promise<void>((resolve) => { store.subscribe(() => { resolve(); }); });
    expect(store.current()?.text).toBe("https://e.test/");
    store.clear();
    expect(store.current()).toBeNull();
  });
});
