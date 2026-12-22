// SPDX-License-Identifier: MPL-2.0
import { useRef, useState } from "react";
import { Sheet } from "../shell/layout/Sheet";
import { Button } from "../shell/primitives/Button";
import { IconButton } from "../shell/primitives/IconButton";
import { Icon, type IconName } from "../shell/primitives/icons";

export interface ComposerMoreItem {
  readonly label: string;
  readonly icon: IconName;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

export interface ComposerMoreProps {
  /** Names the "+" button and heads its sheet. */
  readonly label: string;
  readonly closeLabel: string;
  readonly items: readonly ComposerMoreItem[];
}

/**
 * The "+" at the leading edge of a composer: everything that is not typing or sending, one sheet in thumb reach, so the composer
 * stays one row on a phone. Chats and groups use the same one. With nothing to offer there is no button.
 */
export function ComposerMore({ label, closeLabel, items }: ComposerMoreProps) {
  const [open, setOpen] = useState(false);
  const plus = useRef<HTMLElement | null>(null);
  if (items.length === 0) return null;
  return (
    <>
      <IconButton className="om-composer__more" label={label} icon={<Icon name="plus" />} aria-haspopup="dialog" aria-expanded={open} onClick={(e) => { plus.current = e.currentTarget; setOpen(true); }} />
      {!open ? null : (
        <Sheet title={label} closeLabel={closeLabel} onClose={() => { setOpen(false); }}>
          <ul className="om-msg-actions">
            {items.map((item) => (
              <li key={item.label}>
                {/* Selected inside the press itself: a file picker or a permission prompt needs the person's gesture. Focus goes back
                    to "+" first, so a sheet the choice opens returns it there when it closes. */}
                <Button variant="quiet" className="om-msg-actions__row" disabled={item.disabled === true} onClick={() => { plus.current?.focus(); item.onSelect(); setOpen(false); }}>
                  <Icon name={item.icon} />{item.label}
                </Button>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </>
  );
}
