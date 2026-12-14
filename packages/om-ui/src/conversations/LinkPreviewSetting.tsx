import { useId } from "react";
import { Text } from "../shell/primitives/Text";
import type { ConversationCopy } from "./copy";

/**
 * The Link previews switch (ADR-0320 section 6, ADR-0327). Off until the person turns it on. It only lets the composer offer a
 * card built from a pasted page title or a typed one; it never makes this device or any service open a link.
 */
export function LinkPreviewSetting({ on, onChange, copy }: { readonly on: boolean; readonly onChange: (next: boolean) => void; readonly copy: ConversationCopy["attachments"]["linkPreview"]["setting"] }) {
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
