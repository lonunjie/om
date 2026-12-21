import { useRef, useState } from "react";
import { Avatar } from "../conversations/Avatar";
import { preparePhoto } from "./photo";
import type { PreparedPhoto } from "./photo";
import "./profile.css";

export interface PhotoPickerCopy {
  /** The button's name for a screen reader, with no photo yet ("Add a photo"). */
  readonly add: string;
  /** The same with a photo ("Change your photo"). */
  readonly change: string;
  readonly remove: string;
  readonly notAPicture: string;
  readonly tooLarge: string;
}

/**
 * A tappable photo circle (ADR-0357): the person's initial until they pick a picture, then the picture. Picking never
 * sends anything; the host decides when to hand the prepared photo to Core.
 */
export function PhotoPicker({ name, photo, onPick, onRemove, copy, size = "lg", disabled = false }: {
  readonly name: string;
  readonly photo: string | undefined;
  readonly onPick: (p: PreparedPhoto) => void;
  readonly onRemove?: () => void;
  readonly copy: PhotoPickerCopy;
  readonly size?: "md" | "lg";
  readonly disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="om-photo-picker">
      <button type="button" className="om-photo-picker__circle" data-size={size} disabled={disabled || busy} aria-label={photo === undefined ? copy.add : copy.change} onClick={() => input.current?.click()}>
        <Avatar name={name} size={size} photo={photo} />
        <span className="om-photo-picker__badge" aria-hidden="true">+</span>
      </button>
      <input
        ref={input} type="file" accept="image/*" hidden tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file === undefined) return;
          setBusy(true);
          void preparePhoto(file).then((r) => {
            setBusy(false);
            if (r === "not_a_picture") setProblem(copy.notAPicture);
            else if (r === "too_large") setProblem(copy.tooLarge);
            else { setProblem(null); onPick(r); }
          });
        }}
      />
      {photo !== undefined && onRemove !== undefined ? <button type="button" className="om-photo-picker__remove" disabled={disabled || busy} onClick={onRemove}>{copy.remove}</button> : null}
      {problem === null ? null : <p role="alert" className="om-photo-picker__problem">{problem}</p>}
    </div>
  );
}
