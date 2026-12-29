import { useEffect, useRef, useState } from "react";
import type { IntroductionRequest, OutcomeClass } from "@om/platform-api";
import { heldFor, hold, type Choice, type Held, type HoldStore } from "./heldChoices";
import { useReducedMotion } from "../shell/theme/useReducedMotion";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import { PatternAvatar } from "../groups/PatternAvatar";
import type { Named, SameName } from "../groups/sameName";
import { requestCollision, requestLine, type SameNameCopy } from "./nameCues";
import type { ConversationCopy } from "./copy";
import type { ConversationServices } from "./services";
import { focusLost } from "../shell/primitives/focus";
import "./conversations.css";
import "../groups/groups.css";

export interface MessageRequestProps {
  readonly services: ConversationServices;
  /** Only the view-model fields are shown; nothing else from the unknown sender is rendered. */
  readonly request: IntroductionRequest;
  readonly copy: ConversationCopy;
  /** Ignore is local presentation (no Core intent). */
  readonly onIgnore: (requestId: string) => void;
  /** The shown names of your contacts (nickname else their own name). With these and `sameNameCopy`, a request whose name equals or looks like one of them says so, calmly, before you accept (ADR-0197). */
  readonly contacts?: readonly Named[];
  /** A collision already computed for the visible introduction list. */
  readonly sameName?: SameName | null;
  readonly sameNameCopy?: SameNameCopy;
  readonly onResolved?: (action: "accept" | "block", outcome: OutcomeClass) => void;
  /** Block was pressed or Report confirmed: it is applied at once, and the host shows the way back (ADR-0362). */
  readonly onBlocking?: (requestId: string, reported: boolean) => void;
  /** How long Accept waits before anything is sent, with an Undo button meanwhile (ADR-0360, ADR-0362). 0 sends at once. */
  readonly holdMs?: number;
  /** Where a choice not yet sent is kept, so that closing OM does not lose it. */
  readonly holdStore?: HoldStore;
}

type Phase = "idle" | "confirm_report" | "held" | "busy" | "done";

/**
 * Undo, with its time drawn on the button (ADR-0361): a muted gray button whose disabled look sweeps in from the start of the line, so it
 * looks fully disabled when the choice is sent, then fades. With motion reduced it stays still and shows the seconds left.
 */
function UndoButton({ held, label, onUndo }: { readonly held: Held; readonly label: string; readonly onUndo: () => void }) {
  const calm = useReducedMotion();
  // Fixed when shown: a card that comes back halfway through starts its sweep halfway.
  const [elapsed] = useState(() => Math.max(0, held.ms - (held.dueAt - Date.now())));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!calm) return;
    const t = setInterval(() => { setNow(Date.now()); }, 250);
    return () => { clearInterval(t); };
  }, [calm]);
  // The sweep ends a moment early, so the fully disabled button can fade before it goes.
  const fade = Math.min(300, held.ms);
  return (
    <span className="om-undo" data-choice={held.choice} data-calm={calm ? "" : undefined} style={calm ? undefined : { animationDuration: `${String(fade)}ms`, animationDelay: `${String(held.ms - fade - elapsed)}ms` }}>
      <Button onClick={onUndo}>
        <span className="om-undo__face">
          {label}
          {calm ? <span className="om-undo__left" aria-hidden="true">{Math.max(1, Math.ceil((held.dueAt - now) / 1000))}</span> : null}
        </span>
        {calm ? null : <span className="om-undo__face om-undo__fill" aria-hidden="true" style={{ animationDuration: `${String(held.ms - fade)}ms`, animationDelay: `-${String(elapsed)}ms` }}>{label}</span>}
      </Button>
    </span>
  );
}

/** Undo with no clock on it, for what can be taken back at any time (ADR-0362). The same quiet gray button as the timed one. */
export function QuietUndo({ label, onUndo }: { readonly label: string; readonly onUndo: () => void }) {
  return (
    <span className="om-undo" data-calm="">
      <Button onClick={onUndo}><span className="om-undo__face">{label}</span></Button>
    </span>
  );
}

export function MessageRequest({ services, request, copy, contacts, sameName, sameNameCopy, onIgnore, onResolved, onBlocking, holdMs = 0, holdStore }: MessageRequestProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [status, setStatus] = useState<string | null>(null);
  const [reported, setReported] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const c = copy.request;
  const same = sameName ?? (contacts === undefined ? null : requestCollision(request.id, request.displayName, contacts));

  const report = services.reportForm;
  const undoRef = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const resolved = useRef(onResolved);
  resolved.current = onResolved;

  /** Shows a held choice until it is sent and answered; also picks one up again after moving around OM. */
  const follow = (h: Held): void => {
    setHeld(h);
    setStatus(null);
    setPhase(h.sent() ? "busy" : "held");
    void h.started.then(() => { if (mounted.current) setPhase("busy"); });
    void h.settled.then((result) => {
      if (!mounted.current) return;
      if (result.kind === "failed") { setPhase("idle"); setStatus(c.failed); return; }
      const { outcome } = result;
      resolved.current?.(h.choice === "accept" ? "accept" : "block", outcome);
      switch (outcome.kind) {
        case "Committed": setPhase("done"); if (h.choice === "report") setReported(true); else setStatus(c.done); break;
        case "Rejected": setPhase("idle"); setStatus(c.rejected[outcome.reason]); break;
        case "NeedsUserAction": setPhase("idle"); setStatus(c.failed); break;
        default: setPhase("done"); setStatus(c.pending); break;
      }
    });
  };
  useEffect(() => {
    const h = heldFor(services.client, request.id);
    if (h !== undefined) follow(h);
  }, [services.client, request.id]);
  // The button just pressed is gone: put the keyboard and screen reader on what replaced it.
  useEffect(() => { if (phase === "held") undoRef.current?.querySelector("button")?.focus(); }, [phase]);
  // The same for the report question (its Cancel) and back to Report when it is called off.
  const card = useRef<HTMLElement>(null);
  const asking = useRef(false);
  useEffect(() => {
    if (phase === "confirm_report") card.current?.querySelector<HTMLElement>(".om-request__confirm button")?.focus({ preventScroll: true });
    else if (phase === "idle" && asking.current && focusLost()) card.current?.querySelector<HTMLElement>("[data-report]")?.focus({ preventScroll: true });
    asking.current = phase === "confirm_report";
  }, [phase]);

  // Only accept waits: it tells the other person something and cannot be called back. Blocking sends nothing and can be undone.
  const choose = (next: Choice): void => {
    if (next !== "accept") onBlocking?.(request.id, next === "report");
    follow(hold(services, request, next, next === "accept" ? holdMs : 0, holdStore));
  };
  const undo = (): void => { if (heldFor(services.client, request.id)?.undo() === true) { setHeld(null); setPhase("idle"); } };

  const idle = phase === "idle";
  return (
    <section ref={card} className="om-request" aria-label={c.heading}>
      <Text as="h3" size="md" weight="bold">{c.heading}</Text>
      {same === null || sameNameCopy === undefined ? null : <PatternAvatar seed={request.id} />}
      <Text as="p" className="om-request__sender"><bdi>{same === null || sameNameCopy === undefined ? request.displayName : sameNameCopy.of(request.displayName, same.index, same.of)}</bdi> <span className="om-request__unknown">{c.unknownSender}</span>{request.verification === "unverified" ? <> <span className="om-request__unverified" data-verification="unverified">{c.unverified}</span></> : null}</Text>
      {same === null || sameNameCopy === undefined ? null : <Text as="p" size="sm" tone="secondary" className="om-group-samename" data-samename={same.kind}><bdi>{requestLine(sameNameCopy, same)}</bdi></Text>}
      {request.introducedBy === undefined ? null : <Text as="p" weight="bold" className="om-request__introduced"><bdi>{c.introducedBy(request.introducedBy)}</bdi></Text>}
      <Text as="p" size="sm" tone="secondary">{request.viaContactCard === true ? c.cardHint : request.viaAddress === true ? c.addressHint : c.hint}</Text>
      {phase === "held" && held?.choice === "accept" ? (
        <div ref={undoRef} className="om-request__held">
          <p className="om-request__holding" role="status">{c.added}</p>
          <UndoButton held={held} label={c.undo} onUndo={undo} />
        </div>
      ) : phase === "confirm_report" && report !== undefined ? (
        <div role="group" aria-label={c.reportPrompt} className="om-request__confirm">
          <Text as="p">{c.reportPrompt}</Text>
          <Button variant="primary" onClick={() => { setPhase("idle"); }}>{c.blockCancel}</Button>
          <Button variant="danger" onClick={() => { choose("report"); }}>{c.reportConfirm}</Button>
        </div>
      ) : reported && report !== undefined ? (
        <div role="status" className="om-request__confirm">
          <Text as="p">{c.reportDone}</Text>
          {/* A plain link the person opens: no chat content, no prefilled fields (ADR-0017). */}
          <a href={report} target="_blank" rel="noopener noreferrer">{c.reportLink}</a>
        </div>
      ) : (
        <div className="om-request__actions">
          <Button variant="primary" disabled={!idle} onClick={() => { choose("accept"); }}>{c.accept}</Button>
          <Button disabled={!idle} onClick={() => { onIgnore(request.id); }}>{c.ignore}</Button>
          <Button variant="quiet" disabled={!idle} onClick={() => { choose("block"); }}>{c.block}</Button>
          {report === undefined ? null : <Button variant="quiet" disabled={!idle} data-report="" onClick={() => { setPhase("confirm_report"); }}>{c.report}</Button>}
        </div>
      )}
      {status === null ? null : <p className="om-request__status" role="status">{status}</p>}
    </section>
  );
}
