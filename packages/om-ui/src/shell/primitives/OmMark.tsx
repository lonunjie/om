import { useId } from "react";
import "./mark.css";

export interface OmMarkProps {
  /** Rendered size (any CSS length); the mark is square. Default 2rem. */
  readonly size?: string;
  /** Breathe and ripple (the waiting animation). Off, it is the still logo. Reduced motion always shows it still. */
  readonly live?: boolean;
  /** Accessible name. Omitted: the mark is decorative (the usual case: a heading or a line beside it already says it). */
  readonly label?: string;
  readonly className?: string;
}

// Geometry and colours: docs/ux-design/assets/identity/om-mark-v1 (identity spec sections 10 and 11). Radii 1 : √2 : √3 on a 1200 canvas.
const RING = "M100 600a500 500 0 1 0 1000 0a500 500 0 1 0-1000 0ZM191.75 600a408.25 408.25 0 1 1 816.50 0a408.25 408.25 0 1 1-816.50 0Z";
const STOPS = [0.8165, 0.8624, 0.9082, 0.9541, 1] as const;

/**
 * The official OM mark: a circle (you) and a ring (communication going out); the ring starts in the circle's colour. Colours follow the
 * light or dark appearance (OM blue #2853F9 / #7AA1FF) from classes, so nothing inline is needed under the page's strict style policy.
 * With `live` the circle gently presses in and rings ripple outward from it, on a slow loop.
 */
export function OmMark({ size = "2rem", live = false, label, className }: OmMarkProps) {
  const gid = `om-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const cls = ["om-mark", live ? "om-mark--live" : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <svg
      className={cls} viewBox="0 0 1200 1200" width={size} height={size} focusable="false"
      {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      <defs>
        <radialGradient id={gid} cx="600" cy="600" r="500" gradientUnits="userSpaceOnUse">
          {STOPS.map((o, i) => <stop key={o} className={`om-mark__s${String(i)}`} offset={o} />)}
        </radialGradient>
      </defs>
      {live ? <path className="om-mark__ripple om-mark__ripple--a" fill={`url(#${gid})`} fillRule="evenodd" d={RING} /> : null}
      {live ? <path className="om-mark__ripple om-mark__ripple--b" fill={`url(#${gid})`} fillRule="evenodd" d={RING} /> : null}
      <path className="om-mark__ring" fill={`url(#${gid})`} fillRule="evenodd" d={RING} />
      <circle className="om-mark__dot" cx="600" cy="600" r="288.68" />
    </svg>
  );
}
