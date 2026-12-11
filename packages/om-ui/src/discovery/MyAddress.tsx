import { useEffect, useRef, useState } from "react";
import type { AddressView, OperationId } from "@om/platform-api";
import { resolveIntent, settledOutcome } from "../conversations/services";
import type { ConversationServices } from "../conversations/services";
import type { OnboardingPlatform } from "../onboarding/platform";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { DiscoveryCopy } from "./copy";

export interface MyAddressProps {
  readonly services: ConversationServices;
  readonly platform: OnboardingPlatform;
  readonly copy: DiscoveryCopy["mine"];
  readonly settleTimeoutMs?: number;
}

type Status = { readonly kind: "status" | "alert"; readonly text: string } | null;

/**
 * The person's own `name@domain` (ADR-0290): publish one at their Home's domain, copy it, take it down. An address is a
 * reusable invite that anyone who knows it can use, so it is never made without this explicit choice.
 */
export function MyAddress({ services, platform, copy, settleTimeoutMs }: MyAddressProps) {
  const [addresses, setAddresses] = useState<readonly AddressView[]>([]);
  // The list follows Core: a publish, a take-down or a ticket renewal shows up without a reload.
  useEffect(() => {
    let alive = true;
    const q = { kind: "GetAddresses", ctx: services.ctx } as const;
    void services.client.query(q).then((v) => { if (alive) setAddresses(v); }, () => undefined);
    const unsub = services.client.subscribe(q, (v) => { if (alive) setAddresses(v); });
    return () => { alive = false; unsub(); };
  }, [services]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [confirming, setConfirming] = useState<OperationId | null>(null);
  const mounted = useRef(true);
  const abort = useRef(new AbortController());
  useEffect(() => {
    mounted.current = true;
    abort.current = new AbortController();
    const mine = abort.current;
    return () => { mounted.current = false; mine.abort(); };
  }, []);
  const say = (s: Status): void => { if (mounted.current) setStatus(s); };
  const settle = (id: OperationId) => settledOutcome(services, id, { signal: abort.current.signal, ...(settleTimeoutMs !== undefined ? { timeoutMs: settleTimeoutMs } : {}) });

  async function run(actionId: string, params: Record<string, unknown>): Promise<void> {
    setBusy(true);
    try {
      const r = resolveIntent(services, actionId, params);
      if (r.status !== "intent") throw new Error("blocked");
      const { operationId } = await services.client.dispatch(r.intent);
      const outcome = await settle(operationId);
      if (!mounted.current) return;
      if (outcome.kind === "Committed") { say(null); setName(""); }
      else if (outcome.kind === "PendingNetwork" || outcome.kind === "PendingReconciliation") say({ kind: "status", text: copy.queued });
      else if (outcome.kind === "Rejected") say({ kind: "alert", text: copy.rejected[outcome.reason] ?? copy.failed });
      else say({ kind: "alert", text: copy.failed });
    } catch {
      say({ kind: "alert", text: copy.failed });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function publish(): Promise<void> {
    // The name is checked here first with the Home's own domain, so a typo is explained before anything is sent.
    const sample = name.includes("@") ? name : `${name}@example.org`;
    const check = await services.client.query({ kind: "CheckAddress", ctx: services.ctx, text: sample });
    if (check.error !== undefined) { say({ kind: "alert", text: copy.invalid[check.error] }); return; }
    const [local, domain] = name.trim().split("@");
    await run("publish-address", domain === undefined ? { name: local ?? "" } : { name: local ?? "", domain });
  }

  async function copyAddress(view: AddressView): Promise<void> {
    const clipboard = platform.clipboard();
    const r = services.registry.resolve({ actionId: "copy-text", params: { sensitive: false }, ctx: services.ctx, origin: "direct" });
    if (clipboard.state === "unavailable" || r.status !== "platform" || r.request.capability !== "Clipboard") { say({ kind: "alert", text: copy.copyFailed }); return; }
    try {
      const res = await clipboard.api.write(view.address, { sensitive: false });
      say(res === "written" ? { kind: "status", text: copy.copied } : { kind: "alert", text: copy.copyFailed });
    } catch { say({ kind: "alert", text: copy.copyFailed }); }
  }

  return (
    <section className="om-onb__step" aria-labelledby="om-disc-mine-h">
      <Text as="h3" size="md" weight="bold" id="om-disc-mine-h">{copy.heading}</Text>
      <Text as="p" size="sm" tone="secondary">{copy.body}</Text>
      {addresses.map((a) => (
        <div key={a.operationId} className="om-onb__invite">
          <Text as="p" size="sm" weight="bold">{copy.addressLabel}</Text>
          <code className="om-onb__link" translate="no">{a.address}</code>
          {a.wellKnown !== undefined ? (
            <>
              <Text as="p" size="sm" tone="secondary">{copy.wellKnownHelp(a.address.slice(a.address.lastIndexOf("@") + 1))}</Text>
              <code className="om-onb__link" translate="no">{a.wellKnown}</code>
            </>
          ) : null}
          <div className="om-onb__actions">
            <Button disabled={busy} onClick={() => { void copyAddress(a); }}>{copy.copy}</Button>
            {confirming === a.operationId
              ? <Button variant="danger" disabled={busy} onClick={() => { setConfirming(null); void run("unpublish-address", { operationId: a.operationId }); }}>{copy.unpublishConfirm}</Button>
              : <Button variant="quiet" disabled={busy} onClick={() => { setConfirming(a.operationId); }}>{copy.unpublish}</Button>}
          </div>
        </div>
      ))}
      <form className="om-onb__accept" onSubmit={(e) => { e.preventDefault(); void publish(); }}>
        <label className="om-onb__field">
          <span>{copy.nameLabel}</span>
          <input
            type="text" className="om-onb__input" value={name} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} translate="no"
            onChange={(e) => { setName(e.target.value); }}
          />
        </label>
        <Button type="submit" disabled={busy || name.trim() === ""}>{copy.publish}</Button>
      </form>
      {status ? <p className="om-onb__status" role={status.kind === "alert" ? "alert" : "status"}>{status.text}</p> : null}
    </section>
  );
}
