import { useEffect, useRef, useState } from "react";
import type { GroupId, GroupLinkPreview } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import { Sheet } from "../shell/layout/Sheet";
import type { ConversationServices } from "../conversations/services";
import { focusLost } from "../shell/primitives/focus";
import type { GroupsCopy } from "./copy";
import { groupApiOf, runGroupAction } from "./services";
import "./groups.css";

/**
 * What a person who opened a group link sees (ADR-0373). Reading the link sends nothing; only "Ask to join" does, and the sheet says
 * before that who learns what. The name is the link maker's word, so it is said as that.
 */
export function GroupLinkJoin({ services, copy, text, onClose, onOpenGroup, onAsked }: {
  readonly services: ConversationServices; readonly copy: GroupsCopy; readonly text: string;
  readonly onClose: () => void; readonly onOpenGroup: (id: GroupId) => void; readonly onAsked: () => void;
}) {
  const c = copy.links;
  const [preview] = useState<GroupLinkPreview | null>(() => {
    try { return groupApiOf(services)?.linkPreview?.(services.ctx, text) ?? null; } catch { return null; }
  });
  const [asked, setAsked] = useState(preview?.state === "asked");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // "Ask to join" is gone once it worked: put the keyboard and screen reader on what replaced it.
  const waiting = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  useEffect(() => { if (asked && pressed.current && focusLost()) waiting.current?.focus({ preventScroll: true }); }, [asked]);
  const ask = async (): Promise<void> => {
    pressed.current = true;
    setBusy(true);
    setProblem(null);
    const r = await runGroupAction(services, "group-link-join", { text });
    setBusy(false);
    if (r.ok) { setAsked(true); onAsked(); } else setProblem(copy.refused(r.refused));
  };
  const group = preview?.state === "already_member" ? preview.conversationId : null;
  return (
    <Sheet title={c.joinTitle} closeLabel={c.close} onClose={onClose}>
      <div className="om-group-page">
        {preview === null ? <Text as="p">{c.invalid}</Text> : (
          <>
            <Text as="p" weight="bold"><bdi>{c.joinName(preview.name)}</bdi></Text>
            {asked ? (
              <div ref={waiting} role="status" tabIndex={-1}>
                <Text as="p">{c.asked}</Text>
                <Text as="p" size="sm" tone="secondary">{c.askedNote}</Text>
              </div>
            ) : preview.state === "expired" ? <Text as="p">{c.ended}</Text> : preview.state === "already_member" ? <Text as="p">{c.member}</Text> : (
              <>
                <Text as="p" size="sm" tone="secondary">{c.joinUnchecked}</Text>
                <Text as="p" size="sm">{c.joinSeen}</Text>
                <div className="om-request__actions">
                  <Button variant="primary" disabled={busy} onClick={() => { void ask(); }}>{c.ask}</Button>
                  <Button variant="quiet" onClick={onClose}>{c.notNow}</Button>
                </div>
              </>
            )}
          </>
        )}
        {group === null ? null : <Button variant="primary" onClick={() => { onOpenGroup(group); }}>{c.open}</Button>}
        {problem === null ? null : <p role="alert" className="om-group-form__problem">{problem}</p>}
      </div>
    </Sheet>
  );
}
