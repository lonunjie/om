import { useId } from "react";
import type { ConversationSummary } from "@om/platform-api";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import { DISAPPEAR_TIMERS_S } from "./disappearing";
import { useOperation } from "../devices/operation";
import type { ConversationServices } from "./services";

export interface DisappearingRowProps {
  readonly services: ConversationServices;
  readonly summary: ConversationSummary;
  readonly seconds: number;
  readonly copy: ConversationCopy["contact"]["disappearing"];
}

/** Contact sheet: the chat's disappearing-messages timer, off or one of Core's offered timers (ADR-0318). */
export function DisappearingRow({ services, summary, seconds, copy }: DisappearingRowProps) {
  const op = useOperation(services);
  const selectId = useId();
  const failed = op.state.phase === "failed" || (op.state.phase === "observing" && op.state.outcome?.kind === "Rejected");
  return (
    <section className="om-contact__disappearing" aria-labelledby="om-contact-disappearing-h">
      <Text as="h3" size="md" weight="bold" id="om-contact-disappearing-h">{copy.heading}</Text>
      <Text as="p" size="sm" tone="secondary">{copy.hint}</Text>
      <label htmlFor={selectId}>{copy.label}</label>{" "}
      <select id={selectId} value={String(seconds)} disabled={op.locked} onChange={(event) => {
        void op.run("set-disappearing-timer", { conversationId: summary.id, seconds: Number(event.target.value) });
      }}>
        <option value="0">{copy.off}</option>
        {DISAPPEAR_TIMERS_S.map((s) => <option key={s} value={String(s)}>{copy.after(s)}</option>)}
      </select>
      {failed ? <p className="om-settings__status" role="alert">{copy.failed}</p> : null}
    </section>
  );
}
