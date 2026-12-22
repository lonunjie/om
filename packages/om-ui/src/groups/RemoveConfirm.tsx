import { Button } from "../shell/primitives/Button";
import type { GroupsCopy } from "./copy";

/** An admin removing another member's message asks first, and says what removal does not do. */
export function RemoveConfirm({ copy, cancel, onConfirm, onCancel }: { readonly copy: GroupsCopy["chat"]["remove"]; readonly cancel: string; readonly onConfirm: () => void; readonly onCancel: () => void }) {
  return (
    <div className="om-conv-view__confirm" role="group" aria-label={copy.ask}>
      <p>{copy.ask}</p>
      <p>{copy.note}</p>
      <span className="om-edit__actions">
        <Button variant="danger" onClick={onConfirm}>{copy.confirm}</Button>
        <Button variant="quiet" onClick={onCancel}>{cancel}</Button>
      </span>
    </div>
  );
}
