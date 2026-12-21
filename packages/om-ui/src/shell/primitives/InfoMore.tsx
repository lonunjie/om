import { useId, useState } from "react";
import { IconButton } from "./IconButton";
import { Icon } from "./icons";
import { Text } from "./Text";

export interface InfoMoreProps {
  /** The one short line that is always shown. */
  readonly line: string;
  /** The longer explanation, shown in place only when the info button is pressed. */
  readonly more: readonly string[];
  /** The info button's accessible name ("More about notifications"). */
  readonly label: string;
}

/**
 * One line, and an info button beside it that opens the rest in place (operator, 2026-12-19 and 2026-12-21: explanations live behind
 * an info icon that expands, so a page stays a line or two). The button says whether it is open; the details are ordinary text.
 */
export function InfoMore({ line, more, label }: InfoMoreProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="om-info-more">
      <div className="om-info-more__line">
        <Text as="p">{line}</Text>
        {more.length === 0 ? null : <IconButton className="om-info-more__button" label={label} icon={<Icon name="info" />} aria-expanded={open} aria-controls={id} onClick={() => { setOpen((v) => !v); }} />}
      </div>
      {more.length === 0 ? null : (
        <div className="om-info-more__body" id={id} hidden={!open}>
          {more.map((p) => <Text as="p" size="sm" tone="secondary" key={p}>{p}</Text>)}
        </div>
      )}
    </div>
  );
}
