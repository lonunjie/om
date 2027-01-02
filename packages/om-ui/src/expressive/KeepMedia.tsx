// SPDX-License-Identifier: MPL-2.0
// What a person can do with a GIF or sticker in a chat (ADR-0476): keep it, and turn on the service a GIF came from.
// Nothing is fetched until a button is pressed.
import { useEffect, useState } from "react";
import type { AttachmentView, ConversationId, MessageId } from "@om/platform-api";
import type { ConversationServices } from "../conversations/services";
import { Button } from "../shell/primitives/Button";
import { creditTitle, fromCommons } from "./gif";
import { useGifLevel } from "./gifLevel";
import type { ExpressiveSurface } from "./host";
import { ExpressivePickerSheet } from "./Picker";

const GIF_KEEP_MAX = 4 * 1024 * 1024;

export function KeepMedia({ services, surface, conversationId, messageId, text, attachments }: {
  readonly services: ConversationServices;
  readonly surface: ExpressiveSurface;
  readonly conversationId: ConversationId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: readonly AttachmentView[] | undefined;
}) {
  const { ctx, client, registry } = services;
  const { copy, describe, gifs } = surface;
  const level = useGifLevel(services, gifs);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [sticker, setSticker] = useState<{ readonly index: number; readonly label: string } | null>(null);
  const webp = attachments?.find((a) => a.mediaType === "image/webp");
  const gif = attachments?.find((a) => a.mediaType === "image/gif" && a.state === "remote" && a.size <= GIF_KEEP_MAX);
  const index = webp?.index;

  // A sticker is told from a plain picture by its expressive reference.
  useEffect(() => {
    let current = true;
    setSticker(null);
    if (index !== undefined) {
      void describe(ctx, messageId, { kind: "attachment", index }).then((found) => {
        if (current && found !== null) setSticker({ index, label: found.altText });
      }, () => undefined);
    }
    return () => { current = false; };
  }, [ctx, describe, messageId, index]);

  const expressive = client.expressive;
  const files = client.attachments;
  if (expressive?.available() !== true || files === undefined) return null;
  const keep = (at: number, action: (bytes: Uint8Array) => { readonly actionId: string; readonly params: Record<string, unknown> }, done: string, failed: string) => {
    setBusy(true);
    setStatus("");
    void (async () => {
      const opened = await files.open(ctx, messageId, at);
      if (!opened.ok) return false;
      const r = registry.resolve({ ...action(opened.bytes), ctx, origin: "direct" });
      return r.status === "expressive" && "accepted" in await expressive.do(ctx, r.intent);
    })().then((ok) => { setStatus(ok ? done : failed); }, () => { setStatus(failed); }).finally(() => { setBusy(false); });
  };
  const service = gifs !== undefined && level !== null && level !== "maximum" && !gifs.enabled(ctx.profileId) && fromCommons(text);
  if (sticker === null && gif === undefined && !service) return null;
  return <div className="om-keep-media">
    {sticker === null ? null : <Button variant="quiet" disabled={busy} onClick={() => {
      keep(sticker.index, (bytes) => ({ actionId: "add-sticker", params: { label: sticker.label.slice(0, 64), webp: bytes } }), copy.stickerSaved, copy.saveStickerFailed);
    }}>{copy.stickerSaveReceived}</Button>}
    {gif === undefined || expressive.savedGifs === undefined ? null : <Button variant="quiet" disabled={busy} onClick={() => {
      const credit = fromCommons(text) ? text : "";
      keep(gif.index, (bytes) => ({ actionId: "save-gif", params: { title: creditTitle(credit), credit, gif: bytes } }), copy.gifKept, copy.gifKeepFailed);
    }}>{copy.gifSaveReceived}</Button>}
    {!service ? null : <Button variant="quiet" aria-haspopup="dialog" onClick={() => { setOpen(true); }}>{copy.gifSameService}</Button>}
    <span role="status">{status}</span>
    {open ? <ExpressivePickerSheet services={services} surface={surface} conversationId={conversationId} startAt="gifs" onClose={() => { setOpen(false); }} /> : null}
  </div>;
}
