import { useId, useState } from "react";
import { Button } from "../shell/primitives/Button";
import { IconButton } from "../shell/primitives/IconButton";
import { Icon, type IconName } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import type { OnboardingCopy } from "./copy";
import { OnboardingFrame } from "./OnboardingFrame";
import { StepHeading } from "./StepHeading";

export interface HomeScreenFirstCopy {
  /** One line, no full stop (operator, 2026-12-21). */
  readonly heading: string;
  /** The three steps, each one short line. */
  readonly steps: readonly [string, string, string];
  /** Behind the info button: why (the browser and the Home Screen app keep separate data on iPhone and iPad). */
  readonly why: readonly string[];
  readonly whyLabel: string;
  /** The quiet way past: set up in the browser anyway. */
  readonly continueAnyway: string;
}

export interface HomeScreenFirstProps {
  readonly copy: HomeScreenFirstCopy;
  readonly frame: OnboardingCopy["frame"];
  readonly onContinueAnyway: () => void;
}

const STEP_ICONS: readonly [IconName, IconName, IconName] = ["share", "plus", "chat"];

/**
 * iPhone and iPad, in a browser tab, before any setup (ADR-UIUX-0020): the browser and an app added to the Home Screen keep separate
 * storage, so an account made in the tab is not in the Home Screen app, where notifications work. One clean page with the steps in big
 * type, the reason behind the info button, and a quiet way to carry on in the browser.
 */
export function HomeScreenFirst({ copy, frame, onContinueAnyway }: HomeScreenFirstProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <OnboardingFrame copy={frame} stepKey="home-screen-first">
      <section className="om-onb__step" aria-labelledby={`${id}-h`}>
        <div className="om-onb__headline">
          <StepHeading id={`${id}-h`}>{copy.heading}</StepHeading>
          <IconButton className="om-onb__choice-info" label={copy.whyLabel} icon={<Icon name="info" />} aria-expanded={open} aria-controls={`${id}-i`} onClick={() => { setOpen((v) => !v); }} />
        </div>
        <div className="om-onb__choice-more" id={`${id}-i`} hidden={!open}>
          {copy.why.map((p) => <Text as="p" size="sm" key={p}>{p}</Text>)}
        </div>
        <ol className="om-onb__a2hs">
          {copy.steps.map((s, i) => (
            <li key={s} className="om-onb__a2hs-step">
              <span className="om-onb__a2hs-icon" aria-hidden="true"><Icon name={STEP_ICONS[i] ?? "chat"} /></span>
              <span className="om-onb__a2hs-text">{s}</span>
            </li>
          ))}
        </ol>
        <div className="om-onb__actions">
          <Button variant="quiet" onClick={onContinueAnyway}>{copy.continueAnyway}</Button>
        </div>
      </section>
    </OnboardingFrame>
  );
}
