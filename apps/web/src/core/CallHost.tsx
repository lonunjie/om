import { useEffect, useRef, useState } from "react";
import { Button, CallView } from "@om/ui";
import type { CallView as CoreCallView, ConversationSummary } from "@om/platform-api";
import { callCopy as t } from "../copy/en";
import type { SpeakerControl } from "./hostCalls";
import type { useCalls } from "./useCalls";

type Calls = NonNullable<ReturnType<typeof useCalls>>;

interface DeviceChoiceProps {
  readonly label: string;
  readonly devices: readonly MediaDeviceInfo[];
  readonly choose: (id: string) => void;
}
function DeviceChoice({ label, devices, choose }: DeviceChoiceProps) {
  if (devices.length === 0) return null;
  return (
    <label className="om-call__device">
      <span>{label}</span>
      <select defaultValue="" onChange={(e) => { choose(e.currentTarget.value); }}>
        <option value="">{t.defaultDevice}</option>
        {devices.map((device, i) => (
          <option key={device.deviceId} value={device.deviceId}>{device.label || t.deviceChoice(label, i + 1)}</option>
        ))}
      </select>
    </label>
  );
}

function LiveMedia({ call, calls, name }: { readonly call: CoreCallView; readonly calls: Calls; readonly name: string }) {
  const element = useRef<HTMLVideoElement>(null);
  const [needsPlay, setNeedsPlay] = useState(false);
  const [outputFailed, setOutputFailed] = useState(false);
  const remote = calls.remote;
  const local = calls.local;
  const self = useRef<HTMLVideoElement>(null);
  const showSelf = local !== null && (call.localMediaFlags & 2) !== 0;
  useEffect(() => {
    const player = self.current;
    if (!showSelf || player === null) return;
    player.srcObject = local;
    void player.play().catch(() => undefined);
    return () => { player.srcObject = null; };
  }, [local, showSelf]);
  const keepScreenOn = call.state === "active" && ((call.localMediaFlags | call.peerMediaFlags) & 2) !== 0;
  useEffect(() => {
    const player = element.current;
    if (remote === null || player === null) return;
    let live = true;
    player.srcObject = remote;
    player.play().then(() => { if (live) setNeedsPlay(false); }, () => { if (live) setNeedsPlay(true); });
    return () => { live = false; player.srcObject = null; };
  }, [remote]);

  useEffect(() => {
    const wakeLock = (navigator as { readonly wakeLock?: WakeLock }).wakeLock;
    if (!keepScreenOn || !wakeLock) return;
    let live = true;
    let requesting = false;
    let screen: WakeLockSentinel | undefined;
    const hold = () => {
      if (document.visibilityState !== "visible" || requesting || screen?.released === false) return;
      requesting = true;
      void wakeLock.request("screen").then((lock) => {
        if (!live || document.visibilityState !== "visible") return lock.release();
        screen = lock;
      }).catch(() => undefined).finally(() => { requesting = false; });
    };
    hold();
    document.addEventListener("visibilitychange", hold);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", hold);
      void screen?.release().catch(() => undefined);
    };
  }, [keepScreenOn]);

  const hasSink = typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;
  const video = (call.peerMediaFlags & 2) !== 0;
  return (
    <>
      <video ref={element} aria-label={name === "" ? t.theirVideo : t.videoFrom(name)} playsInline className="om-call__media" hidden={!video || remote === null} />
      <video ref={self} aria-label={t.yourVideo} muted playsInline className="om-call__self" hidden={!showSelf} />
      {needsPlay && remote !== null ? <Button variant="quiet" onClick={() => {
        void element.current?.play().then(() => { setNeedsPlay(false); }, () => { setNeedsPlay(true); });
      }}>{t.playAudio}</Button> : null}
      {/* Folded, so that Mute and End call stay on a phone's screen with the video (LIVE_CALLS_UX s7). */}
      {call.state === "active" || call.state === "reconnecting" ? <details className="om-onb__more om-call__devices">
        <summary>{t.chooseDevices}</summary>
        <div className="om-call__controls">
        <DeviceChoice label={t.microphone} devices={calls.devices.filter((d) => d.kind === "audioinput" && d.deviceId !== "")} choose={(id) => { calls.selectInput("audio", id); }} />
        {(call.localMediaFlags & 2) !== 0
          ? <DeviceChoice label={t.camera} devices={calls.devices.filter((d) => d.kind === "videoinput" && d.deviceId !== "")} choose={(id) => { calls.selectInput("video", id); }} /> : null}
        {!hasSink ? null : <DeviceChoice label={t.speaker} devices={calls.devices.filter((d) => d.kind === "audiooutput" && d.deviceId !== "")} choose={(id) => {
          void element.current?.setSinkId(id).then(() => { setOutputFailed(false); }, () => { setOutputFailed(true); });
        }} />}
        </div>
      </details> : null}
      {outputFailed ? <p role="alert">{t.outputFailed}</p> : null}
    </>
  );
}

export function CallHost({ calls, name, identity, contact, speaker }: {
  readonly calls: Calls;
  readonly name: string;
  readonly identity: string | undefined;
  readonly contact: ConversationSummary | undefined;
  readonly speaker?: SpeakerControl | undefined;
}) {
  const call = calls.view;
  const live = call !== null && ["connecting", "active", "reconnecting"].includes(call.state);
  return <CallView
    copy={t} call={call} name={name} identity={identity} pending={calls.pending}
    canUseCallRoute={calls.canUseCallRoute} cameraAvailable={calls.cameraAvailable}
    error={calls.failure === null ? null : t.errors[calls.failure]}
    speaker={speaker}
    media={live ? <LiveMedia key={call.callSessionId} call={call} calls={calls} name={name} /> : undefined}
    onRetry={call?.outgoing && contact?.allowCalls !== undefined ? () => { calls.start(contact, call.media); } : undefined}
    onAnswer={calls.answer} onEnd={calls.end} onToggle={calls.toggle} onDismiss={calls.dismiss}
  />;
}
