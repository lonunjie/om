// SPDX-License-Identifier: MPL-2.0
// The other half of the walk to the Home Screen (ADR-UIUX-0029): the app's first screen takes the invitation copied in the
// browser. The clipboard is read only when the person taps, and iOS asks them too.
import { useState } from "react";
import { Button } from "@om/ui";
import { iosPasteCopy as c } from "../copy/en";
import { fragmentFromPaste } from "./openedLink";

export function PasteInvite({ onOpened, read = () => navigator.clipboard.readText() }: { readonly onOpened: () => void; readonly read?: () => Promise<string> }) {
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  /** Hands the link to the same intake an opened link goes through. */
  const open = (words: string): boolean => {
    const fragment = fragmentFromPaste(words);
    if (fragment === null) return false;
    window.location.hash = fragment;
    onOpened();
    return true;
  };
  const paste = (): void => {
    let pasted: Promise<string>;
    try { pasted = read(); } catch { setAsking(true); return; }
    void pasted.then((words) => { if (!open(words)) { setAsking(true); setBad(words.trim() !== ""); } }, () => { setAsking(true); });
  };
  return (
    <div className="om-paste-invite">
      {asking ? (
        <form onSubmit={(e) => { e.preventDefault(); setBad(!open(text)); }}>
          <label>{c.label}<input type="text" value={text} autoComplete="off" spellCheck={false} onChange={(e) => { setText(e.target.value); setBad(false); }} /></label>
          {bad ? <p role="alert">{c.bad}</p> : null}
          <Button variant="primary" type="submit">{c.open}</Button>
        </form>
      ) : <Button onClick={paste}>{c.button}</Button>}
    </div>
  );
}
