import { useState } from "react";
import { createPortal } from "react-dom";
import { Sheet } from "../shell/layout/Sheet";
import { Text } from "../shell/primitives/Text";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";

export interface BeaconExplainerCopy {
  /** The control under the setup heading. */
  readonly open: string;
  readonly heading: string;
  readonly close: string;
  /** What the drawing shows, for someone who cannot see it. */
  readonly picture: string;
  readonly lines: readonly string[];
  /** The link to the longer article, which opens outside the app. */
  readonly link: string;
  readonly url: string;
  readonly opensNewTab: string;
}

/** A mailbox with a locked letter going in and the key beside it. Theme colours only. */
function Mailbox({ label }: { readonly label: string }) {
  return (
    <svg className="om-onb__beacon-art" viewBox="0 0 200 120" role="img" aria-label={label} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M40 92V52a26 26 0 0 1 52 0v40H40Z" />
      <path d="M66 26h62a26 26 0 0 1 26 26v40H92" />
      <path d="M66 92v22" />
      <path data-accent="" d="M130 58V34h20v10h-20" />
      <g data-accent="">
        <rect x="4" y="54" width="44" height="30" rx="3" />
        <path d="m4 57 22 16 22-16" />
      </g>
      <g data-accent="">
        <circle cx="172" cy="100" r="9" />
        <path d="M181 100h16m-5 0v8" />
      </g>
    </svg>
  );
}

/** "What is a Beacon?": a quiet control that opens a short explanation in a sheet (ADR-0376). */
export function BeaconExplainer({ copy }: { readonly copy: BeaconExplainerCopy }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="om-onb__explain" aria-haspopup="dialog" onClick={() => { setOpen(true); }}>{copy.open}</button>
      {/* Out of the page: the first-run card arrives with a transform, which would hold a fixed sheet inside itself. */}
      {open ? createPortal(
        <Sheet title={copy.heading} closeLabel={copy.close} onClose={() => { setOpen(false); }}>
          <div className="om-onb__beacon">
            <Mailbox label={copy.picture} />
            {copy.lines.map((line) => <Text as="p" key={line}>{line}</Text>)}
            <a href={copy.url} target="_blank" rel="noopener noreferrer">{copy.link}<VisuallyHidden> {copy.opensNewTab}</VisuallyHidden></a>
          </div>
        </Sheet>,
        document.body,
      ) : null}
    </>
  );
}
