import { useState, type ReactNode } from "react";
import { parseDeviceLink } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { JoinCopy } from "./copy";
import { FocusHeading } from "./FocusHeading";
import "./devices.css";

export interface LinkFormProps {
  readonly copy: JoinCopy;
  /** Opens the camera only from the click. Without it, typing or pasting the link is the only path. */
  readonly scanQr?: () => Promise<string | null>;
  /** A link of the right shape. Nothing has been asked of anyone yet. */
  readonly onLink: (link: string) => void;
  readonly onCancel: () => void;
  readonly busy: boolean;
  /** What came of the last link, under the form. */
  readonly children?: ReactNode;
}

/** The page where the new device takes the link the other device shows: scan it, or type it. */
export function LinkForm({ copy, scanQr, onLink, onCancel, busy, children }: LinkFormProps) {
  const [pasted, setPasted] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const take = (text: string): void => {
    const parsed = parseDeviceLink(text);
    if (!parsed.ok) { setNote(copy.parseError[parsed.reason]); return; }
    setNote(null);
    onLink(text);
  };
  const scan = async (): Promise<void> => {
    if (!scanQr) return;
    const payload = await scanQr();
    if (payload === null) { setNote(copy.scanNothing); return; }
    take(payload);
  };
  return (
    <section className="om-settings__step" aria-labelledby="om-join-h">
      <FocusHeading id="om-join-h">{copy.heading}</FocusHeading>
      <Text as="p">{copy.body}</Text>
      {scanQr ? <div className="om-settings__actions"><Button variant="primary" disabled={busy} onClick={() => { void scan(); }}>{copy.scan}</Button></div> : null}
      <form className="om-settings__form" onSubmit={(e) => { e.preventDefault(); take(pasted); }}>
        <label className="om-settings__field">
          <span>{copy.pasteLabel}</span>
          <input
            type="text" className="om-settings__input" value={pasted} aria-describedby="om-join-hint" inputMode="url"
            autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
            onChange={(e) => { setPasted(e.target.value); }}
          />
        </label>
        <Text as="p" size="sm" tone="secondary" id="om-join-hint">{copy.pasteHint}</Text>
        <div className="om-settings__actions">
          <Button type="submit" variant={scanQr ? "secondary" : "primary"} disabled={busy}>{copy.open}</Button>
          <Button variant="quiet" onClick={onCancel}>{copy.cancel}</Button>
        </div>
      </form>
      {note === null ? null : <p role="alert">{note}</p>}
      {children}
    </section>
  );
}
