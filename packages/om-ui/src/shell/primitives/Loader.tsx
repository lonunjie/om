import { useEffect, useRef, useState } from "react";
import { OmMark } from "./OmMark";
import { VisuallyHidden } from "./VisuallyHidden";
import "./mark.css";

export interface LoaderProps {
  /** Names the wait for a screen reader ("Getting OM ready"). Always present; shown only when there is no `status`. */
  readonly label: string;
  /** What is really happening right now ("Signing you in"). Announced politely and shown small under the waiting line; big when there are none. */
  readonly status?: string;
  /** Playful waiting lines (the theme's set). They rotate slowly with a crossfade and are hidden from screen readers. Empty or absent: none. */
  readonly lines?: readonly string[];
  /** Milliseconds each line stays (default 5200). */
  readonly everyMs?: number;
  /** Where in `lines` to begin (a host passes a random one; a test passes 0). */
  readonly start?: number;
  /** Fill the screen (the first wait) or just centre inside its parent. */
  readonly screen?: boolean;
  /** Cover the page it is on, which is a `main` already. */
  readonly overlay?: boolean | undefined;
}

const FADE_MS = 700;

/** Two bubbles saying hi to each other, then a wave. Drawn here, decoration only; it stands still without motion. */
function Hello() {
  return (
    <svg className="om-loader__hi" viewBox="0 0 176 64" aria-hidden="true" focusable="false">
      <g className="om-loader__bubble om-loader__bubble--a">
        <path d="M16 8h36a12 12 0 0 1 12 12v12a12 12 0 0 1-12 12H28L12 56l3-14a12 12 0 0 1-11-10V20A12 12 0 0 1 16 8Z" />
        <text x="34" y="33">hi</text>
      </g>
      <text className="om-loader__wave" x="88" y="34">{"\u{1F44B}"}</text>
      <g className="om-loader__bubble om-loader__bubble--b">
        <path d="M160 8h-36a12 12 0 0 0-12 12v12a12 12 0 0 0 12 12h24l16 12-3-14a12 12 0 0 0 11-10V20a12 12 0 0 0-12-12Z" />
        <text x="142" y="33">hi</text>
      </g>
    </svg>
  );
}

/** The waiting screen: the live OM mark, one calm line that changes on its own (big), and the real step under it (small, ADR-UIUX-0028). */
export function Loader({ label, status, lines = [], everyMs = 5200, start = 0, screen = true, overlay = false }: LoaderProps) {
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
  const Box = overlay ? "div" : "main";
  return (
    <Box className={`om-loader${screen ? " om-loader--screen" : ""}${overlay ? " om-loader--overlay" : ""}`} role="status" aria-live="polite">
      <OmMark live size="7rem" className="om-loader__mark" />
      <Hello />
      {n === 0 ? null : <p className="om-loader__line" aria-hidden="true" data-hidden={hidden ? "" : undefined}>{lines[i]}</p>}
      {status === undefined ? <VisuallyHidden>{label}</VisuallyHidden> : <p className="om-loader__status" key={status}>{status}</p>}
    </Box>
  );
}
