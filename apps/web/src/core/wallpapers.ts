// SPDX-License-Identifier: MPL-2.0
// Wallpapers this identity chose on this device (ADR-0394): a choice for one chat, and photos. Sealed in the identity's own store,
// never sent, synced or backed up, and gone with the identity. The built-in choice for all chats is a display preference instead.
import { useCallback, useEffect, useState } from "react";
import type { EncryptedKv } from "@om/platform-api";
import { WALLPAPER_NAMES, type ChatWallpaper } from "@om/ui";

export interface Wallpapers {
  /** A photo is the wallpaper for all chats. */
  readonly all: boolean;
  readonly chats: Readonly<Record<string, ChatWallpaper>>;
}
const NONE: Wallpapers = { all: false, chats: {} };
const INDEX = "wallpapers";
const MAX_CHATS = 100;
const MAX_SIDE = 1440;
const photoKey = (chat: string | null): string => (chat === null ? "wallpaper:all" : `wallpaper:chat:${chat}`);

export function parseWallpapers(bytes: Uint8Array): Wallpapers {
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes)) as { all?: unknown; chats?: unknown };
    const names: readonly string[] = [...WALLPAPER_NAMES, "photo"];
    const chats = Object.entries(typeof v.chats === "object" && v.chats !== null ? v.chats : {})
      .filter((e): e is [string, ChatWallpaper] => e[0].length <= 256 && typeof e[1] === "string" && names.includes(e[1])).slice(0, MAX_CHATS);
    return { all: v.all === true, chats: Object.fromEntries(chats) };
  } catch { return NONE; }
}

/** The picture drawn again at screen size, so nothing the camera wrote (place, time) is kept. `null`: this browser cannot read it. */
export async function wallpaperPhoto(file: Blob): Promise<Uint8Array | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext("2d");
    g?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    if (g === null) return null;
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, "image/jpeg", 0.85); });
    return blob === null ? null : new Uint8Array(await blob.arrayBuffer());
  } catch { return null; }
}

export function useWallpapers(kv: EncryptedKv | undefined, chat: string | null, prepare: (file: Blob) => Promise<Uint8Array | null> = wallpaperPhoto) {
  const [index, setIndex] = useState<Wallpapers>(NONE);
  const [photo, setPhoto] = useState<{ readonly key: string; readonly url: string } | undefined>(undefined);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    void kv?.get(INDEX).then((r) => { if (live && r.ok && r.value !== undefined) setIndex(parseWallpapers(r.value)); });
    return () => { live = false; };
  }, [kv]);

  const own = chat === null ? undefined : index.chats[chat];
  /** What is laid over the all-chats choice here; absent: nothing. */
  const value: ChatWallpaper | undefined = own ?? (index.all ? "photo" : undefined);
  const wanted = value !== "photo" ? undefined : photoKey(own === "photo" ? chat : null);
  useEffect(() => {
    if (wanted === undefined || kv === undefined) return;
    let live = true;
    let url: string | undefined;
    void kv.get(wanted).then((r) => {
      if (!live || !r.ok || r.value === undefined) return;
      url = URL.createObjectURL(new Blob([r.value as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
      setPhoto({ key: wanted, url });
    });
    return () => { live = false; setPhoto(undefined); if (url !== undefined) URL.revokeObjectURL(url); };
  }, [kv, wanted, version]);

  const keep = useCallback((next: Wallpapers): void => {
    setIndex(next);
    void kv?.put(INDEX, new TextEncoder().encode(JSON.stringify(next)));
  }, [kv]);
  const usePhotoFor = async (target: string | null, file: Blob): Promise<boolean> => {
    const bytes = await prepare(file);
    if (bytes === null || kv === undefined || !(await kv.put(photoKey(target), bytes)).ok) return false;
    keep(target === null ? { ...index, all: true } : { ...index, chats: { ...index.chats, [target]: "photo" } });
    setVersion((v) => v + 1);
    return true;
  };
  const setChat = (target: string, next: ChatWallpaper | undefined): void => {
    const rest = Object.fromEntries(Object.entries(index.chats).filter(([id]) => id !== target));
    keep({ ...index, chats: next === undefined ? rest : { ...rest, [target]: next } });
    if (next !== "photo") void kv?.delete(photoKey(target));
  };
  const clearAll = (): void => {
    if (!index.all) return;
    keep({ ...index, all: false });
    void kv?.delete(photoKey(null));
  };
  return { all: index.all, own, value, photo: photo !== undefined && photo.key === wanted ? photo.url : undefined, setChat, usePhotoFor, clearAll };
}
