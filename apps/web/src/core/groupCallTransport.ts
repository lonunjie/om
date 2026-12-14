import { createSfuParticipantClient } from "@om/provider-http";
import { browserMeshEnvironment, GroupCallMesh, type ForwardOpener, type GroupMeshFacts, type MeshIcePolicy } from "@om/web-platform/mesh";
import workerAsset from "@om/web-platform/group-sframe-worker?worker&url";

const workerUrl = new URL(workerAsset, import.meta.url);
type WorkerPolicy = { createScriptURL: (url: string) => unknown };
let policy: WorkerPolicy | undefined;

function startWorker(): Worker {
  const types = (globalThis as { trustedTypes?: { createPolicy(name: string, rules: WorkerPolicy): WorkerPolicy } }).trustedTypes;
  if (workerUrl.origin !== location.origin) throw new Error("Invalid media worker origin");
  policy ??= types?.createPolicy("om-group-call-worker", {
    createScriptURL(url) {
      if (url !== workerUrl.href) throw new Error("Invalid media worker URL");
      return url;
    },
  });
  return new Worker((policy?.createScriptURL(workerUrl.href) ?? workerUrl.href) as string);
}

/** A seat in the host's forwarding room (ADR-0305 rule 2); no admission secret, and never a Home on a private address. */
const openSeat: ForwardOpener = ({ home, roomId, capability }) =>
  createSfuParticipantClient(home, roomId, capability, { fetch: (input, init) => fetch(input, init), timeoutMs: 15_000 });

export function createGroupCallMesh(me: string, facts: GroupMeshFacts, ice: MeshIcePolicy): GroupCallMesh {
  return new GroupCallMesh(browserMeshEnvironment(startWorker), me, facts, ice, openSeat);
}
