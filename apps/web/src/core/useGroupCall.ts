// The host side of a Room call (ADR-0293, ADR-0300): one joined call per profile, driven by Core's call view and key changes,
// carried by the direct mesh, or past 4 devices by the forwarding room of a host this device knows (ADR-0305). Core refuses every call step where the build has group calls off (canary.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import type { GroupCallKeyChange, GroupCallView, GroupId } from "@om/platform-api";
import type { CallMediaProvider, SfuOwnerClient } from "@om/provider-http";
import type { GroupCallDriver } from "@om/core-wasm";
import type { GroupCallError, GroupCallPeerState } from "@om/ui";
import { groupApiOf, runGroupAction, type ConversationServices } from "@om/ui";
import type { CallIceConfig, CallMediaKind } from "@om/web-platform/calls";
import { CallTransportError } from "@om/web-platform/calls";
import { MESH_MAX_PEERS, type GroupCallMesh, type MeshIcePolicy } from "@om/web-platform/mesh";
import { addBusyProbe } from "../sw/busy";
import { ForwardHost } from "./groupCallHost";
import { createGroupCallMesh } from "./groupCallTransport";

const TICK_MS = 1000;
type OwnMedia = Awaited<ReturnType<CallMediaProvider["mediaCapabilities"]>>;

interface Live {
  readonly groupId: GroupId;
  readonly mesh: GroupCallMesh;
  /** This device's side as a forwarding host past the direct cap (ADR-0305 rules 1, 4 and 5). */
  readonly host: ForwardHost;
  readonly video: boolean;
  callId: string | null;
}

export interface GroupCallPeerView {
  readonly device: string;
  readonly account: string | null;
  readonly state: GroupCallPeerState;
  readonly stream: MediaStream | null;
}

export interface GroupCallState {
  /** The Room whose call this device has joined, if any. */
  readonly liveGroup: GroupId | null;
  readonly view: (groupId: GroupId) => GroupCallView | undefined;
  readonly peers: readonly GroupCallPeerView[];
  readonly pending: boolean;
  readonly error: GroupCallError | null;
  readonly video: boolean;
  readonly muted: boolean;
  readonly cameraOn: boolean;
  /** This device joined muted because this account was already in the call on another one. */
  readonly mutedForOtherDevice: boolean;
  readonly join: (groupId: GroupId, video: boolean) => void;
  readonly leave: () => void;
  readonly toggle: (kind: CallMediaKind) => void;
}

function wipe(change: GroupCallKeyChange): void {
  if (change.kind === "send" || change.kind === "receive") change.base.fill(0);
  if (change.kind === "forward") change.capability.fill(0);
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** Core lists the call to show first (ADR-0383 decision 5). */
function pick(views: readonly GroupCallView[]): GroupCallView | undefined {
  return views.find((v) => v.joined) ?? views.find((v) => v.others.length > 0);
}

/**
 * Toward a device of an accepted contact the one-to-one call policy applies (direct where the privacy level allows it);
 * toward anyone else only relay candidates with the Home's TURN lease, or none: that device then shows as unreachable.
 */
async function icePolicy(direct: boolean, home: OwnMedia, provider: CallMediaProvider | undefined): Promise<CallIceConfig | undefined> {
  if (direct) return { iceTransportPolicy: "all", iceServers: home?.stun_urls.map((url) => ({ urls: url })) ?? [] };
  if (home === undefined || provider === undefined) return undefined;
  const result = await provider.issueTurn();
  if (result.kind !== "issued") return undefined;
  const { urls, username, credential } = result.lease;
  return { iceTransportPolicy: "relay", iceServers: [{ urls: [...urls], username, credential }] };
}

export function useGroupCall(services: ConversationServices, driver: GroupCallDriver | undefined, provider: CallMediaProvider | undefined): GroupCallState | undefined {
  const { ctx, client } = services;
  const live = useRef<Live | null>(null);
  const [views, setViews] = useState<ReadonlyMap<string, GroupCallView>>(new Map());
  // The mesh's candidate policy and the join read the newest view, never the one of the render that started the call.
  const latest = useRef<ReadonlyMap<string, GroupCallView>>(views);
  const [liveGroup, setLiveGroup] = useState<GroupId | null>(null);
  const [peerStates, setPeerStates] = useState<ReadonlyMap<string, GroupCallPeerState>>(new Map());
  const [streams, setStreams] = useState<ReadonlyMap<string, MediaStream>>(new Map());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<GroupCallError | null>(null);
  const [muted, setMuted] = useState(false);
  const [cameraOn, setCameraOn] = useState(true);
  const [mutedForOtherDevice, setMutedForOtherDevice] = useState(false);
  const privacy = useRef<"direct" | "private">("private");
  const ownMedia = useRef<OwnMedia>(undefined);
  const ownRooms = useRef<SfuOwnerClient | undefined>(undefined);
  const watched = useRef(new Set<GroupId>());
  const me = useRef<string | null>(null);

  const stop = useCallback(() => {
    void live.current?.host.stop();
    live.current?.mesh.close();
    live.current = null;
    setLiveGroup(null);
    setPeerStates(new Map());
    setStreams(new Map());
    setPending(false);
  }, []);

  useEffect(() => {
    if (!driver) return;
    let active = true;
    const offPrivacy = client.subscribe({ kind: "GetPrivacyLevel", ctx }, (level) => { privacy.current = level === "recommended" ? "direct" : "private"; });
    void client.query({ kind: "GetPrivacyLevel", ctx }).then((level) => { if (active) privacy.current = level === "recommended" ? "direct" : "private"; }).catch(() => undefined);
    void provider?.mediaCapabilities().then((media) => { if (active) ownMedia.current = media; }).catch(() => undefined);
    void provider?.forwardingRooms?.().then((rooms) => { if (active) ownRooms.current = rooms; }).catch(() => undefined);
    void client.query({ kind: "GetDevices", ctx }).then((view) => {
      const id = view.devices.find((d) => d.isCurrent)?.id;
      if (active && id !== undefined) me.current = String(id).toLowerCase();
    }).catch(() => undefined);
    return () => { active = false; offPrivacy(); };
  }, [client, ctx, driver, provider]);

  // One step a second while a call is joined or a Room's call is on screen: tick, hand the keys over, follow the view.
  useEffect(() => {
    if (!driver) return;
    let running = false;
    const step = async () => {
      if (running) return;
      running = true;
      try {
        const current = live.current;
        if (current) {
          await driver.tick(ctx).catch(() => undefined);
          const changes = await driver.takeKeys(ctx);
          // Which call this is comes from the joined one only: a Room can have others, and they change too.
          if (current.callId === null) {
            try { current.callId = driver.view(ctx, current.groupId).find((v) => v.joined)?.callId ?? null; } catch { /* stale context */ }
          }
          for (const change of changes) {
            if (live.current === current && change.conversationId === current.groupId && change.callId === current.callId) {
              // A grant from another host: follow it only if that host comes before this one in the host order; a later host's
              // grant while this device hosts is ignored (ADR-0305 rule 5).
              const yielding = change.kind === "forward" && current.host.hosting();
              if (yielding && !current.host.yieldsTo(change.sender, latest.current.get(current.groupId))) { wipe(change); continue; }
              await current.mesh.take(change);
              if (yielding) await current.host.stop();
            } else {
              wipe(change);
            }
          }
        }
        const rooms = new Set<GroupId>([...watched.current, ...(current ? [current.groupId] : [])]);
        const next = new Map<string, GroupCallView>();
        for (const room of rooms) {
          let found: GroupCallView | undefined;
          try { found = pick(driver.view(ctx, room)); } catch { /* stale context */ }
          if (found) next.set(room, found);
        }
        latest.current = next;
        setViews(next);
        if (current && live.current === current) {
          const view = next.get(current.groupId);
          if (view?.joined) {
            current.callId ??= view.callId;
            await current.mesh.sync(view.others);
            // Host only while not following another host's room.
            if (live.current === current && (!current.mesh.forwarded() || current.host.hosting())) await current.host.sync(view, Date.now());
          } else if (current.callId !== null) {
            stop(); // the call ended for this device (left elsewhere, removed, or the Room changed)
          }
        }
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => { void step(); }, TICK_MS);
    void step();
    return () => { clearInterval(timer); };
  }, [ctx, driver, stop]);

  useEffect(() => () => { live.current?.mesh.close(); live.current = null; }, [ctx]);
  // A staged update never restarts the app under a Room call (as for a one-to-one call).
  useEffect(() => addBusyProbe(() => live.current !== null), []);

  const join = useCallback((groupId: GroupId, video: boolean) => {
    if (!driver || pending) return;
    watched.current.add(groupId);
    const own = me.current;
    if (own === null) { setError("connection"); return; }
    const previous = live.current;
    if (previous && previous.groupId !== groupId && previous.callId !== null) {
      void runGroupAction(services, "group-leave-call", { conversationId: previous.groupId, callId: previous.callId }).catch(() => undefined);
    }
    stop();
    setError(null);
    setPending(true);
    setMuted(false);
    setMutedForOtherDevice(false);
    setCameraOn(video);
    // Core's flag, never a display name: a name can come from a pending, closed or blocked relationship (ADR-0300 rule 2).
    const contactOf = (device: string): boolean => {
      const view = latest.current.get(groupId);
      const i = view?.others.indexOf(device) ?? -1;
      return i >= 0 && view?.contacts?.[i] === true;
    };
    const ice: MeshIcePolicy = (device) => icePolicy(contactOf(device) && privacy.current === "direct", ownMedia.current, provider);
    const mesh = createGroupCallMesh(own, {
      describe: async (to, kind, description) => {
        const callId = live.current?.mesh === mesh ? live.current.callId : null;
        if (callId === null) return;
        const api = groupApiOf(services);
        await api?.do(ctx, { kind: "describe_call", conversationId: groupId, callId, to, descriptionKind: kind, description });
      },
      stream: (device, remote) => { setStreams((m) => new Map(m).set(device, remote)); },
      peer: (device, fact) => { setPeerStates((m) => new Map(m).set(device, fact)); },
      failed: (reason) => { if (live.current?.mesh === mesh) { setError(reason); stop(); } },
    }, ice);
    const host = new ForwardHost(own, ownRooms.current, {
      grant: async (to, seat) => {
        const callId = live.current?.mesh === mesh ? live.current.callId : null;
        const api = groupApiOf(services);
        if (callId === null || !api) return;
        const capability = toHex(seat.capability);
        // Core refuses a device that is not this device's own or an accepted contact's; that seat simply stays unused.
        await api.do(ctx, { kind: "forward_call", conversationId: groupId, callId, to, home: seat.home, roomId: seat.roomId, capability, index: seat.index, roster: seat.roster })
          .catch(() => undefined);
      },
      self: async (seat) => {
        const callId = live.current?.mesh === mesh ? live.current.callId : null;
        if (callId === null) return;
        await mesh.take({ kind: "forward", conversationId: groupId, callId, sender: own, ...seat, capability: seat.capability.slice() });
      },
    }, MESH_MAX_PEERS);
    const entry: Live = { groupId, mesh, host, video, callId: null };
    live.current = entry;
    setLiveGroup(groupId);
    void (async () => {
      try {
        await mesh.start(video ? "video" : "audio");
        // A second device of this person in one room would echo: it joins with its microphone off, before anything is sent.
        const you = groupApiOf(services)?.get(ctx, groupId)?.people.find((p) => p.you)?.account;
        if (live.current === entry && you !== undefined && latest.current.get(groupId)?.accounts.includes(you) === true) {
          mesh.setEnabled("audio", false);
          setMuted(true);
          setMutedForOtherDevice(true);
        }
        const callId = latest.current.get(groupId)?.callId;
        const r = await runGroupAction(services, "group-join-call", { conversationId: groupId, ...(callId === undefined ? {} : { callId }), ...(video ? { video: true } : {}) });
        if (live.current !== entry) return;
        if (!r.ok) { setError(r.refused === "unavailable" ? "connection" : "refused"); stop(); return; }
        setPending(false);
      } catch (e) {
        if (live.current !== entry) return;
        setError(e instanceof CallTransportError ? e.reason : "connection");
        stop();
      }
    })();
  }, [ctx, driver, pending, provider, services, stop]);

  const leave = useCallback(() => {
    const current = live.current;
    if (current?.callId != null) void runGroupAction(services, "group-leave-call", { conversationId: current.groupId, callId: current.callId }).catch(() => undefined);
    stop();
  }, [services, stop]);

  const toggle = useCallback((kind: CallMediaKind) => {
    const mesh = live.current?.mesh;
    if (!mesh) return;
    if (kind === "audio") {
      setMutedForOtherDevice(false); // the person has chosen: a later mute is theirs, not this reason
      setMuted((m) => { mesh.setEnabled("audio", m); return !m; });
    }
    else setCameraOn((on) => { mesh.setEnabled("video", !on); return !on; });
  }, []);

  if (!driver) return undefined;
  const liveView = liveGroup === null ? undefined : views.get(liveGroup);
  // Everyone in the call: a direct call connects the lowest DeviceIDs up to the direct limit and shows the rest as unreachable
  // until a host this device knows forwards the call (ADR-0305 "Whose forwarder").
  const seated = (liveView?.others ?? []).map((device, i) => ({ device, account: liveView?.accounts[i] ?? null }))
    .sort((a, b) => (a.device < b.device ? -1 : 1));
  const peers: GroupCallPeerView[] = seated.map(({ device, account }) => ({
    device,
    account,
    state: peerStates.get(device) ?? "connecting",
    stream: streams.get(device) ?? null,
  }));
  return {
    liveGroup,
    view: (groupId) => { watched.current.add(groupId); return views.get(groupId); },
    peers, pending, error, video: live.current?.video ?? false, muted, cameraOn, mutedForOtherDevice, join, leave, toggle,
  };
}
