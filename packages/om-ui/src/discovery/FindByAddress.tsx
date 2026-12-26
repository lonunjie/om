import { useEffect, useRef, useState } from "react";
import type { AddressLookupView, OperationId } from "@om/platform-api";
import { resolveIntent, settledOutcome } from "../conversations/services";
import type { ConversationServices } from "../conversations/services";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { DiscoveryCopy } from "./copy";

export interface FindByAddressProps {
  readonly services: ConversationServices;
  readonly copy: DiscoveryCopy["find"];
  /** Called once a request is on its way (or queued on this device). */
  readonly onRequested?: () => void;
  readonly settleTimeoutMs?: number;
}

type Status = { readonly kind: "status" | "alert"; readonly text: string } | null;

/**
 * Find a person by `name@domain` (ADR-0290). Two steps the person sees: a lookup that sends nothing to the person found,
 * then, after they saw who answered (and any warning), the request itself. Nothing is looked up while typing.
 */
export function FindByAddress({ services, copy, onRequested, settleTimeoutMs }: FindByAddressProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [found, setFound] = useState<AddressLookupView | null>(null);
  const mounted = useRef(true);
  const abort = useRef(new AbortController());
  useEffect(() => {
    mounted.current = true;
    abort.current = new AbortController();
    const mine = abort.current;
    return () => { mounted.current = false; mine.abort(); };
  }, []);
  const alive = (): boolean => mounted.current;
  const say = (s: Status): void => { if (mounted.current) setStatus(s); };
  const settle = (id: OperationId) => settledOutcome(services, id, { signal: abort.current.signal, ...(settleTimeoutMs !== undefined ? { timeoutMs: settleTimeoutMs } : {}) });

  async function lookUp(): Promise<void> {
    setFound(null);
    setBusy(true);
    try {
      // Checked on this device first: a typo is explained here, and never reaches any domain.
      const check = await services.client.query({ kind: "CheckAddress", ctx: services.ctx, text });
      if (check.error !== undefined || check.address === undefined) { say({ kind: "alert", text: copy.invalid[check.error ?? "empty"] }); return; }
      const r = resolveIntent(services, "find-address", { address: check.address });
      if (r.status !== "intent") throw new Error("blocked");
      say({ kind: "status", text: copy.searching });
      const { operationId } = await services.client.dispatch(r.intent);
      const outcome = await settle(operationId);
      if (!mounted.current) return;
      if (outcome.kind === "Committed") {
        const view = await services.client.query({ kind: "GetAddressLookup", ctx: services.ctx, operationId });
        if (!alive()) return; // re-read after the await
        if (view === null) { say({ kind: "alert", text: copy.failed }); return; }
        setFound(view);
        say(null);
      } else if (outcome.kind === "Rejected") {
        say({ kind: "alert", text: outcome.reason === "not_found" ? copy.notFound : outcome.reason === "invalid" ? copy.ownAddress : outcome.reason === "unavailable" ? copy.unreachable : copy.failed });
      } else {
        say({ kind: "alert", text: copy.unreachable });
      }
    } catch {
      say({ kind: "alert", text: copy.failed });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function send(view: AddressLookupView): Promise<void> {
    setBusy(true);
    try {
      const r = resolveIntent(services, "request-contact-by-address", { lookupOperationId: view.operationId });
      if (r.status !== "intent") throw new Error("blocked");
      const { operationId } = await services.client.dispatch(r.intent);
      const outcome = await settle(operationId);
      if (!mounted.current) return;
      if (outcome.kind === "Committed") { setFound(null); say({ kind: "status", text: copy.sent }); onRequested?.(); }
      else if (outcome.kind === "PendingNetwork" || outcome.kind === "PendingReconciliation") { setFound(null); say({ kind: "status", text: copy.queued }); onRequested?.(); }
      else if (outcome.kind === "Rejected") say({ kind: "alert", text: copy.rejected[outcome.reason] ?? copy.failed });
      else say({ kind: "alert", text: copy.failed });
    } catch {
      say({ kind: "alert", text: copy.failed });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    // Folded like "Have an invite?", so the first screen stays short; what a lookup reveals is read before "Look up" can be pressed.
    <details className="om-onb__more">
      <summary id="om-disc-find-h">{copy.heading}</summary>
      <Text as="p" size="sm" tone="secondary" id="om-disc-find-privacy">{copy.privacy}</Text>
      <form className="om-onb__accept" onSubmit={(e) => { e.preventDefault(); void lookUp(); }}>
        <label className="om-onb__field">
          <span>{copy.label}</span>
          <input
            type="text" className="om-onb__input" value={text} placeholder={copy.placeholder} inputMode="email" aria-describedby="om-disc-find-privacy"
            autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} translate="no"
            onChange={(e) => { setText(e.target.value); setFound(null); }}
          />
        </label>
        <Button type="submit" disabled={busy}>{copy.search}</Button>
      </form>
      {status ? <p className="om-onb__status" role={status.kind === "alert" ? "alert" : "status"}>{status.text}</p> : null}
      {found ? (
        <div className="om-onb__invite" role="group" aria-label={copy.resultLabel}>
          <Text as="p" weight="bold">{found.label}</Text>
          <Text as="p" size="sm" translate="no">{found.address}</Text>
          <Text as="p" size="sm" tone="secondary">{copy.labelNote}</Text>
          {found.keyChanged ? <p className="om-onb__status" role="alert">{copy.keyChanged}</p> : null}
          {found.looksLike !== undefined ? <p className="om-onb__status" role="alert">{copy.looksLike(found.looksLike)}</p> : null}
          <Button variant="primary" disabled={busy} onClick={() => { void send(found); }}>{copy.send}</Button>
        </div>
      ) : null}
    </details>
  );
}
