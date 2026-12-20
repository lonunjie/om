import { useId, useState } from "react";
import { IconButton } from "../shell/primitives/IconButton";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";

export interface SetupChoiceProps {
  /** What the choice is, in a few words: the card's accessible name. */
  readonly label: string;
  /** At most one short line under the label (its description). */
  readonly line?: string;
  /** Details shown only when the info button is pressed (operator, 2026-12-19: "the onboarding should be clean"). */
  readonly info?: readonly string[];
  /** Accessible name of the info button. Required when `info` is given. */
  readonly infoLabel?: string;
  /** The one big card of a page: larger, accent-bordered. */
  readonly primary?: boolean;
  /** `undefined`: listed, not built yet (a card that cannot be pressed). */
  readonly onChoose?: () => void;
}

/**
 * One way to set up the delivery service, as a large card that is the button (easy to hit on a phone, one column on any screen),
 * with an optional info button beside it that opens the details in place. A choice that is not built is shown, never pressable.
 */
export function SetupChoice({ label, line, info, infoLabel, primary, onChoose }: SetupChoiceProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const hasInfo = info !== undefined && info.length > 0;
  return (
    <div className="om-onb__choice" data-disabled={onChoose === undefined ? "" : undefined} data-primary={primary === true ? "" : undefined}>
      <button
        type="button" className="om-onb__choice-main" disabled={onChoose === undefined} onClick={onChoose}
        aria-labelledby={`${id}-l`} aria-describedby={line === undefined ? undefined : `${id}-d`}
      >
        <span className="om-onb__choice-label" id={`${id}-l`}>{label}</span>
        {line === undefined ? null : <span className="om-onb__choice-line" id={`${id}-d`}>{line}</span>}
      </button>
      {hasInfo ? (
        <IconButton
          className="om-onb__choice-info" label={infoLabel ?? label} icon={<Icon name="info" />}
          aria-expanded={open} aria-controls={`${id}-i`} onClick={() => { setOpen((v) => !v); }}
        />
      ) : null}
      {hasInfo ? (
        <div className="om-onb__choice-more" id={`${id}-i`} hidden={!open}>
          {info.map((p) => <Text as="p" size="sm" key={p}>{p}</Text>)}
        </div>
      ) : null}
    </div>
  );
}
