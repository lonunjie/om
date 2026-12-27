import { useState } from "react";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";

/** Chat or group info: drop every message of this chat from this device only, after one question (ADR-0411). */
export function ClearChatRow({ services, conversationId, copy, onCleared }: {
  readonly services: ConversationServices;
  readonly conversationId: string;
  readonly copy: ConversationCopy["change"];
  readonly onCleared?: (() => void) | undefined;
}) {
  const [asking, setAsking] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const clear = (): void => {
    setAsking(false);
    const r = resolveIntent(services, "clear-chat", { conversationId });
    if (r.status !== "intent") { setSaid(copy.clearFailed); return; }
    const fail = (): void => { setSaid(copy.clearFailed); };
    services.client.dispatch(r.intent).then((h) => firstOutcome(services, h.operationId)).then((o) => {
      if (o.kind === "Rejected") fail(); else { setSaid(copy.clearDone); onCleared?.(); }
    }, fail);
  };
  return (
    <section className="om-contact__archive" aria-label={copy.clear}>
      {said === null ? null : <Text as="p" role="status">{said}</Text>}
      {asking ? (
        <div role="group" aria-label={copy.clearTitle}>
          <Text as="p" size="sm">{copy.clearBody}</Text>
          <div className="om-contact__actions">
            <Button variant="danger" onClick={clear}>{copy.clear}</Button>
            <Button variant="quiet" autoFocus onClick={() => { setAsking(false); }}>{copy.cancel}</Button>
          </div>
        </div>
      ) : (
        <div className="om-contact__actions">
          <Button onClick={() => { setSaid(null); setAsking(true); }}>{copy.clear}</Button>
        </div>
      )}
    </section>
  );
}
