import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";
import { MUTE_ALWAYS, MUTE_HOURS_MS, MUTE_WEEK_MS, type MuteControl } from "./mute";

export interface MuteRowProps {
  readonly mute: MuteControl;
  readonly copy: ConversationCopy["contact"]["mute"];
  /** The clock (tests pass their own). */
  readonly now?: () => number;
}

/** Contact sheet: mute this chat on this device for 8 hours, a week or until turned back on, or unmute (ADR-0311). */
export function MuteRow({ mute, copy, now = Date.now }: MuteRowProps) {
  const muted = mute.until !== undefined && mute.until > now();
  return (
    <section className="om-contact__mute" aria-labelledby="om-contact-mute-h">
      <Text as="h3" size="md" weight="bold" id="om-contact-mute-h">{copy.heading}</Text>
      <Text as="p" size="sm" tone="secondary">{copy.hint}</Text>
      {muted ? (
        <>
          <Text as="p" role="status">{mute.until === MUTE_ALWAYS ? copy.mutedAlways : copy.mutedUntil(mute.until)}</Text>
          <div className="om-contact__actions"><Button onClick={() => { mute.set(null); }}>{copy.unmute}</Button></div>
        </>
      ) : (
        <div className="om-contact__actions">
          <Button onClick={() => { mute.set(now() + MUTE_HOURS_MS); }}>{copy.hours}</Button>
          <Button onClick={() => { mute.set(now() + MUTE_WEEK_MS); }}>{copy.week}</Button>
          <Button onClick={() => { mute.set(MUTE_ALWAYS); }}>{copy.always}</Button>
        </div>
      )}
    </section>
  );
}
