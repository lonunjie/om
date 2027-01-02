import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { focusLost } from "../shell/primitives/focus";
import type { CallReason, CallState, CallView as CoreCallView } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import { useReducedMotion } from "../shell/theme/useReducedMotion";
import { callSummary, outcomeOf, type CallEntry, type CallLogCopy } from "./callLog";
import "./calls.css";

export interface CallCopy {
  readonly audio: string;
  readonly video: string;
  readonly incoming: (name: string, media: string) => string;
  readonly withContact: (name: string) => string;
  readonly identity: (name: string) => string;
  readonly state: Readonly<Record<CallState, string>>;
  readonly stillTrying: (name: string) => string;
  readonly reason: Readonly<Record<CallReason, string>>;
  readonly answerAudio: string;
  readonly answerVideo: string;
  readonly decline: string;
  readonly hangUp: string;
  readonly mute: string;
  readonly unmute: string;
  readonly cameraOn: string;
  readonly cameraOff: string;
  readonly dismiss: string;
  readonly retry: string;
  readonly cancel: string;
  readonly preparing: string;
  readonly noDirect: string;
  readonly speaker: string;
  readonly showChat: string;
  readonly returnToCall: string;
}

interface CallViewProps {
  readonly copy: CallCopy;
  readonly call: CoreCallView | null;
  readonly name: string;
  readonly identity?: string | undefined;
  readonly pending: boolean;
  readonly canUseCallRoute: boolean;
  readonly error: string | null;
  readonly media?: ReactNode;
  readonly cameraAvailable: boolean;
  readonly onAnswer: (kind: "audio" | "video") => void;
  readonly onEnd: (decline?: boolean) => void;
  readonly onToggle: (kind: "audio" | "video") => void;
  readonly onDismiss: () => void;
  readonly onRetry?: (() => void) | undefined;
  /** Where the platform can choose between the earpiece and the speaker. */
  readonly speaker?: { readonly on: boolean; readonly toggle: () => void } | undefined;
}

export function CallView({ copy, call, name, identity, pending, canUseCallRoute, error, media, cameraAvailable, onAnswer, onEnd, onToggle, onDismiss, onRetry, speaker }: CallViewProps) {
  const titleId = useId();
  const reducedMotion = useReducedMotion();
  // Answer and Decline go once the call moves on, and Hang up goes when it ends: keep the keyboard in the call.
  const root = useRef<HTMLElement>(null);
  const state = call?.state;
  // A call that is coming in or going on takes the whole screen; the person may fold it away to read the chat.
  const [folded, setFolded] = useState(false);
  const live = pending || (state !== undefined && state !== "ended" && state !== "failed");
  const full = live && !folded;
  useEffect(() => { if (!live) setFolded(false); }, [live]);
  // Answering brings the call back to the whole screen, however the ring was being watched.
  const ringing = state === "incoming";
  useEffect(() => { if (!ringing) setFolded(false); }, [ringing]);
  // Behind a full-screen call nothing can be reached by keyboard or screen reader.
  useEffect(() => {
    if (!full) return;
    const hidden: Element[] = [];
    for (let node: Element | null = root.current; node !== null && node !== document.body; node = node.parentElement) {
      for (const other of Array.from(node.parentElement?.children ?? [])) {
        if (other !== node && !other.hasAttribute("inert")) { other.setAttribute("inert", ""); hidden.push(other); }
      }
    }
    return () => { for (const other of hidden) other.removeAttribute("inert"); };
  }, [full]);
  const active = state === "active";
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (state !== "active" && state !== "reconnecting") { setSince(null); return; }
    setSince((s) => s ?? Date.now());
    setNow(Date.now());
    const timer = setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { clearInterval(timer); };
  }, [state]);
  const was = useRef(state);
  useEffect(() => {
    if (was.current !== undefined && was.current !== state && focusLost()) root.current?.querySelector<HTMLElement>(":scope > .om-call__controls button:last-of-type")?.focus({ preventScroll: true });
    was.current = state;
  }, [state]);
  if (call === null && !pending && error === null) return null;
  const incoming = call?.state === "incoming";
  const ended = call?.state === "ended" || call?.state === "failed";
  const failureStatus = call?.state === "failed" ? error : null;
  const controls = call?.state === "active" || call?.state === "reconnecting";
  const muted = call !== null && (call.localMediaFlags & 1) === 0;
  const camera = call !== null && (call.localMediaFlags & 2) !== 0;
  const title = incoming
    ? copy.incoming(name, call.media === "video" ? copy.video : copy.audio)
    : call ? copy.withContact(name) : copy.state.starting;
  const seconds = since === null ? 0 : Math.max(0, Math.floor((now - since) / 1000));
  const duration = `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <section ref={root} className="om-call" data-full={full ? "" : undefined} aria-labelledby={titleId}>
      <div role="status" aria-live="polite" aria-atomic="true" className="om-call__head">
        <Text as="h2" id={titleId} weight="bold" className="om-call__title">
          {incoming ? <span className={pending || reducedMotion ? undefined : "om-call__pulse"}>
            <Icon name={call.media === "video" ? "video" : "phone"} />
          </span> : null}
          <bdi>{title}</bdi>
        </Text>
        {identity === undefined ? null : <Text as="p" size="sm"><bdi>{copy.identity(identity)}</bdi></Text>}
        {incoming || call === null ? null : <Text as="p">{failureStatus ?? (ended && call.reason ? copy.reason[call.reason] : (call.state === "connecting" && call.deliveryUnsure ? copy.stillTrying(name) : copy.state[call.state]))}</Text>}
        {pending ? <Text as="p">{copy.preparing}</Text> : null}
        {incoming && !canUseCallRoute && error === null ? <Text as="p">{copy.noDirect}</Text> : null}
      </div>
      {/* Outside the live region: a screen reader is not told every second. */}
      {active && since !== null ? <span className="om-call__time">{duration}</span> : null}
      {error === null || failureStatus !== null ? null : <p role="alert">{error}</p>}
      {media === undefined ? null : <div className="om-call__stage">{media}</div>}
      <div className="om-call__controls">
        {incoming ? <>
          {canUseCallRoute ? <Button className="om-call__answer" disabled={pending} onClick={() => { onAnswer("audio"); }}><Icon name="phone" />{copy.answerAudio}</Button> : null}
          {canUseCallRoute && call.media === "video" ? <Button className="om-call__answer" disabled={pending} onClick={() => { onAnswer("video"); }}><Icon name="video" />{copy.answerVideo}</Button> : null}
          <Button variant="danger" className="om-call__end" onClick={() => { onEnd(true); }}><Icon name="phoneEnd" />{copy.decline}</Button>
        </> : null}
        {controls ? <>
          <Button variant="quiet" aria-pressed={muted} onClick={() => { onToggle("audio"); }}><Icon name={muted ? "micOff" : "mic"} />{muted ? copy.unmute : copy.mute}</Button>
          {cameraAvailable ? <Button variant="quiet" aria-pressed={!camera} onClick={() => { onToggle("video"); }}><Icon name={camera ? "video" : "videoOff"} />{camera ? copy.cameraOff : copy.cameraOn}</Button> : null}
        </> : null}
        {speaker === undefined || ended || incoming ? null : <Button variant="quiet" aria-pressed={speaker.on} onClick={speaker.toggle}><Icon name="speaker" />{copy.speaker}</Button>}
        {live ? <Button variant="quiet" onClick={() => { setFolded(full); }}><Icon name={full ? "chat" : "phone"} />{full ? copy.showChat : copy.returnToCall}</Button> : null}
        {call !== null && !incoming && !ended ? <Button variant="danger" className="om-call__end" onClick={() => { onEnd(); }}><Icon name="phoneEnd" />{copy.hangUp}</Button> : null}
        {call === null && pending ? <Button variant="quiet" onClick={() => { onEnd(); }}>{copy.cancel}</Button> : null}
        {call?.state === "failed" && onRetry && canUseCallRoute ? <Button onClick={onRetry}>{copy.retry}</Button> : null}
        {ended || (call === null && !pending) ? <Button variant="quiet" onClick={onDismiss}>{copy.dismiss}</Button> : null}
      </div>
    </section>
  );
}

/** One call of this chat, among its messages (ADR-0432). */
export function CallTimelineLine({ entry, copy }: { readonly entry: CallEntry; readonly copy: CallLogCopy }) {
  return (
    <div className="om-call__notice" data-outcome={outcomeOf(entry)}>
      <Icon name={entry.video === true ? "video" : "phone"} size={16} />
      <span>{callSummary(entry, copy)}</span>
      <time dateTime={new Date(entry.at).toISOString()}>{copy.time(entry.at)}</time>
    </div>
  );
}
