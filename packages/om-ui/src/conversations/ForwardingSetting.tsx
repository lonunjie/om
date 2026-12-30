import { useId } from "react";
import { isTerminalOutcome, type SyncedKey } from "@om/platform-api";
import { useLiveQuery, useOperation, type SettingsServices } from "../devices/operation";
import { Text } from "../shell/primitives/Text";
import { InfoMore } from "../shell/primitives/InfoMore";
import type { ConversationCopy } from "./copy";

export type ForwardingName = Extract<SyncedKey, { kind: "forwarding" }>["name"];

/**
 * One of the account's two choices about forwarding (ADR-0442), as Core holds it: on unless turned off, on any of the
 * account's devices. `undefined` while it is being read, `null` if it cannot be read.
 */
export function useForwardingChoice(services: SettingsServices, name: ForwardingName): boolean | null | undefined {
  const live = useLiveQuery(services, { kind: "GetSynced", ctx: services.ctx }, "forwarding");
  if (live.status === "loading") return undefined;
  if (live.status === "failed") return null;
  return live.value.value.entries.find((e) => e.key.kind === "forwarding" && e.key.name === name)?.value !== "off";
}

/** The switch for one of the two. It shows what Core holds, never the tap. */
export function ForwardingSetting({ services, name, copy }: { readonly services: SettingsServices; readonly name: ForwardingName; readonly copy: ConversationCopy["forwardSettings"][ForwardingName] }) {
  const on = useForwardingChoice(services, name);
  const op = useOperation(services);
  const hint = useId();
  if (on === undefined) return null;
  const outcome = op.state.phase === "observing" ? op.state.outcome : null;
  const failed = on === null || op.state.phase === "failed" || (outcome !== null && outcome.kind !== "Committed" && isTerminalOutcome(outcome));
  return (
    <section className="om-link-setting" aria-label={copy.heading}>
      <Text as="h3" size="md" weight="bold">{copy.heading}</Text>
      <label className="om-contact__calls">
        <input type="checkbox" role="switch" checked={on === true} disabled={on === null || op.locked} aria-describedby={hint}
          onChange={(e) => { void op.run("set-forwarding", { name, on: e.target.checked }); }} />
        {" "}<Text as="span" weight="bold">{copy.label}</Text>
      </label>
      <div id={hint}><InfoMore line={copy.hint} label={copy.moreLabel} more={copy.more} /></div>
      {failed ? <p className="om-settings__status" role="alert">{copy.failed}</p> : null}
    </section>
  );
}
