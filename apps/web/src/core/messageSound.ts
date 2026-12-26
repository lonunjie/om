// The sound for a new message (ADR-0398). A short chime made on this device (no sound file, nothing fetched). It is part of
// turning notifications on: until the person chooses otherwise, it follows that switch. The choice stays in this browser.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AlertsServices, ConversationDigest } from "@om/ui";
import { idbKv } from "../sw/idb-kv";
import { SILENT_KEY } from "../sw/push";

const KEY = "om.message-sound-v1";
const GAP_MS = 2000;

const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

/** The person's own choice, or `null` while they have not made one. */
export function readMessageSound(): boolean | null {
  try {
    const raw = storage()?.getItem(KEY);
    return raw === "on" ? true : raw === "off" ? false : null;
  } catch { return null; }
}

export function writeMessageSound(on: boolean): void {
  try { storage()?.setItem(KEY, on ? "on" : "off"); } catch { /* the choice lasts until the page closes */ }
  // The worker's notice for a closed OM is silenced only by an explicit "off".
  if (typeof indexedDB !== "undefined") void idbKv.set(SILENT_KEY, on ? "" : "1").catch(() => undefined);
}

interface Latest { readonly count: number; readonly at: number }

/**
 * Which chats have a new message from someone else since `prev`. A chat met for the first time is only recorded: its
 * messages were here before.
 */
export function arrivals<Id>(prev: ReadonlyMap<Id, Latest>, digests: ReadonlyMap<Id, Pick<ConversationDigest, "incomingAt">>): { readonly ids: readonly Id[]; readonly next: ReadonlyMap<Id, Latest> } {
  const ids: Id[] = [];
  const next = new Map(prev);
  for (const [id, d] of digests) {
    const now: Latest = { count: d.incomingAt.length, at: d.incomingAt.reduce((a, b) => Math.max(a, b), 0) };
    const was = prev.get(id);
    // A newer time, or one more message that is not older than the newest seen (two in the same moment). A removal is neither.
    if (was !== undefined && (now.at > was.at || (now.count > was.count && now.at >= was.at))) ids.push(id);
    next.set(id, now);
  }
  return { ids, next };
}

/** A visible OM plays it (its worker shows no notice then). Hidden, the notice already sounds, unless notices are off. */
export const shouldPlay = (o: { readonly choice: boolean | null; readonly alertsOn: boolean; readonly visible: boolean }): boolean =>
  (o.choice ?? o.alertsOn) && (o.visible || !o.alertsOn);

let audio: AudioContext | undefined;
/** Browsers allow sound only after the person has touched the page: the first touch or key press readies it. */
function arm(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => undefined);
  } catch { /* this browser has no Web Audio: no sound */ }
}

/** Two soft notes, about a quarter of a second. */
export function playChime(): void {
  if (audio === undefined || audio.state !== "running") return;
  const t = audio.currentTime;
  for (const [hz, from] of [[660, 0], [880, 0.09]] as const) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "sine";
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, t + from);
    gain.gain.exponentialRampToValueAtTime(0.08, t + from + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + from + 0.16);
    osc.connect(gain).connect(audio.destination);
    osc.start(t + from);
    osc.stop(t + from + 0.18);
  }
}

export function useMessageSound<Id>(o: {
  readonly digests: ReadonlyMap<Id, ConversationDigest>;
  /** Muted chats and kinds turned off; `null` while that is still loading. */
  readonly quiet: ReadonlySet<Id> | null;
  readonly openChat: Id | null;
  readonly alerts: AlertsServices | undefined;
  readonly play?: () => void;
}): { readonly on: boolean; readonly setOn: (on: boolean) => void; readonly alerts: AlertsServices | undefined } {
  const { digests, quiet, openChat, alerts, play = playChime } = o;
  const [choice, setChoice] = useState<boolean | null>(readMessageSound);
  const [alertsOn, setAlertsOn] = useState(false);
  const reread = useCallback(() => { void alerts?.status().then((s) => { setAlertsOn(s.on); }, () => undefined); }, [alerts]);
  useEffect(reread, [reread]);
  // The same services, so that turning notifications on or off is seen here at once.
  const watched = useMemo<AlertsServices | undefined>(() => alerts === undefined ? undefined : {
    ...alerts,
    enable: async (x) => { const r = await alerts.enable(x); reread(); return r; },
    disable: async () => { await alerts.disable(); reread(); },
  }, [alerts, reread]);

  useEffect(() => {
    if (typeof AudioContext === "undefined" || typeof document === "undefined") return;
    document.addEventListener("pointerdown", arm);
    document.addEventListener("keydown", arm);
    return () => { document.removeEventListener("pointerdown", arm); document.removeEventListener("keydown", arm); };
  }, []);

  const latest = useRef<ReadonlyMap<Id, Latest>>(new Map());
  const playedAt = useRef(-GAP_MS);
  useEffect(() => {
    const { ids, next } = arrivals(latest.current, digests);
    latest.current = next;
    if (quiet === null) return;
    const visible = typeof document !== "undefined" && document.visibilityState === "visible";
    // The chat on screen needs no sound: the message is already in front of the person.
    if (!ids.some((id) => !quiet.has(id) && !(visible && id === openChat))) return;
    if (!shouldPlay({ choice, alertsOn, visible }) || performance.now() - playedAt.current < GAP_MS) return;
    playedAt.current = performance.now();
    play();
  }, [digests, quiet, openChat, choice, alertsOn, play]);

  return {
    on: choice ?? alertsOn,
    setOn: (on) => { writeMessageSound(on); setChoice(on); if (on) arm(); },
    alerts: watched,
  };
}
