import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import type { NearbyLinkAttempt, NearbyLinkService, NearbyLinkStep } from "./nearby";
import { PartCollector, readPart, splitCode } from "./nearbyParts";

type Copy = ConversationCopy["contact"]["nearby"]["connect"];

type Phase =
  | { readonly kind: "idle" }
  | { readonly kind: "choose" }
  | { readonly kind: "running"; readonly first: "show" | "scan"; readonly code: string | null; readonly given: boolean; readonly end: NearbyLinkStep | null };

/**
 * "Connect now" under the same-Wi-Fi switch (ADR-0325). Two people side by side pass two codes: one shows, the other scans,
 * then the other way round. Paste is there for a device with no camera. Every failure says what to do next in plain words;
 * the codes work only for this contact, so nothing here asks the person to judge a code.
 */
export function NearbyConnect({ link, conversationId, copy }: { readonly link: NearbyLinkService; readonly conversationId: string; readonly copy: Copy }) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const attempt = useRef<NearbyLinkAttempt | null>(null);
  useEffect(() => () => { attempt.current?.cancel(); }, []);

  const begin = (first: "show" | "scan"): void => {
    attempt.current?.cancel();
    const a = link.start(conversationId, first);
    attempt.current = a;
    setPhase({ kind: "running", first, code: null, given: false, end: null });
    a.onStep((step) => {
      if (attempt.current !== a) return;
      setPhase((p) => p.kind !== "running" ? p : step.kind === "show" ? { ...p, code: step.code } : { ...p, end: step });
    });
  };
  const stop = (): void => {
    attempt.current?.cancel();
    attempt.current = null;
    setPhase({ kind: "idle" });
  };

  if (phase.kind === "idle") {
    return <div className="om-contact__connect"><Button variant="secondary" onClick={() => { setPhase({ kind: "choose" }); }}>{copy.open}</Button></div>;
  }
  if (phase.kind === "choose") {
    return (
      <div className="om-contact__connect" role="group" aria-label={copy.open}>
        <Text as="p" size="sm">{copy.intro}</Text>
        <div className="om-contact__actions">
          <Button variant="primary" onClick={() => { begin("show"); }}>{copy.showFirst}</Button>
          <Button variant="primary" onClick={() => { begin("scan"); }}>{copy.scanFirst}</Button>
          <Button variant="secondary" onClick={stop}>{copy.cancel}</Button>
        </div>
      </div>
    );
  }

  const { end } = phase;
  if (end !== null) {
    const text = end.kind === "connected" ? copy.connected
      : end.kind === "failed" ? (end.reason === "wrong_code" ? copy.wrongCode : end.reason === "not_allowed" ? copy.notAllowed : copy.connection)
      : "";
    return (
      <div className="om-contact__connect" role="group" aria-label={copy.open}>
        <p className="om-settings__status" role={end.kind === "connected" ? "status" : "alert"}>{text}</p>
        <div className="om-contact__actions">
          {end.kind === "failed" ? <Button variant="primary" onClick={() => { setPhase({ kind: "choose" }); }}>{copy.tryAgain}</Button> : null}
          <Button variant="secondary" onClick={() => { attempt.current = null; setPhase({ kind: "idle" }); }}>{copy.close}</Button>
        </div>
      </div>
    );
  }

  const give = (code: string): boolean => {
    const a = attempt.current;
    if (a === null || !a.give(code)) return false;
    setPhase((p) => p.kind === "running" ? { ...p, given: true } : p);
    return true;
  };
  // The code to show: at once when this device goes first; after theirs was read when it answers.
  const showing = phase.code !== null;
  const needTheirs = !phase.given;
  const shown = showing && !(phase.first === "show" && phase.given);
  const waiting = phase.first === "show" ? !showing || !needTheirs : !needTheirs && !showing;
  return (
    <div className="om-contact__connect" role="group" aria-label={copy.open}>
      {shown ? <ShowCode link={link} code={phase.code} hint={phase.first === "show" ? copy.showHint : copy.showBack} copy={copy} /> : null}
      {needTheirs && (phase.first === "scan" || showing) ? (
        <ReadCode link={link} copy={copy} lead={phase.first === "show" ? copy.readTheirs : null} give={give} />
      ) : null}
      {waiting ? <p className="om-settings__status" role="status">{copy.waiting}</p> : null}
      <div className="om-contact__actions"><Button variant="secondary" onClick={stop}>{copy.cancel}</Button></div>
    </div>
  );
}

function ShowCode({ link, code, hint, copy }: { readonly link: NearbyLinkService; readonly code: string; readonly hint: string; readonly copy: Copy }) {
  const [copied, setCopied] = useState(false);
  const textId = useId();
  const parts = splitCode(code);
  const [at, setAt] = useState(0);
  const i = parts.length === 0 ? 0 : at % parts.length;
  const qr = parts.length === 0 ? null : link.renderQr?.(parts[i] ?? code) ?? null;
  const copyText = (): void => {
    const clip = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clip === undefined) return;
    clip.writeText(code).then(() => { setCopied(true); }, () => { setCopied(false); });
  };
  return (
    <div className="om-contact__code">
      <Text as="p" size="sm" weight="bold">{hint}</Text>
      {qr === null ? null : <div className="om-contact__qr">{qr}</div>}
      {qr === null || parts.length < 2 ? null : (
        <div className="om-contact__actions">
          <Text as="span" size="sm" role="status">{copy.part(i + 1, parts.length)}</Text>
          <Button variant="secondary" onClick={() => { setAt(i + 1); }}>{copy.nextPart}</Button>
        </div>
      )}
      <label htmlFor={textId}><Text as="span" size="sm" tone="secondary">{copy.codeLabel}</Text></label>
      <textarea id={textId} readOnly rows={3} value={code} spellCheck={false} onFocus={(e) => { e.currentTarget.select(); }} />
      <Text as="p" size="sm" tone="secondary">{copy.noCamera}</Text>
      <div className="om-contact__actions">
        <Button variant="secondary" onClick={copyText}>{copy.copyCode}</Button>
        {copied ? <Text as="span" size="sm" role="status">{copy.copied}</Text> : null}
      </div>
    </div>
  );
}

function ReadCode({ link, copy, lead, give }: { readonly link: NearbyLinkService; readonly copy: Copy; readonly lead: string | null; readonly give: (code: string) => boolean }) {
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const pasteId = useId();
  const [got, setGot] = useState<{ readonly have: number; readonly total: number } | null>(null);
  const collector = useRef(new PartCollector());
  const { scanQr } = link;
  const use = (text: string): void => {
    const part = readPart(text);
    if (part === null) { setGot(null); setBad(!give(text)); return; }
    const whole = collector.current.add(part);
    setGot(collector.current.progress());
    setBad(false);
    if (whole !== null) setBad(!give(whole));
  };
  return (
    <div className="om-contact__code">
      {lead === null ? null : <Text as="p" size="sm" weight="bold">{lead}</Text>}
      {scanQr === undefined ? null : (
        <div className="om-contact__actions">
          <Button variant="primary" onClick={() => { void scanQr().then((got) => { if (got !== null) use(got); }); }}>{copy.scan}</Button>
        </div>
      )}
      {got === null ? null : <p className="om-settings__status" role="status">{copy.gotPart(got.have, got.total)}</p>}
      <form className="om-contact__form" onSubmit={(e) => { e.preventDefault(); if (text.trim() !== "") use(text); }}>
        <label htmlFor={pasteId}><Text as="span" size="sm" weight="bold">{copy.pasteLabel}</Text></label>
        <textarea id={pasteId} rows={3} value={text} spellCheck={false} autoComplete="off" aria-invalid={bad} onChange={(e) => { setText(e.target.value); setBad(false); }} />
        <div className="om-contact__actions"><Button type="submit" variant="secondary" disabled={text.trim() === ""}>{copy.pasteUse}</Button></div>
      </form>
      {bad ? <p className="om-settings__status" role="alert">{copy.notACode}</p> : null}
    </div>
  );
}
