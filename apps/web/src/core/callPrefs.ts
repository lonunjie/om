// Where a voice call starts: the earpiece, like a phone call, unless the person prefers the speaker. Only the Android app can
// choose (ADR-0472); the choice stays on this device.
import { useSyncExternalStore } from "react";

const KEY = "om.calls-speaker.v1";
const listeners = new Set<() => void>();

const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

export const startOnSpeaker = (): boolean => {
  try { return storage()?.getItem(KEY) === "1"; } catch { return false; }
};

export function setStartOnSpeaker(on: boolean): void {
  try { if (on) storage()?.setItem(KEY, "1"); else storage()?.removeItem(KEY); } catch { /* this browser keeps nothing */ }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const useStartOnSpeaker = (): boolean => useSyncExternalStore(subscribe, startOnSpeaker);
