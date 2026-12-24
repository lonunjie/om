import { useEffect, useRef } from "react";
import type { OperationId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { JoinCopy } from "./copy";
import { FocusHeading } from "./FocusHeading";
import { LinkForm } from "./LinkForm";
import { OperationStatus, useLiveQuery, useOperation, type SettingsServices } from "./operation";
import "./devices.css";

export interface DeviceLinkRequest { readonly link: string; readonly admissionHash?: string }

export interface JoinWithLinkProps {
  readonly services: SettingsServices;
  readonly copy: JoinCopy;
  /** Opens the camera only from the click. Without it, typing or pasting the link is the only path. */
  readonly scanQr?: () => Promise<string | null>;
  /**
   * The link was already taken before this device was set up, and this device uses the Beacon it names (ADR-0377): ask at once, with the hash
   * of this device's own admission secret for that Beacon.
   */
  readonly request?: DeviceLinkRequest;
  /** The other device approved and this one is linked: the host carries on into the app. */
  readonly onLinked: () => void;
  /** The person turned back before asking, or gave up after a refusal or a timeout. */
  readonly onCancel: () => void;
}

/**
 * New device (deviation D24): type or scan the link the other device shows, then show the same check code and wait. This
 * device never approves itself; only the other device's decision (reported by Core) moves it on.
 */
export function JoinWithLink({ services, copy, scanQr, request, onLinked, onCancel }: JoinWithLinkProps) {
  const op = useOperation(services);
  const asked: OperationId | null = op.state.phase === "observing" && op.state.outcome?.kind !== "Rejected" ? op.state.operationId : null;
  const { run } = op;
  const sent = useRef(false);
  useEffect(() => {
    if (request === undefined || sent.current) return;
    sent.current = true;
    void run("request-device-link", { link: request.link, ...(request.admissionHash === undefined ? {} : { admissionHash: request.admissionHash }) });
  }, [request, run]);

  if (asked !== null) return <Waiting services={services} copy={copy} operationId={asked} onLinked={onLinked} onCancel={onCancel} />;
  // The link was given before, for one Beacon only: another link cannot be tried from here, only from the start.
  if (request !== undefined) return (
    <section className="om-settings__step" aria-labelledby="om-join-h">
      <FocusHeading id="om-join-h">{copy.heading}</FocusHeading>
      <OperationStatus state={op.state} copy={copy.outcome} done="" />
      {op.locked || op.state.phase === "idle" ? null : <div className="om-settings__actions"><Button variant="primary" onClick={onCancel}>{copy.tryAgain}</Button></div>}
    </section>
  );
  return (
    <LinkForm copy={copy} {...(scanQr ? { scanQr } : {})} busy={op.locked} onCancel={onCancel} onLink={(link) => { void run("request-device-link", { link }); }}>
      <OperationStatus state={op.state} copy={copy.outcome} done="" />
    </LinkForm>
  );
}

function Waiting({ services, copy, operationId, onLinked, onCancel }: { readonly services: SettingsServices; readonly copy: JoinCopy; readonly operationId: OperationId; readonly onLinked: () => void; readonly onCancel: () => void }) {
  const live = useLiveQuery(services, { kind: "GetLinkRequest", ctx: services.ctx, operationId }, `join-${operationId}`);
  const request = live.status === "ready" ? live.value.value : null;
  const linked = request?.state === "approved";
  const told = useRef(false);
  useEffect(() => {
    if (linked && !told.current) { told.current = true; onLinked(); }
  }, [linked, onLinked]);
  if (live.status === "failed") return <Text role="alert">{copy.outcome.failed}</Text>;
  if (request === null) return <Text role="status">{copy.outcome.working}</Text>;
  const over = request.state === "rejected" || request.state === "expired";
  return (
    <section className="om-settings__step" aria-labelledby="om-join-h">
      <FocusHeading id="om-join-h">{copy.heading}</FocusHeading>
      <div className="om-devices__code" role="group" aria-labelledby="om-join-code-l">
        <Text as="p" size="sm" weight="bold" id="om-join-code-l">{copy.codeLabel}</Text>
        <output className="om-devices__digits" translate="no">{request.verificationCode}</output>
        <Text as="p" size="sm" tone="secondary">{copy.codeHint}</Text>
      </div>
      <p className="om-devices__state" role={over ? "alert" : "status"} data-state={request.state}>{linked ? copy.joined : copy.state[request.state]}</p>
      {over ? <div className="om-settings__actions"><Button variant="primary" onClick={onCancel}>{copy.tryAgain}</Button></div> : null}
    </section>
  );
}
