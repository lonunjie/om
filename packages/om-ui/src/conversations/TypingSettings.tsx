import { useEffect, useId, useState } from "react";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import type { TypingPrefsView, TypingService } from "./typing";

type Shown = { readonly phase: "loading" } | { readonly phase: "ready"; readonly prefs: TypingPrefsView } | { readonly phase: "failed" };

/**
 * The two typing switches (ADR-0288): each direction on its own, both off unless turned on. The switches show what Core holds,
 * never the tap. Under Maximum Privacy, Core asks for a separate step that says activity timing is shared before either turns on.
 */
export function TypingSettings({ service, copy }: { readonly service: TypingService; readonly copy: ConversationCopy["contact"]["typing"] }) {
  const [shown, setShown] = useState<Shown>({ phase: "loading" });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ask, setAsk] = useState<{ readonly prefs: TypingPrefsView; readonly ticket: number } | null>(null);
  const sendHint = useId();
  const showHint = useId();
  useEffect(() => {
    let live = true;
    service.prefs().then((prefs) => { if (live) setShown({ phase: "ready", prefs }); }, () => { if (live) setShown({ phase: "failed" }); });
    return () => { live = false; };
  }, [service]);

  if (shown.phase === "loading") return null;
  const prefs = shown.phase === "ready" ? shown.prefs : null;
  const change = (next: TypingPrefsView, ticket?: number): void => {
    setBusy(true);
    setFailed(false);
    service.set(next, ticket).then((r) => {
      if ("acknowledgementNeeded" in r) { setAsk({ prefs: next, ticket: r.ticket }); return; }
      setAsk(null);
      setShown({ phase: "ready", prefs: r.prefs });
    }, () => { setFailed(true); }).finally(() => { setBusy(false); });
  };
  const locked = busy || prefs === null || ask !== null;
  return (
    <section className="om-contact__typing" aria-label={copy.heading}>
      <Text as="h3" size="md" weight="bold">{copy.heading}</Text>
      <Text as="p" size="sm" tone="secondary">{copy.scope}</Text>
      <label className="om-contact__calls">
        <input type="checkbox" role="switch" checked={prefs?.send === true} disabled={locked} aria-describedby={sendHint}
          onChange={(e) => { if (prefs) change({ ...prefs, send: e.target.checked }); }} />
        {" "}<Text as="span" weight="bold">{copy.sendLabel}</Text>
      </label>
      <Text as="p" size="sm" tone="secondary" id={sendHint}>{copy.sendHint}</Text>
      <label className="om-contact__calls">
        <input type="checkbox" role="switch" checked={prefs?.show === true} disabled={locked} aria-describedby={showHint}
          onChange={(e) => { if (prefs) change({ ...prefs, show: e.target.checked }); }} />
        {" "}<Text as="span" weight="bold">{copy.showLabel}</Text>
      </label>
      <Text as="p" size="sm" tone="secondary" id={showHint}>{copy.showHint}</Text>
      {ask === null ? null : (
        <div role="group" className="om-settings__confirm">
          <Text as="p" role="alert">{copy.maximumWarning}</Text>
          <Button disabled={busy} onClick={() => { change(ask.prefs, ask.ticket); }}>{copy.maximumConfirm}</Button>
          <Button variant="quiet" disabled={busy} onClick={() => { setAsk(null); }}>{copy.keepOff}</Button>
        </div>
      )}
      {failed || shown.phase === "failed" ? <p className="om-settings__status" role="alert">{copy.failed}</p> : null}
    </section>
  );
}
