// The ring of a one-to-one call, made on this device (no sound file, nothing fetched): a loud repeating ring while one comes in, a
// quiet one while ours is ringing them. It plays only while OM is running; the phone vibrates too where the host allows it.
import { useEffect } from "react";
import type { CallView } from "@om/platform-api";
import { hostBridge } from "@om/web-platform";

export type CallTone = "incoming" | "ringback";

export function toneFor(view: Pick<CallView, "state" | "outgoing"> | null): CallTone | null {
  if (view === null) return null;
  if (view.state === "incoming") return "incoming";
  return view.outgoing && (view.state === "starting" || view.state === "ringing") ? "ringback" : null;
}

let audio: AudioContext | undefined;
/** Browsers allow sound only after the person has touched the page: any touch or key press readies it. */
function arm(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => undefined);
  } catch { /* this browser has no Web Audio: no sound */ }
}

function burst(notes: readonly (readonly [number, number, number])[], level: number): void {
  if (audio === undefined || audio.state !== "running") return;
  const t = audio.currentTime;
  for (const [hz, from, length] of notes) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "sine";
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, t + from);
    gain.gain.exponentialRampToValueAtTime(level, t + from + 0.02);
    gain.gain.setValueAtTime(level, t + from + length - 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + from + length);
    osc.connect(gain).connect(audio.destination);
    osc.start(t + from);
    osc.stop(t + from + length + 0.02);
  }
}

const TONES: Record<CallTone, { readonly everyMs: number; readonly play: () => void }> = {
  incoming: {
    everyMs: 2400,
    play: () => {
      burst([[784, 0, 0.18], [988, 0.2, 0.18], [1175, 0.4, 0.32], [784, 0.9, 0.18], [988, 1.1, 0.18], [1175, 1.3, 0.32]], 0.25);
      try { navigator.vibrate([700, 300, 700]); } catch { /* not allowed here: the sound and the screen remain */ }
    },
  },
  ringback: { everyMs: 4000, play: () => { burst([[425, 0, 1]], 0.04); } },
};

export function useCallTone(view: Pick<CallView, "state" | "outgoing"> | null): void {
  const wanted = toneFor(view);
  // In the Android app the phone's own ringtone rings, off screen too and never on a silenced phone (hostCalls.ts).
  const tone = wanted === "incoming" && hostBridge() !== undefined ? null : wanted;
  useEffect(() => {
    if (typeof AudioContext === "undefined" || typeof document === "undefined") return;
    document.addEventListener("pointerdown", arm);
    document.addEventListener("keydown", arm);
    return () => { document.removeEventListener("pointerdown", arm); document.removeEventListener("keydown", arm); };
  }, []);
  useEffect(() => {
    if (tone === null) return;
    const { everyMs, play } = TONES[tone];
    if (typeof AudioContext !== "undefined") arm();
    play();
    const timer = setInterval(play, everyMs);
    return () => {
      clearInterval(timer);
      try { navigator.vibrate(0); } catch { /* nothing was vibrating */ }
    };
  }, [tone]);
}
