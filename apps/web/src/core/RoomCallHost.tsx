import { useEffect, useRef } from "react";
import type { GroupId } from "@om/platform-api";
import { GroupCallBar, groupApiOf, type ConversationServices, type GroupCallPeer } from "@om/ui";
import { callCopy, groupCallCopy } from "../copy/en";
import type { GroupCallState } from "./useGroupCall";

function PeerMedia({ stream, video, label, silent }: { readonly stream: MediaStream; readonly video: boolean; readonly label: string; readonly silent: boolean }) {
  const element = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = element.current;
    if (player === null) return;
    player.srcObject = stream;
    void player.play().catch(() => undefined);
    return () => { player.srcObject = null; };
  }, [stream]);
  // Never play this account's own other device: it is the same person's voice, and two devices in one room would echo.
  return <video ref={element} aria-label={label} muted={silent} playsInline className="om-call__media" hidden={!video} />;
}

/** The call line of the Room on screen, fed by the profile's one group call. */
export function RoomCallHost({ call, groupId, services }: { readonly call: GroupCallState; readonly groupId: GroupId; readonly services: ConversationServices }) {
  const view = call.view(groupId);
  const here = call.liveGroup === groupId;
  const people = groupApiOf(services)?.get(services.ctx, groupId)?.people ?? [];
  const nameOf = (account: string | null): string | null => account === null ? null : people.find((p) => p.account === account)?.display ?? null;
  const you = people.find((p) => p.you)?.account ?? null;
  // Who is already there, counted by person: a device with no known account counts as its own.
  const waitingAccounts = here || view?.joined === true ? [] : view?.accounts ?? [];
  const others = waitingAccounts.filter((a) => a === null || a !== you);
  const waiting = others.filter((a, i) => a === null || others.indexOf(a) === i).length;
  const onOtherDevice = you !== null && waitingAccounts.includes(you);
  const shown = here ? call.peers : [];
  const peers: GroupCallPeer[] = shown.map((peer, i) => {
    const other = peer.account === null ? undefined
      : peer.account === you ? "yours" as const
      : shown.findIndex((p) => p.account === peer.account) < i ? "theirs" as const : undefined;
    const name = nameOf(peer.account);
    const label = other === "yours" ? groupCallCopy.yourOtherDeviceVideo
      : name === null ? callCopy.theirVideo : callCopy.videoFrom(other === undefined ? name : `${name}, ${groupCallCopy.otherDevice}`);
    return {
      device: peer.device,
      name,
      state: peer.state,
      ...(other === undefined ? {} : { other }),
      ...(peer.stream === null ? {} : { media: <PeerMedia stream={peer.stream} video={call.video} label={label} silent={other === "yours"} /> }),
    };
  });
  return (
    <GroupCallBar
      copy={groupCallCopy}
      waiting={waiting}
      onOtherDevice={onOtherDevice}
      mutedForOtherDevice={here && call.mutedForOtherDevice}
      joined={here}
      pending={here && call.pending}
      video={here && call.video}
      muted={call.muted}
      cameraOn={call.cameraOn}
      overLimit={here && (view?.others.length ?? 0) > call.peers.length}
      error={here || call.liveGroup === null ? call.error : null}
      peers={peers}
      onJoin={(video) => { call.join(groupId, video); }}
      onLeave={call.leave}
      onToggle={call.toggle}
    />
  );
}
