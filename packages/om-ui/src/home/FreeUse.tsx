import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import "./free-use.css";

/** One allowance of the Beacon's free plan, as the Beacon counts it: daily, except `stored` (bytes held now). */
export interface FreeUseMetric { readonly name: "requests" | "storage" | "rows" | "stored"; readonly used: number; readonly ceiling: number }
/**
 * Today's use of the owner's own Beacon against its free daily allowance (ADR-0356). `percent` is the worst daily allowance, 0 to 100.
 * `state` is the Beacon's own: `soft` from 80%, `hard` from 97%, when it holds new messages to keep inside the free plan (home-api.md 3.5).
 */
export interface FreeUseView {
  readonly percent: number;
  readonly state: "healthy" | "soft" | "hard";
  readonly metrics: readonly FreeUseMetric[];
  /** When the allowance starts again, POSIX seconds (midnight UTC). */
  readonly resetsAt: number;
  /** The Beacon answers at a Cloudflare address (`*.workers.dev`). A paid account can't be told apart from a free one. */
  readonly cloudflare?: boolean;
}
/** `unavailable`: not this device's Beacon to read, or it does not count; the section then shows nothing. */
export type FreeUseResult = { readonly kind: "ok"; readonly view: FreeUseView } | { readonly kind: "unavailable" } | { readonly kind: "failed" };
export interface FreeUseServices {
  readonly read: () => Promise<FreeUseResult>;
  /** The last reading this device got, for today only: what a Beacon that stopped answering most likely ran into. */
  readonly last?: () => FreeUseView | undefined;
}

export interface FreeUseCopy {
  readonly heading: string;
  /** The ring's line. `cloudflare`: the Beacon runs on Cloudflare's own address, so its free daily limit can be named. */
  readonly today: (percent: number, cloudflare: boolean) => string;
  readonly loading: string;
  readonly readFailed: string;
  readonly retry: string;
  readonly metric: { readonly requests: string; readonly storage: string; readonly rows: string; readonly stored: string };
  /** Sizes already formatted ("12 MB"). */
  readonly storedOf: (used: string, ceiling: string) => string;
  /** Under the stored figure: it is not a daily one. */
  readonly storedNote: string;
  /** Whole numbers already formatted ("12,000"). */
  readonly ofCeiling: (used: string, ceiling: string) => string;
  /** `resetsAt` in POSIX seconds; the copy formats the local time. */
  readonly startsAgain: (resetsAt: number) => string;
  readonly counted: string;
  /** From 80%. */
  readonly nearTitle: string;
  readonly nearBody: (resetsAt: number) => string;
  /** From 90%, when the Beacon holds new photos and files. */
  readonly uploadsTitle: string;
  readonly uploadsBody: (resetsAt: number) => string;
  /** At `hard` (from 97%), when the Beacon holds new messages. */
  readonly fullTitle: string;
  readonly fullBody: (resetsAt: number) => string;
  /** Stored data from 90%, and from 97% when new messages wait. Neither has a time: stored data does not reset. */
  readonly storedNearTitle: string;
  readonly storedNearBody: string;
  readonly storedFullTitle: string;
  readonly storedFullBody: string;
}

/** The Beacon's steps (ADR-0356 as amended): extras from 80%, photos and files from 90%, new messages at `hard` (97%). */
const NEAR_PERCENT = 80;
const UPLOADS_PERCENT = 90;

const FULL_PERCENT = 97;

/** Which step a reading is at. One rule for this card and for OM's alerts area. Stored data goes first where it holds as much: waiting will not clear it. */
export type FreeUseLevel = "healthy" | "near" | "uploads" | "full" | "storedNear" | "storedFull";
export function freeUseLevel(view: FreeUseView): FreeUseLevel {
  const s = view.metrics.find((m) => m.name === "stored");
  const stored = s === undefined || s.ceiling <= 0 ? 0 : (s.used / s.ceiling) * 100;
  if (stored >= FULL_PERCENT) return "storedFull";
  if (view.state === "hard") return "full";
  if (view.percent >= UPLOADS_PERCENT) return "uploads";
  if (stored >= UPLOADS_PERCENT) return "storedNear";
  // `soft` may come from stored data between 80% and 90%, which holds nothing yet and needs no notice.
  return view.percent >= NEAR_PERCENT || (view.state === "soft" && stored < NEAR_PERCENT) ? "near" : "healthy";
}

/** "0 MB", "12 MB", "1.2 GB": decimal units, as the allowance is stated. */
const size = (bytes: number): string => (bytes >= 1e9 ? `${(Math.floor(bytes / 1e8) / 10).toLocaleString("en")} GB` : `${Math.ceil(bytes / 1e6).toLocaleString("en")} MB`);

type Read = { readonly k: "loading" } | { readonly k: "failed" } | { readonly k: "hidden" } | { readonly k: "ok"; readonly view: FreeUseView };

const RADIUS = 16;
const ROUND = 2 * Math.PI * RADIUS;
const count = (n: number): string => n.toLocaleString("en");

/**
 * Settings > Your Beacon: a ring with today's share of the free daily allowance; a tap opens the figures behind it. A quiet notice
 * from 80%, another from 90% when photos and files wait, and a plain one when the Beacon holds new messages until the allowance starts again. Only the person who set the Beacon
 * up sees it (the host offers `services` only with that device's setup secret).
 */
export function FreeUse({ services, copy }: { readonly services: FreeUseServices; readonly copy: FreeUseCopy }) {
  const [read, setRead] = useState<Read>({ k: "loading" });
  const [open, setOpen] = useState(false);
  const live = useRef(true);
  const detailsId = useId();
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const load = (): void => {
    services.read().then(
      (r) => { if (live.current) setRead(r.kind === "ok" ? { k: "ok", view: r.view } : r.kind === "unavailable" ? { k: "hidden" } : { k: "failed" }); },
      () => { if (live.current) setRead({ k: "failed" }); },
    );
  };
  useEffect(() => { setRead({ k: "loading" }); load(); }, [services]);

  if (read.k === "hidden") return null;
  const v = read.k === "ok" ? read.view : undefined;
  const percent = v === undefined ? 0 : Math.max(0, Math.min(100, Math.floor(v.percent)));
  const level = v === undefined ? "healthy" : freeUseLevel(v);

  return (
    <section className="om-settings__group om-free-use" data-level={level} aria-labelledby="om-free-use-h">
      <Text as="h2" size="lg" weight="bold" id="om-free-use-h">{copy.heading}</Text>
      {read.k === "loading" ? <Text as="p" role="status">{copy.loading}</Text> : null}
      {read.k === "failed" ? (
        <div className="om-settings__step">
          <Text as="p" role="alert">{copy.readFailed}</Text>
          <div className="om-settings__actions"><Button onClick={() => { setRead({ k: "loading" }); load(); }}>{copy.retry}</Button></div>
        </div>
      ) : null}
      {v === undefined ? null : (
        <>
          <button type="button" className="om-free-use__toggle" aria-expanded={open} aria-controls={detailsId} onClick={() => { setOpen(!open); if (!open) load(); }}>
            <svg className="om-free-use__ring" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true" focusable="false">
              <circle className="om-free-use__track" cx="20" cy="20" r={RADIUS} />
              <circle className="om-free-use__arc" cx="20" cy="20" r={RADIUS} strokeDasharray={`${String((ROUND * percent) / 100)} ${String(ROUND)}`} transform="rotate(-90 20 20)" />
            </svg>
            <span className="om-free-use__line">{copy.today(percent, v.cloudflare === true)}</span>
          </button>
          {level === "near" ? (
            <div className="om-free-use__notice" role="status">
              <Text as="p" weight="bold">{copy.nearTitle}</Text>
              <Text as="p" size="sm">{copy.nearBody(v.resetsAt)}</Text>
            </div>
          ) : null}
          {level === "uploads" ? (
            <div className="om-free-use__notice" role="status">
              <Text as="p" weight="bold">{copy.uploadsTitle}</Text>
              <Text as="p" size="sm">{copy.uploadsBody(v.resetsAt)}</Text>
            </div>
          ) : null}
          {level === "full" ? (
            <div className="om-free-use__notice" role="alert">
              <Text as="p" weight="bold">{copy.fullTitle}</Text>
              <Text as="p" size="sm">{copy.fullBody(v.resetsAt)}</Text>
            </div>
          ) : null}
          {level === "storedNear" ? (
            <div className="om-free-use__notice" role="status">
              <Text as="p" weight="bold">{copy.storedNearTitle}</Text>
              <Text as="p" size="sm">{copy.storedNearBody}</Text>
            </div>
          ) : null}
          {level === "storedFull" ? (
            <div className="om-free-use__notice" role="alert">
              <Text as="p" weight="bold">{copy.storedFullTitle}</Text>
              <Text as="p" size="sm">{copy.storedFullBody}</Text>
            </div>
          ) : null}
          <div id={detailsId} hidden={!open} className="om-free-use__details">
            <dl>
              {v.metrics.map((m) => (
                <div key={m.name} className="om-free-use__metric">
                  <dt>{copy.metric[m.name]}</dt>
                  <dd>{m.name === "stored" ? copy.storedOf(size(m.used), size(m.ceiling)) : copy.ofCeiling(count(m.used), count(m.ceiling))}</dd>
                  {m.name === "stored" ? <dd><Text as="span" size="sm" tone="secondary">{copy.storedNote}</Text></dd> : null}
                </div>
              ))}
            </dl>
            <Text as="p" size="sm">{copy.startsAgain(v.resetsAt)}</Text>
            <Text as="p" size="sm" tone="secondary">{copy.counted}</Text>
          </div>
        </>
      )}
    </section>
  );
}
