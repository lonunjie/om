import { useEffect, useRef } from "react";
import type { GroupId } from "@om/platform-api";
import { GroupCallBar, groupApiOf, type ConversationServices } from "@om/ui";
import { callCopy, groupCallCopy } from "../copy/en";
import type { GroupCallState } from "./useGroupCall";

function PeerMedia({ stream, video, name }: { readonly stream: MediaStream; readonly video: boolean; readonly name: string | null }) {
  const element = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = element.current;
    if (player === null) return;
    player.srcObject = stream;
    void player.play().catch(() => undefined);
    return () => { player.srcObject = null; };
  }, [stream]);
  return <video ref={element} aria-label={name === null ? callCopy.theirVideo : callCopy.videoFrom(name)} playsInline className="om-call__media" hidden={!video} />;
}

/** The call line of the Room on screen, fed by the profile's one group call (engineering builds only). */
export function RoomCallHost({ call, groupId, services }: { readonly call: GroupCallState; readonly groupId: GroupId; readonly services: ConversationServices }) {
  const view = call.view(groupId);
  const here = call.liveGroup === groupId;
  const people = groupApiOf(services)?.get(services.ctx, groupId)?.people ?? [];
  const nameOf = (account: string | null): string | null => account === null ? null : people.find((p) => p.account === account)?.display ?? null;
  return (
    <GroupCallBar
      copy={groupCallCopy}
      waiting={here || view?.joined === true ? 0 : view?.others.length ?? 0}
      joined={here}
      pending={here && call.pending}
      video={here && call.video}
      muted={call.muted}
      cameraOn={call.cameraOn}
      overLimit={here && (view?.others.length ?? 0) > call.peers.length}
      error={here || call.liveGroup === null ? call.error : null}
      peers={here ? call.peers.map((peer) => ({
        device: peer.device,
        name: nameOf(peer.account),
        state: peer.state,
        ...(peer.stream === null ? {} : { media: <PeerMedia stream={peer.stream} video={call.video} name={nameOf(peer.account)} /> }),
      })) : []}
      onJoin={(video) => { call.join(groupId, video); }}
      onLeave={call.leave}
      onToggle={call.toggle}
    />
  );
}
