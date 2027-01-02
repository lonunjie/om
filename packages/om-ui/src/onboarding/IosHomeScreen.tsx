// SPDX-License-Identifier: MPL-2.0
// iPhone and iPad in a browser (ADR-UIUX-0029): the one way in is the Home Screen app, so this page walks there. The pictures
// are OM's own simple drawings of what to look for, with openly licensed glyphs (safariGlyphs.tsx), not copies of Apple's art.
import { useId, useState, type ReactNode } from "react";
import { Button } from "../shell/primitives/Button";
import { IconButton } from "../shell/primitives/IconButton";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import type { OnboardingCopy } from "./copy";
import { OnboardingFrame } from "./OnboardingFrame";
import { SafariGlyph } from "./safariGlyphs";
import { StepHeading } from "./StepHeading";

export interface IosHomeScreenCopy {
  readonly heading: string;
  /** Under the heading when an invitation brought them here. */
  readonly invited: (name: string | null) => string;
  readonly line: string;
  readonly steps: readonly [string, string, string];
  readonly why: readonly string[];
  readonly whyLabel: string;
  /** An invitation must travel by hand: the browser and the Home Screen app share nothing. */
  readonly invite: { readonly title: string; readonly line: string; readonly copy: string; readonly copied: string; readonly failed: string; readonly linkLabel: string };
  /** Opened inside another app (a chat or social app), which cannot add to the Home Screen. */
  readonly inApp: { readonly heading: string; readonly line: string; readonly steps: readonly [string, string]; readonly copy: string; readonly copied: string };
  readonly tooOld: { readonly heading: string; readonly line: string };
}

export interface IosHomeScreenProps {
  readonly copy: IosHomeScreenCopy;
  readonly frame: OnboardingCopy["frame"];
  readonly kind: "steps" | "in-app" | "too-old";
  /** The link this tab was opened with, when it carried an invitation or a group or channel link. */
  readonly link: string | null;
  /** Present when an invitation brought them here; `name` is what the inviter calls themself. */
  readonly invited?: { readonly name: string | null } | undefined;
  /** The address of this page, for "open it in Safari". */
  readonly address: string;
  readonly copyText: (text: string) => Promise<boolean>;
}

/** A small drawing: plain shapes in the theme's own colours, hidden from screen readers (the words beside it say it all). */
function Picture({ children }: { readonly children: ReactNode }) {
  return <svg className="om-a2hs__picture" viewBox="0 0 64 48" aria-hidden="true" focusable="false">{children}</svg>;
}
/** Safari's bar: the share button ringed, and the three dots that hold it on newer iPhones. */
const SharePicture = () => (
  <Picture>
    <rect className="om-a2hs__card" x="1" y="7" width="62" height="34" rx="10" />
    <circle className="om-a2hs__ring" cx="22" cy="24" r="15" />
    <SafariGlyph name="share" x={12} y={13} size={20} />
    <SafariGlyph name="ellipsis" x={39} y={14} size={20} />
  </Picture>
);
/** The share list's "Add to Home Screen" row: its plus in a rounded square. */
const AddPicture = () => (
  <Picture>
    <rect className="om-a2hs__card" x="1" y="3" width="62" height="42" rx="10" />
    <rect className="om-a2hs__lit" x="5" y="9" width="54" height="30" rx="8" />
    <path className="om-a2hs__faint" d="M13 24h20" />
    <SafariGlyph name="squarePlus" x={36} y={13} size={22} />
  </Picture>
);
/** A Home Screen with OM's mark among the other squares. */
const HomePicture = () => (
  <Picture>
    <path className="om-a2hs__faint" d="M8 6h12v12H8zM44 6h12v12H44zM8 28h12v12H8zM26 28h12v12H26zM44 28h12v12H44z" />
    <circle className="om-a2hs__ring" cx="32" cy="12" r="9" />
    <circle className="om-a2hs__dot" cx="32" cy="12" r="3.5" />
  </Picture>
);
/** The three dots of another app's browser. */
const MorePicture = () => (
  <Picture>
    <rect className="om-a2hs__card" x="1" y="7" width="62" height="34" rx="10" />
    <circle className="om-a2hs__ring" cx="45" cy="24" r="15" />
    <SafariGlyph name="ellipsis" x={33} y={12} size={24} />
    <path className="om-a2hs__faint" d="M9 24h15" />
  </Picture>
);
/** A compass, for "open in the browser". */
const CompassPicture = () => (
  <Picture>
    <SafariGlyph name="compass" x={10} y={2} size={44} />
  </Picture>
);

function Row({ picture, n, children }: { readonly picture: ReactNode; readonly n: number; readonly children: string }) {
  return (
    <li className="om-a2hs__row">
      {picture}
      <span className="om-a2hs__text"><span className="om-a2hs__n" aria-hidden="true">{String(n)}</span>{children}</span>
    </li>
  );
}

/** A button that copies, says so, and shows the words only when copying failed. */
function CopyLink({ text, label, copied, failed, linkLabel, copyText }: { readonly text: string; readonly label: string; readonly copied: string; readonly failed: string; readonly linkLabel: string; readonly copyText: (text: string) => Promise<boolean> }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <>
      <Button variant="primary" onClick={() => { void copyText(text).then((ok) => { setState(ok ? "copied" : "failed"); }, () => { setState("failed"); }); }}>
        <Icon name={state === "copied" ? "check" : "copy"} size={20} />{state === "copied" ? copied : label}
      </Button>
      <span className="om-visually-hidden" role="status">{state === "copied" ? copied : ""}</span>
      {state === "failed" ? <><Text as="p" size="sm" role="alert">{failed}</Text><input className="om-a2hs__link" readOnly aria-label={linkLabel} value={text} onFocus={(e) => { e.target.select(); }} /></> : null}
    </>
  );
}

export function IosHomeScreen({ copy, frame, kind, link, invited, address, copyText }: IosHomeScreenProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const heading = kind === "too-old" ? copy.tooOld.heading : kind === "in-app" ? copy.inApp.heading : copy.heading;
  const line = kind === "too-old" ? copy.tooOld.line : kind === "in-app" ? copy.inApp.line : copy.line;
  return (
    <OnboardingFrame copy={frame} stepKey="home-screen-first">
      <section className="om-onb__step om-a2hs" aria-labelledby={`${id}-h`}>
        {invited === undefined || kind === "too-old" ? null : <Text as="p" weight="bold" className="om-a2hs__invited">{copy.invited(invited.name)}</Text>}
        <div className="om-onb__headline">
          <StepHeading id={`${id}-h`}>{heading}</StepHeading>
          {kind === "steps" ? <IconButton className="om-onb__choice-info" label={copy.whyLabel} icon={<Icon name="info" />} aria-expanded={open} aria-controls={`${id}-i`} onClick={() => { setOpen((v) => !v); }} /> : null}
        </div>
        <Text as="p" tone="secondary" className="om-a2hs__line">{line}</Text>
        {kind !== "steps" ? null : (
          <div className="om-onb__choice-more" id={`${id}-i`} hidden={!open}>
            {copy.why.map((p) => <Text as="p" size="sm" key={p}>{p}</Text>)}
          </div>
        )}
        {kind === "steps" && link !== null ? (
          <div className="om-a2hs__invite">
            <Text as="h2" size="md" weight="bold">{copy.invite.title}</Text>
            <Text as="p" size="sm" tone="secondary">{copy.invite.line}</Text>
            <CopyLink text={link} label={copy.invite.copy} copied={copy.invite.copied} failed={copy.invite.failed} linkLabel={copy.invite.linkLabel} copyText={copyText} />
          </div>
        ) : null}
        {kind === "steps" ? (
          <ol className="om-a2hs__list">
            <Row n={1} picture={<SharePicture />}>{copy.steps[0]}</Row>
            <Row n={2} picture={<AddPicture />}>{copy.steps[1]}</Row>
            <Row n={3} picture={<HomePicture />}>{copy.steps[2]}</Row>
          </ol>
        ) : null}
        {kind === "in-app" ? (
          <>
            <ol className="om-a2hs__list">
              <Row n={1} picture={<MorePicture />}>{copy.inApp.steps[0]}</Row>
              <Row n={2} picture={<CompassPicture />}>{copy.inApp.steps[1]}</Row>
            </ol>
            <CopyLink text={link ?? address} label={copy.inApp.copy} copied={copy.inApp.copied} failed={copy.invite.failed} linkLabel={copy.invite.linkLabel} copyText={copyText} />
          </>
        ) : null}
      </section>
    </OnboardingFrame>
  );
}
