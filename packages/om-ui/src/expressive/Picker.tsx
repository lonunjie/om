// SPDX-License-Identifier: MPL-2.0
import { useEffect, useId, useRef, useState } from "react";
import { PACK_FILE_MAX_BYTES, PACK_FILE_MEDIA_TYPE } from "@om/platform-api";
import type { ConversationId, DecodedExpressive, ExpressiveApi, ExpressivePackFileReview, SavedGif, ExpressivePackItem, ExpressivePackPreview, ExpressivePicker, ExpressiveQueryResult, MessageId, PickedFile } from "@om/platform-api";
import { resolveIntent, settledOutcome, type ConversationServices } from "../conversations/services";
import { Sheet } from "../shell/layout/Sheet";
import { Button } from "../shell/primitives/Button";
import { Canvas } from "./Asset";
import { MakeSticker } from "./MakeSticker";
import { GifPanel, type KeptGif } from "./GifPanel";
import { gifCredit, type GifResult } from "./gif";
import { useGifLevel } from "./gifLevel";
import type { ExpressiveCopy } from "./copy";
import type { ExpressiveSurface } from "./host";
import "./expressive.css";

type PickerItem = ExpressivePicker["items"][number];
type Packs = ExpressiveQueryResult["packs"];
/** Larger results are not offered: a picker is not a download manager. */
const GIF_MAX_BYTES = 8 * 1024 * 1024;

type Panel =
  | { kind: "packs"; packs: Packs }
  | { kind: "items" | "details" | "remove"; picker: ExpressivePicker }
  | { kind: "make" }
  | { kind: "gifs" }
  | { kind: "review"; preview: ExpressivePackPreview; updating: boolean; file?: { ticket: number; sender?: string } };

interface ControlProps {
  readonly services: ConversationServices;
  readonly surface: ExpressiveSurface;
  readonly conversationId?: ConversationId;
  readonly reactionTo?: MessageId;
  /** The group reply thread a sticker goes into (ADR-0456). */
  readonly threadRootId?: string;
  readonly receivedPack?: { readonly messageId: MessageId; readonly index: number; readonly sender: string };
  readonly localPack?: PickedFile;
  readonly onSent?: () => void;
  /** Open on the GIFs, for someone who received one (ADR-0478). */
  readonly startAt?: "gifs";
}

export function ExpressivePickerControl(props: ControlProps) {
  const [open, setOpen] = useState(false);
  if (props.services.client.expressive?.available() !== true) return null;
  return <>
    <Button variant="quiet" aria-haspopup="dialog" onClick={() => { setOpen(true); }}>{props.surface.copy.picker}</Button>
    {open ? <ExpressivePickerSheet {...props} onClose={() => { setOpen(false); }} /> : null}
  </>;
}

export function ExpressivePickerSheet({ onClose, ...props }: ControlProps & { readonly onClose: () => void }) {
  const api = props.services.client.expressive;
  if (api?.available() !== true) return null;
  const title = props.receivedPack !== undefined || props.localPack !== undefined ? props.surface.copy.review : props.reactionTo === undefined ? props.surface.copy.picker : props.surface.copy.reactions;
  return <Sheet title={title} closeLabel={props.surface.copy.close} onClose={onClose}>
    <Picker {...props} api={api} />
  </Sheet>;
}

/** Picks or drops a sticker pack file (ADR-0254): it sits under the list of packs. */
function PackFileChooser({ surface, disabled, onFile, onError }: {
  readonly surface: ExpressiveSurface;
  readonly disabled: boolean;
  readonly onFile: (file: PickedFile) => void;
  readonly onError: (status: string) => void;
}) {
  const { copy, files } = surface;
  const picking = useRef(false);
  const mounted = useRef(false);
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return <div ref={region} className="om-expressive-picker__import" onDragOver={(event) => {
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
  }} onDrop={(event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    if (disabled || picking.current) return;
    const [file] = Array.from(event.dataTransfer.files);
    if (event.dataTransfer.files.length !== 1 || file === undefined) { onError(copy.choosePackFile); return; }
    region.current?.querySelector("button")?.focus();
    onFile({ name: file.name, size: file.size, mimeType: file.type, bytes: async () => new Uint8Array(await file.arrayBuffer()) });
  }}>
    {files === undefined ? null : <Button disabled={disabled} aria-haspopup="dialog" onClick={(event) => {
      if (picking.current) return;
      event.currentTarget.focus();
      picking.current = true;
      void files.pick({ accept: [".ompack"], multiple: false }).then((picked) => {
        if (!mounted.current) return;
        const [file] = picked;
        if (picked.length > 1) onError(copy.choosePackFile);
        else if (file !== undefined) onFile(file);
      }).catch(() => {
        if (mounted.current) onError(copy.reviewFailed);
      }).finally(() => { picking.current = false; });
    }}>{copy.importFile}</Button>}
    <p>{copy.dropFile}</p>
  </div>;
}

function Provenance({ signedBy, copy }: { readonly signedBy: readonly (readonly number[])[]; readonly copy: ExpressiveCopy }) {
  if (signedBy.length === 0) return <p>{copy.unsigned}</p>;
  return <div><span>{copy.signedBy}</span>
    <ul>{signedBy.map((id) => {
      const evidence = id.map((byte) => byte.toString(16).padStart(2, "0")).join("");
      return <li key={evidence}><bdi>{evidence}</bdi></li>;
    })}</ul>
  </div>;
}

function PackReview({ preview, copy, sender }: { readonly preview: ExpressivePackPreview; readonly copy: ExpressiveCopy; readonly sender?: string | undefined }) {
  // Every author-supplied field is inert, direction-isolated text. Source addresses never become links.
  return <>
    <h3 tabIndex={-1} data-expressive-heading><bdi>{preview.title}</bdi></h3>
    {sender === undefined ? null : <p>{copy.fileSentBy} <bdi>{sender}</bdi></p>}
    {preview.description === null ? null : <p><bdi>{preview.description}</bdi></p>}
    {preview.creatorDisplay === null ? null : <p>{copy.creator} <bdi>{preview.creatorDisplay}</bdi></p>}
    <Provenance signedBy={preview.signedBy} copy={copy} />
    <p>{copy.release(preview.sequence)}</p>
    <p>{copy.controllers(preview.threshold, preview.controllerCount)}</p>
    <p>{copy.itemCount(preview.itemCount)} · {copy.size(preview.size)}</p>
    {preview.spdxId === null && preview.licenseUrl === null && preview.licenseTextHash === null ? <p>{copy.undeclaredLicense}</p> : (
      <p>{copy.declaredLicense} <bdi>{[preview.spdxId, preview.licenseUrl, preview.licenseTextHash].filter(Boolean).join(" · ")}</bdi></p>
    )}
    <p>{copy.perDevice}</p>
  </>;
}

// A profile switch or dismissal can abort while a Core promise is pending.
const cancelled = (signal: AbortSignal): boolean => signal.aborted;

function Picker({ services, surface, conversationId, reactionTo, threadRootId, receivedPack, localPack, onSent, startAt, api }: ControlProps & { readonly api: ExpressiveApi }) {
  const { copy } = surface;
  const { ctx } = services;
  const [panel, setPanel] = useState<Panel | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [allowUploadReuse, setAllowUploadReuse] = useState(false);
  const exposureId = useId();
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  // Thumbnails decode one at a time.
  const decoding = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = <T,>(work: () => Promise<T>): Promise<T> => {
    const next = decoding.current.then(work, work);
    decoding.current = next.catch(() => undefined);
    return next;
  };
  const [previewItem, setPreviewItem] = useState<{ selection: ExpressivePackItem; item: PickerItem } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const life = useRef<AbortController | null>(null);
  const locked = useRef(false);
  const targetTitle = panel?.kind;
  const readPacks = () => api.query(ctx, { kind: "packs" });

  useEffect(() => {
    const job = new AbortController();
    life.current = job;
    void (async () => {
      try {
        const packs = await api.query(ctx, { kind: "packs" });
        if (cancelled(job.signal)) return;
        if (startAt === "gifs") { setPanel({ kind: "gifs" }); await readKept(job.signal); return; }
        if (localPack !== undefined) { await reviewLocal(localPack, packs, job.signal); return; }
        if (receivedPack === undefined) { setPanel({ kind: "packs", packs }); return; }
        const opened = await services.client.attachments?.open(ctx, receivedPack.messageId, receivedPack.index);
        if (cancelled(job.signal)) return;
        if (!opened?.ok || opened.mediaType !== PACK_FILE_MEDIA_TYPE) { setStatus(copy.reviewFailed); return; }
        const reviewed = await api.reviewPackFile(ctx, opened.bytes);
        if (cancelled(job.signal)) {
          if ("ticket" in reviewed) void api.discardPackFile(ctx, reviewed.ticket).catch(() => undefined);
          return;
        }
        if ("refused" in reviewed) { setStatus(packRefusal(copy, reviewed.refused)); return; }
        setPanel(filePanel(reviewed, packs, receivedPack.sender));
      } catch { if (!cancelled(job.signal)) setStatus(receivedPack === undefined && localPack === undefined ? copy.loadFailed : copy.reviewFailed); }
    })();
    return () => { job.abort(); };
  }, [api, ctx, copy, receivedPack, localPack, reviewAttempt, startAt, services.client.attachments]);

  const ticket = panel?.kind === "review" ? panel.file?.ticket : undefined;
  useEffect(() => () => {
    if (ticket !== undefined) void api.discardPackFile(ctx, ticket).catch(() => undefined);
  }, [api, ctx, ticket]);

  useEffect(() => {
    root.current?.querySelector<HTMLElement>("[data-expressive-heading]")?.focus({ preventScroll: true });
  }, [targetTitle]);

  const run = (working: string, failure: string, work: (signal: AbortSignal) => Promise<void>) => {
    const signal = life.current?.signal;
    if (locked.current || signal === undefined || cancelled(signal)) return;
    locked.current = true;
    setBusy(true);
    setStatus(working);
    void work(signal).catch(() => {
      if (!cancelled(signal)) setStatus(failure);
    }).finally(() => {
      locked.current = false;
      if (!cancelled(signal)) setBusy(false);
    });
  };

  const openPack = (packId: string) => {
    run(copy.loading, copy.loadFailed, async (signal) => {
      const picker = await api.query(ctx, { kind: "picker", packId });
      if (cancelled(signal)) return;
      if (picker === null) { setStatus(copy.loadFailed); return; }
      setAllowUploadReuse(false);
      setEditing(false);
      setPreviewItem(null);
      setPanel({ kind: "items", picker });
      setStatus("");
    });
  };

  const back = () => {
    run(copy.loading, copy.loadFailed, async (signal) => {
      const packs = await readPacks();
      if (cancelled(signal)) return;
      setPreviewItem(null);
      setPanel({ kind: "packs", packs });
      setStatus("");
    });
  };

  const mutate = async (actionId: string, params: Readonly<Record<string, unknown>>) => {
    const r = services.registry.resolve({ actionId, params, ctx, origin: "direct" });
    return r.status === "expressive" && "accepted" in await api.do(ctx, r.intent);
  };

  const selection = (picker: ExpressivePicker, item: PickerItem) => ({
    packId: picker.packId, releaseId: picker.pack.releaseId, itemId: item.itemId,
  });
  const useItem = (picker: ExpressivePicker, item: PickerItem) => {
    if (conversationId === undefined) return;
    const failure = reactionTo === undefined ? copy.sendFailed : copy.reactionFailed;
    run(reactionTo === undefined ? copy.sending : copy.reacting, failure, async (signal) => {
      const key = item.reactionKey;
      if (pending || (reactionTo !== undefined && typeof key !== "string")) return;
      const selected = selection(picker, item);
      const bytes = await surface.readCached?.(ctx, item.ciphertextDigest ?? item.blobId);
      if (cancelled(signal)) return;
      if (bytes == null) { setStatus(copy.missingItem); return; }
      const prepared = reactionTo === undefined && allowUploadReuse && api.blobExposure?.("shared_blob") != null
        ? await api.prepare(ctx, selected, bytes, "shared_blob")
        : await api.prepare(ctx, selected, bytes);
      if (cancelled(signal)) return;
      if (!prepared.ok) { setStatus(failure); return; }
      setAllowUploadReuse(false);
      const actionId = reactionTo === undefined ? "send-sticker" : "set-custom-reaction";
      const r = resolveIntent(services, actionId, {
        conversationId, blobId: prepared.blobId, ...(reactionTo === undefined ? (threadRootId === undefined ? {} : { threadRootId }) : { messageId: reactionTo, key }),
      });
      if (r.status !== "intent") { setStatus(failure); return; }
      // A lost acknowledgement can still be a send. Keep it pending and never create a new operation as a retry.
      setPending(true);
      setStatus(copy.pending);
      const handle = await services.client.dispatch(r.intent).catch(() => null);
      if (handle === null) return;
      const outcome = await settledOutcome(services, handle.operationId).catch(() => null);
      if (!cancelled(signal)) {
        if (outcome?.kind === "Rejected") { setPending(false); setStatus(failure); }
        if (outcome?.kind === "NeedsUserAction") setStatus(copy.needsAction[outcome.action]);
        if (outcome?.kind === "PendingAuthorization") setStatus(copy.approval);
        if (outcome?.kind === "Committed") { setPending(false); setStatus(reactionTo === undefined ? copy.sent : copy.reacted); onSent?.(); }
      }
      if (outcome?.kind !== "Committed") return;
      try {
        // Closing the sheet after sending does not undo the committed selection.
        const recent = await api.do(ctx, { ...selected, kind: "update_picker", change: { kind: "recent" } });
        if (cancelled(signal)) return;
        const next = await api.query(ctx, { kind: "picker", packId: picker.packId });
        if (cancelled(signal)) return;
        if (next !== null) setPanel({ kind: "items", picker: next });
        if (!("accepted" in recent) || next === null) setStatus(copy.recentFailed);
      } catch {
        if (!cancelled(signal)) setStatus(copy.recentFailed);
      }
    });
  };

  const canMake = reactionTo === undefined && surface.files !== undefined && services.client.expressive !== undefined;
  // Kept GIFs and their first frames (ADR-0478).
  const level = useGifLevel(services, surface.gifs);
  const [kept, setKept] = useState<readonly KeptGif[] | null>(null);
  const readKept = async (signal: AbortSignal) => {
    if (api.savedGifs === undefined || api.openSavedGif === undefined) return;
    const list: KeptGif[] = [];
    for (const gif of await api.savedGifs(ctx)) {
      list.push({ gif, bytes: await api.openSavedGif(ctx, gif.id) });
      if (cancelled(signal)) return;
    }
    setKept(list);
  };
  const showGifs = () => {
    setStatus("");
    setPanel({ kind: "gifs" });
    run("", copy.loadFailed, async (signal) => { await readKept(signal); if (!cancelled(signal)) setStatus(""); });
  };
  const keepGif = (gif: GifResult) => {
    run(copy.gifKeeping, copy.gifKeepFailed, async (signal) => {
      if (surface.gifs === undefined) return;
      const bytes = await surface.gifs.file(ctx.profileId, gif, signal);
      if (!await mutate("save-gif", { title: gif.title, credit: gifCredit(gif), gif: bytes })) throw new Error("not kept");
      await readKept(signal);
      if (!cancelled(signal)) setStatus(copy.gifKept);
    });
  };
  const removeGif = (gif: SavedGif) => {
    run(copy.removing, copy.removeFailed, async (signal) => {
      if (!await mutate("remove-gif", { id: gif.id })) throw new Error("removal refused");
      await readKept(signal);
      if (!cancelled(signal)) setStatus("");
    });
  };
  // The picked GIF is sealed and sent like any file, with its credit as the text (ADR-0475).
  const sendGif = (load: (signal: AbortSignal) => Promise<Uint8Array | null>, credit: string) => {
    run(copy.gifSending, copy.gifSendFailed, async (signal) => {
      const attachments = services.client.attachments;
      if (conversationId === undefined || attachments === undefined) return;
      const bytes = await load(signal);
      if (bytes === null) throw new Error("no such GIF");
      const prepared = await attachments.prepare(ctx, bytes, { mediaType: "image/gif", filename: "animation.gif" });
      if (!prepared.ok || cancelled(signal)) { if (!cancelled(signal)) setStatus(copy.gifSendFailed); return; }
      const r = resolveIntent(services, "send-attachments", {
        conversationId, text: credit, attachments: [{ blobId: prepared.blobId }],
        ...(threadRootId === undefined ? {} : { threadRootId }),
      });
      if (r.status !== "intent") throw new Error("send refused");
      const handle = await services.client.dispatch(r.intent);
      const outcome = await settledOutcome(services, handle.operationId);
      if (cancelled(signal)) return;
      setStatus(outcome.kind === "Rejected" ? copy.gifSendFailed : copy.gifSent);
      if (outcome.kind === "Committed") onSent?.();
    });
  };
  const gifBytes = (services.client.attachments?.limits()?.maxBlobBytes ?? 0) - 16;
  const gifButton = (surface.gifs === undefined && api.savedGifs === undefined) || reactionTo !== undefined || conversationId === undefined || gifBytes <= 0 ? null
    : <Button disabled={busy} onClick={showGifs}>{copy.gifs}</Button>;

  const makeButton = !canMake ? null
    : <Button disabled={busy} onClick={() => { setStatus(""); setPanel({ kind: "make" }); }}>{copy.makeSticker}</Button>;

  const saveSticker = (label: string, webp: Uint8Array) => {
    run(copy.savingSticker, copy.saveStickerFailed, async (signal) => {
      const resolved = services.registry.resolve({ actionId: "add-sticker", params: { label, webp }, ctx, origin: "direct" });
      if (resolved.status !== "expressive") throw new Error("sticker refused");
      const result = await api.do(ctx, resolved.intent);
      if ("refused" in result) {
        if (!cancelled(signal)) setStatus(result.refused === "pack_full" ? copy.stickerPackFull : copy.saveStickerFailed);
        return;
      }
      const packs = await readPacks();
      const mine = packs.find(([, pack]) => pack.mine === true)?.[0];
      const picker = mine === undefined || conversationId === undefined ? null : await api.query(ctx, { kind: "picker", packId: mine });
      if (cancelled(signal)) return;
      setEditing(false);
      setPanel(picker === null ? { kind: "packs", packs } : { kind: "items", picker });
      setStatus("");
    });
  };

  // Shared as an ordinary attachment (ADR-0254 ruling 3); the receiver reviews it before installing.
  const sendPack = (picker: ExpressivePicker) => {
    run(copy.sendingPack, copy.sendPackFailed, async (signal) => {
      const attachments = services.client.attachments;
      if (conversationId === undefined || attachments === undefined) return;
      const bytes = await api.exportPackFile?.(ctx, picker.packId);
      if (bytes == null) throw new Error("export refused");
      const prepared = await attachments.prepare(ctx, bytes, { mediaType: PACK_FILE_MEDIA_TYPE, filename: "stickers.ompack" });
      if (!prepared.ok || cancelled(signal)) { if (!cancelled(signal)) setStatus(copy.sendPackFailed); return; }
      const r = resolveIntent(services, "send-attachments", {
        conversationId, text: "", attachments: [{ blobId: prepared.blobId }],
        ...(threadRootId === undefined ? {} : { threadRootId }),
      });
      if (r.status !== "intent") throw new Error("send refused");
      const handle = await services.client.dispatch(r.intent);
      const outcome = await settledOutcome(services, handle.operationId);
      if (cancelled(signal)) return;
      setStatus(outcome.kind === "Rejected" ? copy.sendPackFailed : copy.sentPack);
      if (outcome.kind === "Committed") onSent?.();
    });
  };

  const showItems = (picker: ExpressivePicker) => {
    const eligible = picker.items.filter((item) => reactionTo === undefined
      ? item.kind === "sticker" || item.kind === "loop_animation"
      : typeof item.reactionKey === "string");
    const exposure = reactionTo === undefined && eligible.some((item) => item.cached) && surface.readCached !== undefined
      ? api.blobExposure?.("shared_blob") : null;
    const byId = new Map(eligible.map((item) => [item.itemId, item]));
    const recent = picker.recents.flatMap((id) => byId.get(id) ?? []);
    const groups = [
      { heading: copy.recents, items: recent },
      { heading: copy.favourites, items: eligible.filter((item) => item.favourite) },
      { heading: copy.items, items: eligible },
    ];
    return <>
      <Button variant="quiet" disabled={busy} onClick={back}>{copy.back}</Button>
      <h3 tabIndex={-1} data-expressive-heading><bdi>{picker.pack.title}</bdi></h3>
      <Button variant="quiet" aria-pressed={editing} onClick={() => { setEditing(!editing); setPreviewItem(null); }}>{editing ? copy.doneEditing : copy.edit}</Button>
      {picker.pack.mine === true && reactionTo === undefined ? makeButton : null}
      {picker.pack.shareable !== true || reactionTo !== undefined || api.exportPackFile === undefined || services.client.attachments === undefined ? null
        : <Button variant="quiet" disabled={busy || pending} onClick={() => { sendPack(picker); }}>{copy.sendPack}</Button>}
      <Button variant="quiet" disabled={busy} onClick={() => { setStatus(""); setPanel({ kind: "details", picker }); }}>{copy.details(picker.pack.title)}</Button>
      {eligible.length === 0 ? <p>{copy.emptyItems}</p> : null}
      {exposure == null ? null : <div>
        <label>
          <input type="checkbox" checked={allowUploadReuse} disabled={busy || pending} aria-describedby={exposureId}
            onChange={(event) => { setAllowUploadReuse(event.currentTarget.checked); }} />
          {copy.allowUploadReuse}
        </label>
        <p id={exposureId}>{copy.blobExposure[exposure.kind]}</p>
      </div>}
      {groups.filter((group) => group.items.length !== 0).map(({ heading, items }) => (
        <section key={heading} aria-label={heading}>
          <h4>{heading}</h4>
          <ul className="om-expressive-picker__grid">{items.map((item) => {
            const available = item.cached && surface.readCached !== undefined;
            return <li key={item.itemId}>
              <Button className="om-expressive-picker__tile" disabled={!available || busy || pending} onClick={() => { useItem(picker, item); }}
                aria-label={(reactionTo === undefined ? copy.send : copy.react)(item.label)}
                title={item.altText}>
                {available && surface.decoder !== undefined
                  ? <Thumbnail {...{ services, surface, api, item, inTurn }} selection={{ packId: picker.packId, releaseId: picker.pack.releaseId, itemId: item.itemId }} />
                  : <bdi>{item.label}</bdi>}
              </Button>
              {available ? null : <span>{copy.missingItem}</span>}
              {!editing ? null : <>
                {!available || surface.decoder === undefined ? null : <Button variant="quiet" onClick={() => {
                  setPreviewItem({ selection: selection(picker, item), item });
                }}><bdi>{copy.previewItem(item.label)}</bdi></Button>}
                <Button variant="quiet" disabled={busy} onClick={() => {
                  run(copy.loading, copy.favouriteFailed, async (signal) => {
                    if (!await mutate("set-expressive-favourite", { ...selection(picker, item), present: !item.favourite })) throw new Error("favourite refused");
                    if (cancelled(signal)) return;
                    const next = await api.query(ctx, { kind: "picker", packId: picker.packId });
                    if (cancelled(signal)) return;
                    if (next === null) throw new Error("pack missing");
                    setPanel({ kind: "items", picker: next });
                    setStatus("");
                  });
                }}><bdi>{(item.favourite ? copy.removeFavourite : copy.addFavourite)(item.label)}</bdi></Button>
                {picker.pack.mine !== true ? null : <Button variant="quiet" disabled={busy} onClick={() => {
                  run(copy.removing, copy.removeFailed, async (signal) => {
                    if (!await mutate("remove-sticker", { itemId: item.itemId })) throw new Error("removal refused");
                    const next = await api.query(ctx, { kind: "picker", packId: picker.packId });
                    const packs = next === null ? await readPacks() : null;
                    if (cancelled(signal)) return;
                    setPreviewItem(null);
                    setPanel(next === null ? { kind: "packs", packs: packs ?? [] } : { kind: "items", picker: next });
                    setStatus(copy.removed);
                  });
                }}><bdi>{copy.removeSticker(item.label)}</bdi></Button>}
              </>}
            </li>;
          })}</ul>
        </section>
      ))}
      {previewItem === null ? null : <CachedPreview key={previewItem.item.itemId}
        {...previewItem} {...{ services, surface, api }} />}
    </>;
  };

  async function reviewLocal(file: PickedFile, packs: Packs, signal: AbortSignal) {
    if (cancelled(signal)) return;
    if (!file.name.toLowerCase().endsWith(".ompack")) { setStatus(copy.choosePackFile); return; }
    if (file.size > PACK_FILE_MAX_BYTES) { setStatus(copy.packTooLarge); return; }
    const bytes = await file.bytes();
    if (cancelled(signal)) return;
    if (bytes.length > PACK_FILE_MAX_BYTES) { setStatus(copy.packTooLarge); return; }
    const result = await api.reviewPackFile(ctx, bytes);
    if (cancelled(signal)) {
      if ("ticket" in result) void api.discardPackFile(ctx, result.ticket).catch(() => undefined);
      return;
    }
    if ("refused" in result) { setStatus(packRefusal(copy, result.refused)); return; }
    setPanel(filePanel(result, packs));
    setStatus("");
  }

  const review = surface.review;
  const starter = surface.starter;
  return (
    <div ref={root} className="om-expressive-picker">
      <p role="status">{panel === null && status === "" ? copy.loading : status}</p>
      {panel?.kind === "packs" ? <>
        <h3 data-expressive-heading tabIndex={-1}>{copy.packs}</h3>
        {makeButton}
        {gifButton}
        {starter === undefined || panel.packs.some(([, pack]) => pack.title === copy.starterTitle) ? null : <Button disabled={busy}
          variant={panel.packs.length === 0 ? "primary" : "quiet"} onClick={() => {
            run(copy.loading, copy.reviewFailed, async (signal) => {
              const bytes = await starter();
              if (cancelled(signal)) return;
              const result = await api.reviewPackFile(ctx, bytes);
              if (cancelled(signal)) return;
              if ("refused" in result) { setStatus(copy.reviewFailed); return; }
              setPanel(filePanel(result, panel.packs));
              setStatus("");
            });
          }}>{copy.addStarter}</Button>}
        {panel.packs.length === 0 ? <p>{copy.empty}</p> : <ul className="om-expressive-picker__items">{panel.packs.map(([id, pack]) => (
          <li key={id}><Button disabled={busy} onClick={() => { openPack(id); }}><bdi>{pack.title}</bdi></Button></li>
        ))}</ul>}
        {reactionTo !== undefined ? null : <PackFileChooser surface={surface} disabled={busy} onError={setStatus}
          onFile={(file) => { run(copy.loading, copy.reviewFailed, (signal) => reviewLocal(file, panel.packs, signal)); }} />}
        {review === undefined ? null : <Button disabled={busy} onClick={() => {
          run(copy.loading, copy.reviewFailed, async (signal) => {
            const result = await api.query(ctx, { kind: "preview_pack", input: review.input });
            if (cancelled(signal)) return;
            if ("refused" in result) { setStatus(copy.reviewFailed); return; }
            const current = panel.packs.find(([id]) => id === result.preview.packId)?.[1];
            setPanel({ kind: "review", preview: result.preview, updating: current !== undefined && current.releaseId !== result.preview.releaseId });
            setStatus("");
          });
        }}>{copy.review}</Button>}
      </> : null}
      {panel?.kind === "items" && conversationId !== undefined ? showItems(panel.picker) : null}
      {panel?.kind === "gifs" ? <>
        <Button variant="quiet" disabled={busy} onClick={back}>{copy.back}</Button>
        <h3 data-expressive-heading tabIndex={-1}>{copy.gifs}</h3>
        <GifPanel copy={copy} level={level} profile={ctx.profileId} source={surface.gifs} maxBytes={Math.min(gifBytes, GIF_MAX_BYTES)} disabled={busy || pending} saved={kept} onStatus={setStatus}
          onPick={(gif) => { sendGif(async (signal) => await surface.gifs?.file(ctx.profileId, gif, signal) ?? null, gifCredit(gif)); }} onKeep={keepGif}
          onSendSaved={(gif) => { sendGif(async () => await api.openSavedGif?.(ctx, gif.id) ?? null, gif.credit); }} onRemove={removeGif} />
      </> : null}
      {panel?.kind === "make" ? <>
        <Button variant="quiet" disabled={busy} onClick={back}>{copy.back}</Button>
        <h3 data-expressive-heading tabIndex={-1}>{copy.makeSticker}</h3>
        <MakeSticker surface={surface} disabled={busy} onError={setStatus} onSave={saveSticker} />
      </> : null}
      {panel?.kind === "details" || panel?.kind === "remove" ? <>
        <Button variant="quiet" disabled={busy} onClick={() => { setPanel({ kind: "items", picker: panel.picker }); setStatus(""); }}>{copy.back}</Button>
        <h3 data-expressive-heading tabIndex={-1}><bdi>{panel.kind === "remove" ? copy.removeQuestion(panel.picker.pack.title) : panel.picker.pack.title}</bdi></h3>
        {panel.kind === "details" ? <>
          <Provenance signedBy={panel.picker.pack.signedBy} copy={copy} />
          <p>{copy.itemCount(panel.picker.pack.itemCount)}</p>
          <p>{copy.perDevice}</p>
          <Button variant="quiet" onClick={() => { setPanel({ kind: "remove", picker: panel.picker }); }}>{copy.remove(panel.picker.pack.title)}</Button>
        </> : <>
          <p>{panel.picker.pack.mine === true ? copy.removeMineEffect : copy.removeEffect}</p>
          <Button variant="danger" disabled={busy} onClick={() => {
            run(copy.removing, copy.removeFailed, async (signal) => {
              if (!await mutate("remove-expressive-pack", { packId: panel.picker.packId })) throw new Error("removal refused");
              if (cancelled(signal)) return;
              // The mutation has committed even if refreshing the list fails.
              setPanel(null);
              setStatus(copy.removed);
              const packs = await readPacks().catch(() => null);
              if (cancelled(signal)) return;
              if (packs !== null) setPanel({ kind: "packs", packs });
              else setStatus(`${copy.removed} ${copy.loadFailed}`);
            });
          }}><bdi>{copy.remove(panel.picker.pack.title)}</bdi></Button>
        </>}
      </> : null}
      {panel?.kind === "review" ? <>
        {localPack === undefined && conversationId !== undefined ? <Button variant="quiet" disabled={busy} onClick={back}>{copy.back}</Button> : null}
        <PackReview preview={panel.preview} copy={copy} sender={panel.file?.sender} />
        <Button disabled={busy} variant="primary" onClick={() => {
          run(copy.installing, copy.installFailed, async (signal) => {
            if (panel.file !== undefined) {
              const resolved = services.registry.resolve({ actionId: "install-expressive-pack", ctx, origin: "direct", params: {
                ticket: panel.file.ticket, releaseId: panel.preview.releaseId, controlDigest: panel.preview.controlDigest,
              } });
              if (resolved.status !== "expressive") throw new Error("install refused");
              const result = await api.do(ctx, resolved.intent);
              if ("refused" in result) {
                if (!cancelled(signal)) {
                  setPanel(null);
                  setStatus(packRefusal(copy, result.refused, true));
                }
                return;
              }
            } else if (review === undefined || !await mutate("install-expressive-pack", {
              input: review.input, releaseId: panel.preview.releaseId, controlDigest: panel.preview.controlDigest, cached: review.cached ?? [],
            })) throw new Error("install refused");
            if (cancelled(signal)) return;
            setPanel(null);
            setStatus(copy.installed);
            const packs = await readPacks().catch(() => null);
            if (cancelled(signal)) return;
            if (packs !== null && conversationId !== undefined) setPanel({ kind: "packs", packs });
            else if (packs === null) setStatus(`${copy.installed} ${copy.loadFailed}`);
          });
        }}><bdi>{(panel.updating ? copy.update : copy.install)(panel.preview.title)}</bdi></Button>
      </> : null}
      {panel === null && status !== "" && status !== copy.installed && !busy ? <Button onClick={() => {
        if (receivedPack === undefined && localPack === undefined) back();
        else { setStatus(""); setReviewAttempt((n) => n + 1); }
      }}>{copy.retry}</Button> : null}
    </div>
  );
}

function packRefusal(copy: ExpressiveCopy, reason: string, saving = false): string {
  switch (reason) {
    case "pack_needs_earlier_version": return copy.packNeedsEarlier;
    case "size_limit": return copy.packTooLarge;
    case "confirmation_required": return copy.packChanged;
    default: return saving ? copy.installFailed : copy.reviewFailed;
  }
}

function filePanel(
  review: Extract<ExpressivePackFileReview, { ticket: number }>, packs: Packs, sender?: string,
): Extract<Panel, { kind: "review" }> {
  const { preview, ticket } = review;
  const current = packs.find(([id]) => id === preview.packId)?.[1];
  return { kind: "review", preview, updating: current !== undefined && current.releaseId !== preview.releaseId,
    file: { ticket, ...(sender === undefined ? {} : { sender }) } };
}

function CachedPreview({ services, surface, api, selection, item }: {
  readonly services: ConversationServices; readonly surface: ExpressiveSurface;
  readonly api: ExpressiveApi; readonly selection: ExpressivePackItem; readonly item: PickerItem;
}) {
  const { ctx } = services;
  const { copy, readCached, decoder } = surface;
  const [result, setResult] = useState<DecodedExpressive | null | undefined>(undefined);
  useEffect(() => {
    const job = new AbortController();
    let accepted: DecodedExpressive | null = null;
    setResult(undefined);
    void (async () => {
      const bytes = await readCached?.(ctx, item.ciphertextDigest ?? item.blobId);
      if (cancelled(job.signal)) return;
      accepted = bytes == null || decoder === undefined ? null
        : await api.decodeCached(ctx, selection, bytes, decoder, { reducedMotion: true });
      if (!cancelled(job.signal)) setResult(accepted);
      else if (accepted?.state === "decoded") accepted.playback?.close();
    })().catch(() => { if (!cancelled(job.signal)) setResult(null); });
    return () => { job.abort(); if (accepted?.state === "decoded") accepted.playback?.close(); };
  }, [api, ctx, decoder, readCached, selection, item]);
  if (result?.state === "decoded") return <span className="om-expressive-asset" data-size="message">
    <Canvas decoded={result} manual controls={false} copy={copy} onFailure={() => { setResult(null); }} />
  </span>;
  return <p role="status">{result === undefined ? copy.loading : copy.unavailable} <bdi>{item.altText}</bdi></p>;
}

/** The sticker itself on its button. The button keeps the accessible name. */
function Thumbnail({ services, surface, api, selection, item, inTurn }: {
  readonly services: ConversationServices; readonly surface: ExpressiveSurface;
  readonly api: ExpressiveApi; readonly selection: ExpressivePackItem; readonly item: PickerItem;
  readonly inTurn: <T>(work: () => Promise<T>) => Promise<T>;
}) {
  const { ctx } = services;
  const { copy, readCached, decoder } = surface;
  const [result, setResult] = useState<DecodedExpressive | null>(null);
  const digest = item.ciphertextDigest ?? item.blobId;
  const { packId, releaseId, itemId } = selection;
  useEffect(() => {
    const job = new AbortController();
    void inTurn(async () => {
      if (cancelled(job.signal) || decoder === undefined) return;
      const bytes = await readCached?.(ctx, digest);
      if (bytes == null || cancelled(job.signal)) return;
      const decoded = await api.decodeCached(ctx, { packId, releaseId, itemId }, bytes, decoder, { reducedMotion: true });
      if (decoded?.state !== "decoded") return;
      // A thumbnail is the first frame only.
      const { playback, ...still } = decoded;
      playback?.close();
      if (!cancelled(job.signal)) setResult(still);
    }).catch(() => undefined);
    return () => { job.abort(); };
    // `inTurn` is a new function on every render and only orders the work.
  }, [api, ctx, decoder, readCached, digest, packId, releaseId, itemId]);
  return result?.state === "decoded"
    ? <span className="om-expressive-asset" aria-hidden="true"><Canvas decoded={result} manual controls={false} copy={copy} onFailure={() => { setResult(null); }} /></span>
    : <bdi>{item.label}</bdi>;
}
