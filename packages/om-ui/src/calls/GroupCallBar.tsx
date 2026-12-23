import { useEffect, useId, useRef, type ReactNode } from "react";
import { focusLost } from "../shell/primitives/focus";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import "./calls.css";

/** How one other device in a Room call is doing, as this device sees it (ADR-0300). */
export type GroupCallPeerState = "connecting" | "active" | "interrupted" | "failed" | "unreachable";
export type GroupCallError = "unsupported" | "permission" | "device" | "connection" | "refused" | "noRelay" | "noForwarder" | "allowance";

export interface GroupCallCopy {
  readonly region: string;
  readonly start: string;
  readonly startVideo: string;
  readonly join: string;
  readonly joinVideo: string;
  readonly inCall: (n: number) => string;
  readonly joinedTitle: (n: number) => string;
  readonly alone: string;
  readonly leave: string;
  readonly mute: string;
  readonly unmute: string;
  readonly cameraOn: string;
  readonly cameraOff: string;
  readonly someone: string;
  readonly preparing: string;
  readonly tooMany: string;
  readonly peer: Readonly<Record<GroupCallPeerState, string>>;
  readonly errors: Readonly<Record<GroupCallError, string>>;
  readonly notAudited: string;
}

export interface GroupCallPeer {
  readonly device: string;
  /** The name this device's contacts give the person, or null ("Someone"); never read from the Room. */
  readonly name: string | null;
  readonly state: GroupCallPeerState;
  /** The host's player for this peer's media, when it has any. */
  readonly media?: ReactNode;
}

export interface GroupCallBarProps {
  readonly copy: GroupCallCopy;
  /** Devices already in the Room's call that this device has not joined (0: no call yet). */
  readonly waiting: number;
  readonly joined: boolean;
  readonly pending: boolean;
  readonly video: boolean;
  readonly muted: boolean;
  readonly cameraOn: boolean;
  /** More devices are in the call than a direct call connects (ADR-0300 rule 1); forwarding is not built yet. */
  readonly overLimit: boolean;
  readonly peers: readonly GroupCallPeer[];
  readonly error: GroupCallError | null;
  readonly onJoin: (video: boolean) => void;
  readonly onLeave: () => void;
  readonly onToggle: (kind: "audio" | "video") => void;
}

/** The call line at the top of a Room: start or join, then who is there and the controls. Engineering builds only. */
export function GroupCallBar({ copy, waiting, joined, pending, video, muted, cameraOn, overLimit, peers, error, onJoin, onLeave, onToggle }: GroupCallBarProps) {
  const titleId = useId();
  // Start or Join is replaced by the call's controls, and Leave by Start again: keep the keyboard on the bar.
  const root = useRef<HTMLElement>(null);
  const was = useRef(joined);
  useEffect(() => {
    if (was.current !== joined && focusLost()) root.current?.querySelector<HTMLElement>(".om-call__controls button")?.focus({ preventScroll: true });
    was.current = joined;
  }, [joined]);
  const title = joined ? (peers.length === 0 ? copy.alone : copy.joinedTitle(peers.length + 1)) : waiting > 0 ? copy.inCall(waiting) : null;
  return (
    <section ref={root} className="om-call om-group-call" aria-label={title === null ? copy.region : undefined} aria-labelledby={title === null ? undefined : titleId}>
      {title === null ? null : (
        <div role="status" aria-live="polite" aria-atomic="true">
          <Text as="h2" id={titleId} weight="bold" className="om-call__title"><Icon name={video ? "video" : "phone"} /><bdi>{title}</bdi></Text>
          {pending ? <Text as="p">{copy.preparing}</Text> : null}
        </div>
      )}
      {error === null ? null : <p role="alert">{copy.errors[error]}</p>}
      {joined && overLimit ? <Text as="p">{copy.tooMany}</Text> : null}
      {joined && peers.length > 0 ? (
        <ul className="om-group-call__peers">
          {peers.map((peer) => (
            <li key={peer.device} className="om-group-call__peer">
              {peer.media}
              <Text as="span" weight="bold"><bdi>{peer.name ?? copy.someone}</bdi></Text>
              <Text as="span" size="sm">{copy.peer[peer.state]}</Text>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="om-call__controls">
        {joined ? <>
          <Button variant="quiet" onClick={() => { onToggle("audio"); }}><Icon name="mic" />{muted ? copy.unmute : copy.mute}</Button>
          {video ? <Button variant="quiet" onClick={() => { onToggle("video"); }}><Icon name="video" />{cameraOn ? copy.cameraOff : copy.cameraOn}</Button> : null}
          <Button variant="quiet" onClick={onLeave}>{copy.leave}</Button>
        </> : <>
          <Button variant="quiet" disabled={pending} onClick={() => { onJoin(false); }}><Icon name="phone" />{waiting > 0 ? copy.join : copy.start}</Button>
          <Button variant="quiet" disabled={pending} onClick={() => { onJoin(true); }}><Icon name="video" />{waiting > 0 ? copy.joinVideo : copy.startVideo}</Button>
        </>}
      </div>
      <Text as="p" size="sm">{copy.notAudited}</Text>
    </section>
  );
}
