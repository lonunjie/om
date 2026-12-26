import { useEffect, useId, useState } from "react";
import { isTerminalOutcome } from "@om/platform-api";
import { useLiveQuery, useOperation, type SettingsServices } from "../devices/operation";
import { Text } from "../shell/primitives/Text";
import { InfoMore } from "../shell/primitives/InfoMore";
import type { ConversationCopy } from "./copy";

/** What a contact's Beacon says about them (ADR-0403). `at` is in milliseconds, rounded down by the Beacon to five minutes. */
export type PresenceLine = { readonly state: "online" } | { readonly state: "seen"; readonly at: number };

/** Supplied by a host that can ask a Beacon. Nothing about presence is offered or shown without it. */
export interface PresenceService {
  /** Follows one one-to-one chat while it is on screen; `null` while there is nothing to say. Returns how to stop. */
  watch(conversationId: string, listener: (line: PresenceLine | null) => void): () => void;
}

/** "Online" or "Last seen …" under the name. Absence says nothing: it never means the person is away or ignoring anyone. */
export function PresenceStatus({ service, conversationId, copy }: { readonly service: PresenceService; readonly conversationId: string; readonly copy: ConversationCopy["presence"] }) {
  const [line, setLine] = useState<PresenceLine | null>(null);
  useEffect(() => {
    setLine(null);
    return service.watch(conversationId, setLine);
  }, [service, conversationId]);
  if (line === null) return null;
  return <Text as="p" size="sm" tone="secondary" className="om-conv-view__presence">{line.state === "online" ? copy.online : copy.lastSeen(line.at)}</Text>;
}

/** The one switch (ADR-0403): both directions, off until the person turns it on. It shows what Core holds, never the tap. */
export function PresenceSetting({ services, copy }: { readonly services: SettingsServices; readonly copy: ConversationCopy["presence"]["setting"] }) {
  const live = useLiveQuery(services, { kind: "GetPresence", ctx: services.ctx }, "presence");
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
          onChange={(e) => { void op.run("set-presence", { on: e.target.checked }); }} />
        {" "}<Text as="span" weight="bold">{copy.label}</Text>
      </label>
      <div id={hint}>{value?.available === false ? <Text as="p" size="sm" tone="secondary">{copy.unavailable}</Text> : <InfoMore line={copy.hint} label={copy.moreLabel} more={copy.more} />}</div>
      {failed ? <p className="om-settings__status" role="alert">{copy.failed}</p> : null}
    </section>
  );
}
