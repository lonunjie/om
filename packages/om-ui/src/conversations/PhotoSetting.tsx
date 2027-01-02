// SPDX-License-Identifier: MPL-2.0
// "Show photos without a tap" (ADR-0473): off until the person turns it on, and the cost is said beside the switch.
import { useId } from "react";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";

export function PhotoSetting({ on, onChange, copy }: { readonly on: boolean; readonly onChange: (next: boolean) => void; readonly copy: ConversationCopy["attachments"]["photo"]["setting"] }) {
  const hint = useId();
  return (
    <section className="om-link-setting" aria-label={copy.heading}>
      <Text as="h3" size="md" weight="bold">{copy.heading}</Text>
      <label className="om-contact__calls">
        <input type="checkbox" role="switch" checked={on} aria-describedby={hint} onChange={(e) => { onChange(e.target.checked); }} />
        {" "}<Text as="span" weight="bold">{copy.label}</Text>
      </label>
      <Text as="p" size="sm" tone="secondary" id={hint}>{copy.hint}</Text>
    </section>
  );
}
