// Any emoji as a reaction (ADR-UIUX-0025): the person's own on top, a short list by kind, and a box where the keyboard's own
// emoji can be typed. No emoji data is downloaded and nothing typed here is sent but the one picked.
import { useContext, useState } from "react";
import { Sheet } from "../shell/layout/Sheet";
import { Button } from "../shell/primitives/Button";
import type { ConversationCopy } from "./copy";
import { EMOJI_GROUPS } from "./emojiList";
import { EmojiUseContext, firstEmoji, ownEmoji } from "./emojiUse";

export function EmojiSheet({ copy, set, isMine, onPick, onClose }: {
  readonly copy: ConversationCopy["react"]["any"];
  /** Accessible name of one choice. */
  readonly set: (key: string) => string;
  readonly isMine: (key: string) => boolean;
  readonly onPick: (key: string, present: boolean) => void;
  readonly onClose: () => void;
}) {
  const use = useContext(EmojiUseContext);
  const [typed, setTyped] = useState("");
  const recent = use === null ? [] : ownEmoji(use.history, 24, Date.now(), []);
  const pick = (key: string, present: boolean): void => { onClose(); onPick(key, present); };
  const grid = (keys: readonly string[]) => (
    <div className="om-emoji__grid">
      {keys.map((key) => (
        <button key={key} type="button" className="om-react__choice" aria-label={set(key)} aria-pressed={isMine(key)} onClick={() => { pick(key, !isMine(key)); }}>
          <span aria-hidden="true">{key}</span>
        </button>
      ))}
    </div>
  );
  return (
    <Sheet title={copy.title} closeLabel={copy.close} onClose={onClose}>
      <div className="om-emoji">
        <input
          type="text" className="om-emoji__input" aria-label={copy.input} placeholder={copy.input} autoComplete="off" value={typed}
          onChange={(e) => {
            const found = firstEmoji(e.target.value);
            if (found === null) setTyped(e.target.value); else pick(found, true);
          }}
        />
        {recent.length === 0 || use === null ? null : (
          <section aria-label={copy.recent}>
            <h3 className="om-emoji__head">{copy.recent}</h3>
            {grid(recent)}
            <Button variant="quiet" onClick={() => { use.clear(); }}>{copy.clear}</Button>
          </section>
        )}
        {EMOJI_GROUPS.map((keys, i) => (
          <section key={copy.groups[i]} aria-label={copy.groups[i]}>
            <h3 className="om-emoji__head">{copy.groups[i]}</h3>
            {grid(keys)}
          </section>
        ))}
      </div>
    </Sheet>
  );
}
