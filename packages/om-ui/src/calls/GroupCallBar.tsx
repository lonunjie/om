import { useEffect, useId, useRef, type ReactNode } from "react";
import { focusLost } from "../shell/primitives/focus";
import { Button } from "../shell/primitives/Button";
import { IconButton } from "../shell/primitives/IconButton";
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
  /** This person, on a tile of their own other device. */
  readonly you: string;
  /** Marks a person's further device. Never a device name. */
  readonly otherDevice: string;
  /** The label of the video from this account's own other device. */
  readonly yourOtherDeviceVideo: string;
  /** The call is running and this account's other device is in it; `n` is how many other people are. */
  readonly youElsewhere: (n: number) => string;
  readonly aloneOnTwoDevices: string;
  readonly mutedForOtherDevice: string;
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
  /** Set on a further device of a person: `yours` is this account's own other device, `theirs` another person's second one. */
  readonly other?: "yours" | "theirs";
  /** The host's player for this peer's media, when it has any. */
  readonly media?: ReactNode;
}

export interface GroupCallBarProps {
  readonly copy: GroupCallCopy;
  /** People other than this one already in the Room's call, while this device has not joined it. */
  readonly waiting: number;
  /** This account's other device is in the Room's call, while this one has not joined it. */
  readonly onOtherDevice?: boolean;
  /** This device joined muted because this account was already in the call. */
  readonly mutedForOtherDevice?: boolean;
  readonly joined: boolean;
  readonly pending: boolean;
  readonly video: boolean;
  readonly muted: boolean;
  readonly cameraOn: boolean;
  /** More devices are in the call than are connected (ADR-0300 rule 1, ADR-0305). */
  readonly overLimit: boolean;
  readonly peers: readonly GroupCallPeer[];
  readonly error: GroupCallError | null;
  readonly onJoin: (video: boolean) => void;
  readonly onLeave: () => void;
  readonly onToggle: (kind: "audio" | "video") => void;
}

/** The call line at the top of a Room: start or join, then who is there and the controls. */
export function GroupCallBar({ copy, waiting, onOtherDevice = false, mutedForOtherDevice = false, joined, pending, video, muted, cameraOn, overLimit, peers, error, onJoin, onLeave, onToggle }: GroupCallBarProps) {
  const titleId = useId();
  // Start or Join is replaced by the call's controls, and Leave by Start again: keep the keyboard on the bar.
  const root = useRef<HTMLElement>(null);
  const was = useRef(joined);
  useEffect(() => {
    if (was.current !== joined && focusLost()) root.current?.querySelector<HTMLElement>(".om-call__controls button")?.focus({ preventScroll: true });
    was.current = joined;
  }, [joined]);
  // People, not devices: this one, plus each peer that is not someone's further device.
  const people = 1 + peers.filter((p) => p.other === undefined).length;
  const running = waiting > 0 || onOtherDevice;
  const title = joined
    ? (people > 1 ? copy.joinedTitle(people) : peers.length === 0 ? copy.alone : copy.aloneOnTwoDevices)
    : onOtherDevice ? copy.youElsewhere(waiting) : waiting > 0 ? copy.inCall(waiting) : null;
  // Nobody in a call and nothing to say: one short line, so the messages keep the screen.
  const idle = !joined && title === null && error === null;
  return (
    <section ref={root} className={idle ? "om-call om-group-call om-group-call--idle" : "om-call om-group-call"} aria-label={title === null ? copy.region : undefined} aria-labelledby={title === null ? undefined : titleId}>
      {title === null ? null : (
        <div role="status" aria-live="polite" aria-atomic="true">
          <Text as="h2" id={titleId} weight="bold" className="om-call__title"><Icon name={video ? "video" : "phone"} /><bdi>{title}</bdi></Text>
          {pending ? <Text as="p">{copy.preparing}</Text> : null}
        </div>
      )}
      {error === null ? null : <p role="alert">{copy.errors[error]}</p>}
      {joined && muted && mutedForOtherDevice ? <Text as="p">{copy.mutedForOtherDevice}</Text> : null}
      {joined && overLimit ? <Text as="p">{copy.tooMany}</Text> : null}
      {joined && peers.length > 0 ? (
        <ul className="om-group-call__peers">
          {peers.map((peer) => (
            <li key={peer.device} className="om-group-call__peer">
              {peer.media}
              <Text as="span" weight="bold"><bdi>{peer.other === "yours" ? copy.you : peer.name ?? copy.someone}</bdi></Text>
              {peer.other === undefined ? null : <Text as="span" size="sm">{copy.otherDevice}</Text>}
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
        </> : idle ? <>
          <IconButton label={copy.start} icon={<Icon name="phone" />} disabled={pending} onClick={() => { onJoin(false); }} />
          <IconButton label={copy.startVideo} icon={<Icon name="video" />} disabled={pending} onClick={() => { onJoin(true); }} />
        </> : <>
          <Button variant="quiet" disabled={pending} onClick={() => { onJoin(false); }}><Icon name="phone" />{running ? copy.join : copy.start}</Button>
          <Button variant="quiet" disabled={pending} onClick={() => { onJoin(true); }}><Icon name="video" />{running ? copy.joinVideo : copy.startVideo}</Button>
        </>}
      </div>
      <Text as="p" size="xs" tone="secondary" className="om-group-call__note">{copy.notAudited}</Text>
    </section>
  );
}
