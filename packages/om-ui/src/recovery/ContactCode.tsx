import { useState } from "react";
import { isTerminalOutcome } from "@om/platform-api";
import { OperationStatus, useOperation, type SettingsServices } from "../devices/operation";
import type { OutcomeCopy } from "../devices/copy";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ContactCodeCopy } from "./lostCopy";

/**
 * Typing the Relationship code (ADR-0443), while recovering or afterwards. The code goes to Core and nowhere else: Core
 * answers `invalid` for a code that was not made with the entered safety code and `integrity_failure` for one that opens
 * nothing saved.
 */
export function ContactCodeForm({ services, copy, outcome }: { readonly services: SettingsServices; readonly copy: ContactCodeCopy; readonly outcome: OutcomeCopy }) {
  const [code, setCode] = useState("");
  const op = useOperation(services);
  const state = op.state;
  const done = state.phase === "observing" && state.outcome !== null && isTerminalOutcome(state.outcome) ? state.outcome : null;
  const refused = done?.kind === "Rejected" ? (done.reason === "invalid" ? copy.wrong : done.reason === "integrity_failure" ? copy.unreadable : null) : null;
  return (
    <form className="om-settings__form" onSubmit={(e) => { e.preventDefault(); if (code.trim() !== "" && !op.locked) void op.run("add-relationship-code", { code }); }}>
      <label className="om-settings__field">
        <span>{copy.label}</span>
        <textarea className="om-settings__input" rows={3} value={code} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => { setCode(e.target.value); }} />
      </label>
      <div className="om-settings__actions"><Button type="submit" variant="secondary" disabled={op.locked || code.trim() === ""}>{copy.add}</Button></div>
      {refused !== null ? <Text as="p" role="alert">{refused}</Text> : <OperationStatus state={state} copy={outcome} done="" />}
    </form>
  );
}
