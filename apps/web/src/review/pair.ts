// SPDX-License-Identifier: MPL-2.0
// The two profiles of a test account, made and connected without any setup screen (ADR-0461): each gets a vault under this browser's own
// key (no passkey prompt) and a name, Tester A invites with "add them without asking", and Tester B accepts.
import { asOperationId, asProfileId, type CoreClient, type DeviceVault, type OperationId, type ProfileExecutionContext, type ProfileId, type CoreIntent } from "@om/platform-api";

export const TESTER_NAMES = ["Tester A", "Tester B"] as const;
const STEP_MS = 60_000;

export interface PairPorts {
  readonly rt: Pick<CoreClient, "dispatch" | "observe" | "query"> & { openProfile(id: ProfileId): Promise<ProfileExecutionContext>; flush(id: ProfileId): unknown };
  readonly vault: DeviceVault;
  readonly registry: { add(id: ProfileId): Promise<unknown> };
}

const operation = (): OperationId => asOperationId(crypto.randomUUID());

/** Dispatches and waits until Core has committed it; a step the Beacon has not answered in a minute fails. */
async function commit(rt: PairPorts["rt"], ctx: ProfileExecutionContext, intent: CoreIntent): Promise<void> {
  const handle = await rt.dispatch(intent);
  await new Promise<void>((resolve, reject) => {
    const st: { done: boolean; unsubscribe?: () => void } = { done: false }; // observe may answer before it returns
    const finish = (error?: Error): void => {
      st.done = true;
      clearTimeout(timer);
      st.unsubscribe?.();
      if (error === undefined) resolve(); else reject(error);
    };
    const timer = setTimeout(() => { finish(new Error("no answer")); }, STEP_MS);
    st.unsubscribe = rt.observe(ctx, handle.operationId, (o) => {
      if (st.done || o.kind === "PendingNetwork" || o.kind === "PendingReconciliation") return;
      finish(o.kind === "Committed" ? undefined : new Error(o.kind));
    });
    if (st.done) st.unsubscribe();
  });
}

/** Returns the two profile ids, A first. Both are open, registered and connected. */
export async function makeTesterPair({ rt, vault, registry }: PairPorts): Promise<readonly [ProfileId, ProfileId]> {
  const make = async (name: string): Promise<ProfileExecutionContext> => {
    const id = asProfileId("p-" + Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join(""));
    const ctx = await rt.openProfile(id);
    if (!(await vault.createProfileVault(id, { wrapping: "device-key" })).ok) throw new Error("no vault");
    await registry.add(id); // recorded as soon as there is something to clear up after an interrupted attempt
    await commit(rt, ctx, { kind: "CreateIdentityProfile", ctx, operationId: operation(), label: name });
    return ctx;
  };
  const a = await make(TESTER_NAMES[0]);
  const b = await make(TESTER_NAMES[1]);
  const invite = operation();
  await commit(rt, a, { kind: "CreateInvite", ctx: a, operationId: invite });
  const view = await rt.query({ kind: "GetInvite", ctx: a, operationId: invite });
  if (!view) throw new Error("no invite");
  await commit(rt, a, { kind: "SetInviteAutoAccept", ctx: a, operationId: operation(), inviteOperationId: view.operationId, enabled: true });
  await commit(rt, b, { kind: "AcceptInvitation", ctx: b, operationId: operation(), link: view.link });
  for (const deadline = Date.now() + STEP_MS; ;) {
    const lists = await Promise.all([a, b].map((ctx) => rt.query({ kind: "GetConversationList", ctx })));
    if (lists.every((l) => l.some((c) => c.relationship === "active"))) break;
    if (Date.now() > deadline) throw new Error("not connected");
    void rt.flush(a.profileId);
    void rt.flush(b.profileId);
    await new Promise((r) => setTimeout(r, 500));
  }
  return [a.profileId, b.profileId];
}
