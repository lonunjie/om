import { useId } from "react";
import { isTerminalOutcome } from "@om/platform-api";
import { useLiveQuery, useOperation, type SettingsServices } from "../devices/operation";
import { Text } from "../shell/primitives/Text";
import { InfoMore } from "../shell/primitives/InfoMore";
import type { ConversationCopy } from "./copy";

/**
 * The Read receipts switch (ADR-0388): one switch for both directions, off until the person turns it on. It shows what Core holds,
 * never the tap. The stronger protection levels send no receipts, so there it is off and says why.
 */
export function ReadReceiptsSetting({ services, copy }: { readonly services: SettingsServices; readonly copy: ConversationCopy["readReceipts"] }) {
  const live = useLiveQuery(services, { kind: "GetReadReceipts", ctx: services.ctx }, "read-receipts");
  const op = useOperation(services);
  const hint = useId();
  if (live.status === "loading") return null;
  const value = live.status === "failed" ? null : live.value.value;
  const outcome = op.state.phase === "observing" ? op.state.outcome : null;
  const failed = value === null || op.state.phase === "failed" || (outcome !== null && outcome.kind !== "Committed" && isTerminalOutcome(outcome));
  return (
    <section className="om-link-setting" aria-label={copy.heading}>
      <Text as="h3" size="md" weight="bold">{copy.heading}</Text>
      <label className="om-contact__calls">
        <input type="checkbox" role="switch" checked={value?.on === true} disabled={value?.available !== true || op.locked} aria-describedby={hint}
          onChange={(e) => { void op.run("set-read-receipts", { on: e.target.checked }); }} />
        {" "}<Text as="span" weight="bold">{copy.label}</Text>
      </label>
      <div id={hint}>{value?.available === false ? <Text as="p" size="sm" tone="secondary">{copy.unavailable}</Text> : <InfoMore line={copy.hint} label={copy.moreLabel} more={copy.more} />}</div>
      {failed ? <p className="om-settings__status" role="alert">{copy.failed}</p> : null}
    </section>
  );
}
