// SPDX-License-Identifier: MPL-2.0
// GIF search inside the sticker picker (ADR-0475): the provider's own notice first, then a search that runs only on a press.
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../shell/primitives/Button";
import type { ExpressiveCopy } from "./copy";
import type { SavedGif } from "@om/platform-api";
import type { GifResult, GifSource } from "./gif";
import type { GifLevel } from "./gifLevel";

// Read again after an await: the search may have been replaced meanwhile.
const stopped = (signal: AbortSignal): boolean => signal.aborted;

export interface KeptGif { readonly gif: SavedGif; readonly bytes: Uint8Array | null }

interface Shown { readonly result: GifResult; readonly bytes: Uint8Array | null }

/** The first frame only: the results never move on their own. */
function Still({ bytes }: { readonly bytes: Uint8Array }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let gone = false;
    void createImageBitmap(new Blob([bytes.slice()], { type: "image/gif" })).then((bitmap) => {
      const node = canvas.current;
      if (!gone && node !== null) {
        node.width = bitmap.width;
        node.height = bitmap.height;
        node.getContext("2d")?.drawImage(bitmap, 0, 0);
      }
      bitmap.close();
    }).catch(() => undefined);
    return () => { gone = true; };
  }, [bytes]);
  return <canvas ref={canvas} aria-hidden="true" />;
}

export function GifPanel({ copy, level, profile, source, maxBytes, disabled, saved, onPick, onKeep, onSendSaved, onRemove, onStatus }: {
  readonly copy: ExpressiveCopy;
  readonly level: GifLevel | null;
  readonly profile: string;
  readonly source: GifSource | undefined;
  readonly maxBytes: number;
  readonly disabled: boolean;
  /** GIFs kept on this device (ADR-0476), or null where this device cannot keep any. */
  readonly saved: readonly KeptGif[] | null;
  readonly onPick: (result: GifResult) => void;
  readonly onKeep: (result: GifResult) => void;
  readonly onSendSaved: (gif: SavedGif) => void;
  readonly onRemove: (gif: SavedGif) => void;
  readonly onStatus: (status: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  return <>
    {saved === null || saved.length === 0 ? null : <section aria-label={copy.gifSaved}>
      <h4>{copy.gifSaved}</h4>
      <Button variant="quiet" aria-pressed={editing} onClick={() => { setEditing(!editing); }}>{editing ? copy.doneEditing : copy.edit}</Button>
      <ul className="om-expressive-picker__grid">
        {saved.map(({ gif, bytes }) => <li key={gif.id}>
          <button type="button" className="om-expressive-picker__tile" disabled={disabled} aria-label={copy.gifSendKept(gif.title)} onClick={() => { onSendSaved(gif); }}>
            {bytes === null ? <span>{gif.title}</span> : <Still bytes={bytes} />}
          </button>
          {!editing ? null : <Button variant="quiet" disabled={disabled} onClick={() => { onRemove(gif); }}><bdi>{copy.removeSticker(gif.title)}</bdi></Button>}
        </li>)}
      </ul>
    </section>}
    {source === undefined || level === null ? null : level === "maximum" ? <p>{copy.gifBlocked}</p> : <Search copy={copy} level={level} profile={profile} source={source} maxBytes={maxBytes} disabled={disabled} canKeep={saved !== null} onPick={onPick} onKeep={onKeep} onStatus={onStatus} />}
  </>;
}

function Search({ copy, level, profile, source, maxBytes, disabled, canKeep, onPick, onKeep, onStatus }: {
  readonly copy: ExpressiveCopy;
  readonly level: GifLevel;
  readonly profile: string;
  readonly source: GifSource;
  readonly maxBytes: number;
  readonly disabled: boolean;
  readonly canKeep: boolean;
  readonly onPick: (result: GifResult) => void;
  readonly onKeep: (result: GifResult) => void;
  readonly onStatus: (status: string) => void;
}) {
  const [on, setOn] = useState(() => source.enabled(profile));
  const [query, setQuery] = useState("");
  const queryId = useId();
  const [shown, setShown] = useState<readonly Shown[]>([]);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => { running.current?.abort(); }, []);

  const search = async () => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    const { signal } = controller;
    setShown([]);
    onStatus(copy.gifSearching);
    try {
      const results = await source.search(profile, query.trim(), maxBytes, signal);
      if (stopped(signal)) return;
      let list: Shown[] = results.map((result) => ({ result, bytes: null }));
      setShown(list);
      onStatus(results.length === 0 ? copy.gifNone : "");
      // Three at a time, as Wikimedia asks of a client without an account.
      let next = 0;
      const worker = async () => {
        while (next < results.length && !stopped(signal)) {
          const at = next++;
          const result = results[at];
          if (result === undefined) continue;
          const bytes = await source.preview(profile, result, signal).catch(() => null);
          if (stopped(signal)) return;
          list = list.map((item, i) => i === at ? { result, bytes } : item);
          setShown(list);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    } catch {
      if (!stopped(signal)) onStatus(copy.gifFailed);
    }
  };

  if (!on) {
    return <>
      {level === "hardened" ? <p><strong>{copy.gifNoticeHardened}</strong></p> : null}
      <p>{copy.gifNotice}</p>
      <Button onClick={() => { source.setEnabled(profile, true); setOn(true); onStatus(""); }}>{copy.gifTurnOn}</Button>
    </>;
  }
  return <>
    <form onSubmit={(event) => { event.preventDefault(); if (query.trim() !== "") void search(); }}>
      <label htmlFor={queryId}>{copy.gifQuery}</label>
      <input id={queryId} type="search" maxLength={100} value={query} onChange={(event) => { setQuery(event.currentTarget.value); }} />
      <Button type="submit" disabled={disabled || query.trim() === ""}>{copy.gifSearch}</Button>
    </form>
    <ul className="om-expressive-picker__grid">
      {shown.map(({ result, bytes }) => <li key={result.id}>
        <button type="button" className="om-expressive-picker__tile" disabled={disabled} aria-label={copy.gifSend(result.title, result.author, result.license)}
          onClick={() => { running.current?.abort(); onPick(result); }}>
          {bytes === null ? <span>{result.title}</span> : <Still bytes={bytes} />}
        </button>
        {canKeep ? <Button variant="quiet" disabled={disabled} aria-label={copy.gifKeepNamed(result.title)} onClick={() => { onKeep(result); }}>{copy.gifKeep}</Button> : null}
      </li>)}
    </ul>
    <Button variant="quiet" onClick={() => { running.current?.abort(); source.setEnabled(profile, false); setOn(false); setShown([]); onStatus(""); }}>{copy.gifTurnOff}</Button>
  </>;
}
