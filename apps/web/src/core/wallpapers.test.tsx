// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EncryptedKv } from "@om/platform-api";
import { parseWallpapers, useWallpapers } from "./wallpapers";

function memory(): EncryptedKv & { readonly held: Map<string, Uint8Array> } {
  const held = new Map<string, Uint8Array>();
  return {
    held,
    put: (k: string, v: Uint8Array) => { held.set(k, v); return Promise.resolve({ ok: true }); },
    get: (k: string) => Promise.resolve({ ok: true, value: held.get(k) }),
    delete: (k: string) => { held.delete(k); return Promise.resolve({ ok: true }); },
    list: () => Promise.resolve({ ok: true, keys: [...held.keys()] }),
  } as unknown as EncryptedKv & { readonly held: Map<string, Uint8Array> };
}

beforeEach(() => { URL.createObjectURL = vi.fn(() => "blob:wall"); URL.revokeObjectURL = vi.fn(); });
const prepare = () => Promise.resolve(new Uint8Array([1]));

describe("wallpapers on this device", () => {
  it("lays a chat's own choice over the one for all chats, and forgets its photo when it goes back", async () => {
    const kv = memory();
    const { result } = renderHook(() => useWallpapers(kv, "c1", prepare));
    expect(result.current.value).toBeUndefined();
    await act(async () => { expect(await result.current.usePhotoFor(null, new Blob())).toBe(true); });
    await waitFor(() => { expect(result.current.photo).toBe("blob:wall"); });
    expect(result.current.value).toBe("photo");
    await act(async () => { await result.current.usePhotoFor("c1", new Blob()); });
    expect(result.current.own).toBe("photo");
    expect(kv.held.has("wallpaper:chat:c1")).toBe(true);
    act(() => { result.current.setChat("c1", "waves"); });
    expect(result.current.value).toBe("waves");
    expect(kv.held.has("wallpaper:chat:c1")).toBe(false);
    act(() => { result.current.setChat("c1", undefined); });
    act(() => { result.current.clearAll(); });
    expect(result.current.value).toBeUndefined();
    expect([...kv.held.keys()]).toEqual(["wallpapers"]);
  });

  it("drops anything stored that it does not know", () => {
    expect(parseWallpapers(new TextEncoder().encode('{"all":"yes","chats":{"a":"dots","b":"url(x)"}}'))).toEqual({ all: false, chats: { a: "dots" } });
    expect(parseWallpapers(new TextEncoder().encode("nonsense"))).toEqual({ all: false, chats: {} });
  });
});
