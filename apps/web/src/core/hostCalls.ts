// What the Android app adds to a one-to-one call (ADR-0472): it rings with the phone's ringtone, also while OM is off screen, and
// it chooses between the earpiece and the speaker. The page decides everything; the host is only told. In a browser there is no
// host and nothing here does anything (callTone.ts makes the ring there).
import { useEffect, useRef, useState } from "react";
import type { CallView } from "@om/platform-api";
import { hostBridge, type HostBridge } from "@om/web-platform";
import { callCopy as t } from "../copy/en";
import { startOnSpeaker } from "./callPrefs";

interface Calls {
  readonly view: CallView | null;
  readonly pending: boolean;
  /** This device has the call's microphone: it is the one the sound comes out of. */
  readonly holdsMedia: boolean;
  readonly answer: (kind: "audio" | "video") => void;
  readonly end: (decline?: boolean) => void;
}

export interface SpeakerControl {
  readonly on: boolean;
  readonly toggle: () => void;
}

const over = (view: CallView): boolean => view.state === "ended" || view.state === "failed";

export function useHostCalls(calls: Calls | undefined, name: string, bridge: HostBridge | undefined = hostBridge()): SpeakerControl | undefined {
  const view = calls?.view ?? null;
  const pending = calls?.pending ?? false;
  const latest = useRef(calls);
  latest.current = calls;
  const ringing = useRef<{ readonly id: string; readonly name: string; readonly video: boolean } | null>(null);
  const ringId = view?.state === "incoming" && !pending ? view.callSessionId : null;

  useEffect(() => {
    if (bridge === undefined) return;
    const was = ringing.current;
    if (ringId !== null && view !== null) {
      // Asked again when the name arrives a moment after the call.
      if (was?.id === ringId && was.name === name) return;
      const video = view.media === "video";
      ringing.current = { id: ringId, name, video };
      void bridge.request("call.ring", { id: ringId, name, text: video ? t.video : t.audio, answer: t.answer, decline: t.decline }).catch(() => undefined);
    } else if (was !== null) {
      ringing.current = null;
      // The caller gave up, or nobody answered in time.
      const missed = view?.callSessionId === was.id && over(view) && (view.reason === "canceled" || view.reason === "timeout");
      void bridge.request("call.ringStop", missed ? { missed: { title: t.missedFrom(was.name), text: was.video ? t.video : t.audio } } : {}).catch(() => undefined);
    }
  }, [bridge, ringId, name, view]);

  // A screen that goes away (locking, leaving the profile) stops its ring.
  useEffect(() => () => {
    if (ringing.current === null) return;
    ringing.current = null;
    void bridge?.request("call.ringStop").catch(() => undefined);
  }, [bridge]);

  // Answer or Decline pressed on the notification.
  const id = view?.callSessionId;
  useEffect(() => {
    if (bridge === undefined) return;
    const take = (): void => {
      void bridge.request("call.action").then((taken) => {
        const now = latest.current;
        if (now?.view?.state !== "incoming" || taken.id !== now.view.callSessionId) return;
        if (taken.action === "decline") now.end(true);
        // A video call is answered on the screen, which asks whether the camera is used (LIVE_CALLS_UX §5).
        else if (taken.action === "answer" && now.view.media === "audio") now.answer("audio");
      }).catch(() => undefined);
    };
    const off = bridge.on("call", take);
    return off;
  }, [bridge]);

  // The earpiece or the speaker, while this device has a call.
  const holds = calls?.holdsMedia === true && view !== null && view.state !== "incoming" && !over(view);
  const video = view !== null && (view.media === "video" || ((view.localMediaFlags | view.peerMediaFlags) & 2) !== 0);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [canChoose, setCanChoose] = useState(false);
  useEffect(() => { setChosen(null); }, [id]);
  const speaker = chosen ?? (video || startOnSpeaker());
  const state = view?.state;
  useEffect(() => {
    if (bridge === undefined || !holds) return;
    // Told again when the call connects: setting up the audio can move it back.
    void bridge.request("call.audio", { active: true, speaker }).then((r) => { setCanChoose(r.choice === true); }).catch(() => { setCanChoose(false); });
  }, [bridge, holds, speaker, state]);
  useEffect(() => {
    if (bridge === undefined || !holds) return;
    return () => { void bridge.request("call.audio", { active: false }).catch(() => undefined); };
  }, [bridge, holds]);

  return holds && canChoose ? { on: speaker, toggle: () => { setChosen(!speaker); } } : undefined;
}
