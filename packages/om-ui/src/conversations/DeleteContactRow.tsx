// SPDX-License-Identifier: MPL-2.0
// "Delete contact" (ADR-0476): one question that says what goes, what the other person sees, and that it is not a block.
import { useState } from "react";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";

export function DeleteContactRow({ services, conversationId, copy, onDeleted }: {
  readonly services: ConversationServices;
  readonly conversationId: string;
  readonly copy: ConversationCopy["contact"]["remove"];
  readonly onDeleted?: (() => void) | undefined;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = (): void => {
    setAsking(false);
    const r = resolveIntent(services, "delete-contact", { conversationId });
    if (r.status !== "intent") { setFailed(true); return; }
    setBusy(true);
    const fail = (): void => { setBusy(false); setFailed(true); };
    services.client.dispatch(r.intent).then((h) => firstOutcome(services, h.operationId)).then((o) => {
      if (o.kind === "Rejected") fail(); else onDeleted?.();
    }, fail);
  };
  return (
    <section className="om-contact__block" aria-label={copy.button}>
      {failed ? <p className="om-settings__status" role="alert">{copy.failed}</p> : null}
      {asking ? (
        <div role="group" aria-label={copy.prompt}>
          <Text as="p" weight="bold">{copy.prompt}</Text>
          <Text as="p" size="sm">{copy.removes}</Text>
          <Text as="p" size="sm">{copy.theirs}</Text>
          <Text as="p" size="sm">{copy.notBlock}</Text>
          <div className="om-contact__actions">
            <Button variant="primary" autoFocus onClick={() => { setAsking(false); }}>{copy.cancel}</Button>
            <Button variant="danger" onClick={remove}>{copy.confirm}</Button>
          </div>
        </div>
      ) : (
        <div className="om-contact__actions">
          <Button variant="quiet" disabled={busy} onClick={() => { setFailed(false); setAsking(true); }}>{copy.button}</Button>
        </div>
      )}
    </section>
  );
}
