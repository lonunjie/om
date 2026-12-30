// Which emoji this person reacts with (ADR-UIUX-0025), sealed with the identity's other private state and never sent.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { recordEmoji, type EmojiHistory, type EmojiUse } from "@om/ui";

export interface EmojiSync {
  readonly loadEmoji?: (() => Promise<EmojiHistory>) | undefined;
  readonly saveEmoji?: ((history: EmojiHistory) => void) | undefined;
}

export function useEmojiUse(sync: EmojiSync | null | undefined): EmojiUse | null {
  const load = sync?.loadEmoji;
  const save = sync?.saveEmoji;
  // Null until this identity's history is read, so that a reaction made before then never replaces it.
  const [history, setHistory] = useState<EmojiHistory | null>(null);
  const current = useRef<EmojiHistory | null>(null);
  const store = useRef(save);
  store.current = save;
  const read = useRef(load);
  read.current = load;
  // The host makes `sync` anew for each identity: another one's history is never shown or written over.
  useEffect(() => {
    current.current = null;
    setHistory(null);
    let live = true;
    read.current?.().then((saved) => { if (live) { current.current = saved; setHistory(saved); } }, () => undefined);
    return () => { live = false; };
  }, [sync]);
  const keep = useCallback((next: EmojiHistory): void => { current.current = next; setHistory(next); store.current?.(next); }, []);
  const record = useCallback((emoji: string): void => { if (current.current !== null) keep(recordEmoji(current.current, emoji, Date.now())); }, [keep]);
  const clear = useCallback((): void => { keep([]); }, [keep]);
  return useMemo(() => (history === null ? null : { history, record, clear }), [history, record, clear]);
}
