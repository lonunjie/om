import { useEffect, useRef, useState } from "react";
import { OmMark } from "./OmMark";
import { VisuallyHidden } from "./VisuallyHidden";
import "./mark.css";

export interface LoaderProps {
  /** Names the wait for a screen reader ("Getting OM ready"). Always present; shown only when there is no `status`. */
  readonly label: string;
  /** What is really happening right now ("Signing you in"). Announced politely and shown big; it changes with the real step. */
  readonly status?: string;
  /** Playful waiting lines (the theme's set). They rotate slowly with a crossfade and are hidden from screen readers. Empty or absent: none. */
  readonly lines?: readonly string[];
  /** Milliseconds each line stays (default 5200). */
  readonly everyMs?: number;
  /** Where in `lines` to begin (a host passes a random one; a test passes 0). */
  readonly start?: number;
  /** Fill the screen (the first wait) or just centre inside its parent. */
  readonly screen?: boolean;
}

const FADE_MS = 700;

/** The waiting screen: the live OM mark, the real step when there is one, and one calm line that changes on its own. */
export function Loader({ label, status, lines = [], everyMs = 5200, start = 0, screen = true }: LoaderProps) {
  const n = lines.length;
  const [i, setI] = useState(() => (n === 0 ? 0 : ((start % n) + n) % n));
  const [hidden, setHidden] = useState(false);
  const timers = useRef<number[]>([]);
  useEffect(() => {
    if (n < 2) return;
    const tick = window.setInterval(() => {
      setHidden(true);
      timers.current.push(window.setTimeout(() => { setI((v) => (v + 1) % n); setHidden(false); }, FADE_MS));
    }, everyMs);
    return () => { window.clearInterval(tick); for (const t of timers.current) window.clearTimeout(t); timers.current = []; };
  }, [n, everyMs]);
  return (
    <main className={screen ? "om-loader om-loader--screen" : "om-loader"} role="status" aria-live="polite" aria-busy="true">
      <OmMark live size="min(9rem, 36vw)" />
      {status === undefined ? <VisuallyHidden>{label}</VisuallyHidden> : <p className="om-loader__status" key={status}>{status}</p>}
      {n === 0 ? null : <p className="om-loader__line" aria-hidden="true" data-hidden={hidden ? "" : undefined}>{lines[i]}</p>}
    </main>
  );
}
