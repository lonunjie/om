import { assert, describe, expect, it } from "vitest";
import { GROUP_MAX_SENDERS, GroupSFrameKeys } from "./group-sframe";

const key = (value: number) => new Uint8Array(32).fill(value);
const frame = () => Uint8Array.of(1, 2, 3, 4);
async function sealed(keys: GroupSFrameKeys): Promise<Uint8Array<ArrayBuffer>> {
  const out = await keys.seal(frame());
  assert(out !== undefined, "a keyed sender seals");
  return out;
}
const A = "aa".repeat(16);
const B = "bb".repeat(16);

describe("GroupSFrameKeys", () => {
  it("opens a peer's frames only under that peer's own keys, and clears every key it is given", async () => {
    const alice = new GroupSFrameKeys();
    const bob = new GroupSFrameKeys();
    const aliceSend = key(1);
    await alice.send(5n, aliceSend);
    expect(aliceSend).toEqual(new Uint8Array(32));
    const bobReceive = key(1);
    await bob.receive(A, 5n, bobReceive);
    await bob.receive(B, 5n, key(1)); // the same material under another sender
    expect(bobReceive).toEqual(new Uint8Array(32));
    const one = await sealed(alice);
    expect(new Uint8Array(await bob.open(A, one) ?? new ArrayBuffer(0))).toEqual(frame());
    // Replays and frames from a peer the receiver has no key for are dropped.
    expect(await bob.open(A, one)).toBeUndefined();
    expect(await bob.open("cc".repeat(16), one)).toBeUndefined();
  });

  it("keeps the previous receiving key briefly, drops a forgotten sender at once, and refuses bad senders", async () => {
    const alice = new GroupSFrameKeys();
    const bob = new GroupSFrameKeys();
    await alice.send(1n, key(1));
    await bob.receive(A, 1n, key(1));
    const old = await sealed(alice);
    await alice.send(2n, key(2));
    await bob.receive(A, 2n, key(2));
    expect(await bob.open(A, old)).toBeDefined();
    expect(await bob.open(A, await sealed(alice))).toBeDefined();
    bob.forget(A);
    expect(bob.knows(A)).toBe(false);
    expect(await bob.open(A, await sealed(alice))).toBeUndefined();
    const bad = key(3);
    await expect(bob.receive("not-a-device", 1n, bad)).rejects.toThrow();
    expect(bad).toEqual(new Uint8Array(32));
    await expect(alice.send(2n, key(4))).rejects.toThrow(); // a sending key never goes back
  });

  it("holds keys for at most the forwarding roster's other seats", async () => {
    const keys = new GroupSFrameKeys();
    for (let i = 0; i < GROUP_MAX_SENDERS; i++) await keys.receive(i.toString(16).padStart(32, "0"), 1n, key(1));
    await expect(keys.receive("ff".repeat(16), 1n, key(1))).rejects.toThrow();
    keys.close();
    expect(keys.sending).toBe(false);
  });
});
