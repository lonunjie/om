import { describe, expect, it } from "vitest";
import { createFakeChannelStore } from "./fake";

describe("the fake channel store", () => {
  it("creates, posts and answers with the state it was told to", async () => {
    const store = createFakeChannelStore();
    let seen = 0;
    store.subscribe(() => { seen++; });
    const made = await store.create("News", "");
    const id = "id" in made ? made.id : "";
    expect(await store.post(id, "hello")).toEqual({ kind: "sent" });
    expect(store.getSnapshot().channels[0]?.lastPost?.text).toBe("hello");
    store.fail = "offline";
    expect(await store.post(id, "again")).toEqual({ kind: "refused", problem: "offline" });
    expect(seen).toBe(2);
  });
});
