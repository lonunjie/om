import { useEffect, useState } from "react";
import { Text } from "../shell/primitives/Text";
import type { TypingService } from "./typing";

/**
 * The quiet line "Ana is typing" under the timeline. It is plain text with no motion (so nothing to reduce), announced politely,
 * and shows only what Core reports; it never says that hints always work and renders nothing at all while no hint is up.
 */
export function TypingIndicator({ service, conversationId, name, words }: {
  readonly service: TypingService;
  readonly conversationId: string;
  readonly name: string;
  readonly words: (name: string) => string;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(false);
    return service.watch(conversationId, setVisible);
  }, [service, conversationId]);
  return (
    <div className="om-conv__typing" aria-live="polite">
      {visible ? <Text as="p" size="sm" tone="secondary">{words(name)}</Text> : null}
    </div>
  );
}
