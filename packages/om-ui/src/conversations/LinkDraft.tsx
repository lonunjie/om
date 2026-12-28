import { plainOf } from "./markup";
import { useState } from "react";
import type { ClipboardEvent } from "react";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import type { AttachmentCopy } from "./copy";
import { carries, cleanTitle, hostOf, linksIn, previewFromPaste, type DraftPreview } from "./linkPreviewDraft";

/**
 * The offered link card of a draft (ADR-0327), for chats and groups. It is shown and sent only while the draft still carries
 * its link as a word. `enabled` is off unless the person turned previews on and the chat has no disappearing timer.
 */
export function useLinkDraft(enabled: boolean, draft: string) {
  const [preview, setPreview] = useState<DraftPreview | null>(null);
  const shown = enabled && preview !== null && carries(draft, preview.url) ? preview : null;
  const firstLink = enabled && shown === null ? (linksIn(draft).find((url) => linksIn(plainOf(draft)).includes(url)) ?? null) : null;
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!enabled || shown !== null) return;
    const offered = previewFromPaste(e.clipboardData.getData("text/html"), e.clipboardData.getData("text/plain"));
    if (offered !== null) setPreview(offered);
  };
  /** The card to send with exactly this text: only with its link still in it, and only with a title. */
  const cardFor = (text: string): DraftPreview | null => {
    const title = preview === null ? "" : cleanTitle(preview.title);
    return enabled && preview !== null && carries(text, preview.url) && title !== "" ? { url: preview.url, title } : null;
  };
  return { shown, firstLink, setPreview, onPaste, cardFor };
}

/** The card being written (its title is editable), or the button that offers one for the draft's first link. */
export function LinkDraft({ link, copy, busy, offer, spellCheck = false }: { readonly link: ReturnType<typeof useLinkDraft>; readonly copy: AttachmentCopy["linkPreview"]; readonly busy: boolean; readonly offer: boolean; readonly spellCheck?: boolean }) {
  const { shown, firstLink, setPreview } = link;
  return (
    <>
      {shown === null ? null : (
        <div className="om-link-draft" role="group" aria-label={copy.card(hostOf(shown.url))}>
          <span className="om-link-draft__host">{hostOf(shown.url)}</span>
          <input className="om-link-draft__title" aria-label={copy.titleLabel} value={shown.title} maxLength={256} disabled={busy}
            spellCheck={spellCheck} autoComplete="off" onChange={(e) => { setPreview({ url: shown.url, title: e.target.value }); }} />
          <IconButton className="om-link-draft__remove" label={copy.remove} icon={<Icon name="close" size={18} />} disabled={busy} onClick={() => { setPreview(null); }} />
        </div>
      )}
      {firstLink === null || !offer ? null : (
        <Button variant="quiet" className="om-link-draft__offer" disabled={busy} onClick={() => { setPreview({ url: firstLink, title: "" }); }}>{copy.offer}</Button>
      )}
    </>
  );
}
