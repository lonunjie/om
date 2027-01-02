import { Fragment, useEffect, useRef, useState } from "react";
import { focusLost } from "../shell/primitives/focus";
import type { ReactNode } from "react";
import { PACK_FILE_MEDIA_TYPE } from "@om/platform-api";
import type { AttachmentRefusal, AttachmentView, ConversationId, ConversationTimelineItem, LinkPreviewView, LocationCardView, MessageId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { ContactCard } from "./ContactCard";
import type { AttachmentCopy, ContactCardCopy } from "./copy";
import { resolveIntent, type ConversationServices } from "./services";
import { LiveLocationCard } from "./LiveLocation";
import { OpenInMaps } from "./OpenInMaps";
import { ViewOnceMessage } from "./ViewOnce";
import "./conversations.css";

/** Core keeps this much of a file's name and cuts the end off a longer one. */
const MAX_NAME_BYTES = 255;

/** The name a sender chose is untrusted display text: keep it to one line segment, never a path. */
export const safeFileName = (name: string | undefined, fallback: string): string => {
  const base = Array.from((name ?? "").split(/[\\/]/).pop() ?? "").filter((c) => c.charCodeAt(0) > 0x1f && c.charCodeAt(0) !== 0x7f).join("").trim();
  if (base === "" || base === "." || base === "..") return fallback;
  const chars = Array.from(base);
  const width = (c: string): number => new TextEncoder().encode(c).length;
  const whole = chars.reduce((n, c) => n + width(c), 0);
  if (chars.length <= 120 && whole <= MAX_NAME_BYTES) return base;
  // A long name is cut in the middle: without its ending ("….pdf") the file would not open where it is saved.
  const ending = /\.[A-Za-z0-9]{1,10}$/.exec(base)?.[0] ?? "";
  const stem = chars.slice(0, chars.length - ending.length);
  let out = "";
  let room = MAX_NAME_BYTES - ending.length;
  for (const c of stem.slice(0, 120 - ending.length)) {
    room -= width(c);
    if (room < 0) break;
    out += c;
  }
  return out + ending;
};

/** Mirrors `SaveFileOutcome` of @om/web-platform, which this package does not depend on. */
type SaveFileOutcome = "saved" | "cancelled" | "failed";
type Saver = (file: { readonly name: string; readonly bytes: Uint8Array | readonly Uint8Array[] }) => Promise<SaveFileOutcome>;
let saver: Saver | undefined;
/** A host with its own file saver (ADR-0364) registers it once; browsers never do. */
export function setFileSaver(next: Saver | undefined): void { saver = next; }

/** A file held in pieces (ADR-0422): bytes where the host saver takes them, else Blobs, which the browser may keep on disk. */
type FileParts = readonly (Uint8Array | Blob)[];
const holdPart = (bytes: Uint8Array): Uint8Array | Blob => (saver === undefined ? new Blob([bytes as Uint8Array<ArrayBuffer>]) : bytes);

/** Hands decrypted bytes to the host's file saver, or to the browser as a download. The file is never rendered or run inside OM.
 * A file in pieces is handed over as it is, never joined into one copy. */
export function saveBytes(bytes: Uint8Array | FileParts, name: string): boolean | Promise<SaveFileOutcome> {
  if (saver !== undefined) return saver({ name, bytes: bytes as Uint8Array | readonly Uint8Array[] });
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return false;
  const url = URL.createObjectURL(new Blob((bytes instanceof Uint8Array ? [bytes] : bytes) as BlobPart[], { type: "application/octet-stream" }) /* opaque on purpose: nothing a sender names can make the browser open it as a page */);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => { URL.revokeObjectURL(url); }, 30_000);
  return true;
}

/** What to say for the host saver's answer. A cancel says nothing. */
export const savedWords = (out: SaveFileOutcome, copy: Pick<AttachmentCopy, "saved" | "notSaved">): string => (out === "saved" ? copy.saved : out === "failed" ? copy.notSaved : "");

/** Raster types the browser only paints. Never SVG: it is a document that can carry script and remote references. */
const PHOTO_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);
export const isPhoto = (mediaType: string): boolean => PHOTO_TYPES.has(mediaType);
const GIF = "image/gif";

type Fetch = { readonly status: "idle" | "busy" | "done" } | { readonly status: "failed"; readonly refusal: AttachmentRefusal };

/** The states of a direct offer, what most needs saying first; "they have it" holds only when no piece is in another. */
const DIRECT_ORDER: readonly AttachmentView["state"][] = ["not_offered", "not_confirmed", "transferring", "waiting_for_recipient", "peer_says_received", "delivered_locally"];
/** While these hold, a file sent straight in pieces still needs both apps open (ADR-0465). */
const STILL_GOING: ReadonlySet<AttachmentView["state"]> = new Set(["transferring", "waiting_for_recipient", "peer_says_received", "remote_direct"]);

/** The pieces of one large file shown as that file: the whole size, still on its way while any piece is. */
const asOneFile = (parts: readonly AttachmentView[], size: number): AttachmentView => {
  const first = parts[0] as AttachmentView;
  // Sent straight to them, each piece arrives by itself: the file is only as far along as its least advanced piece.
  const behind = DIRECT_ORDER.find((s) => parts.some((p) => p.state === s));
  const state = behind ?? parts.find((p) => p.state !== first.state && (p.state === "uploading" || first.state === "stored_for_later"))?.state ?? first.state;
  return { ...first, size, state };
};

/** Fetching tells the sender's delivery service when and from where you looked, so it only happens when the person asks, or
 * has turned on showing photos without a tap (ADR-0473).
 * A file sent in pieces (ADR-0422) is `count` attachments from `index`, fetched in order; `parts` is then the whole file. */
function useOpen(services: ConversationServices, messageId: MessageId, index: number, count = 1) {
  const [state, setState] = useState<Fetch>({ status: "idle" });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const api = services.client.attachments;
  const run = async () => {
    if (api === undefined || state.status === "busy") return null;
    setState({ status: "busy" });
    try {
      let r = await api.open(services.ctx, messageId, index);
      const parts: (Uint8Array | Blob)[] = [];
      for (let at = 1; r.ok && alive.current && at < count; at += 1) {
        parts.push(holdPart(r.bytes));
        r = await api.open(services.ctx, messageId, index + at);
      }
      if (!alive.current) return null;
      if (!r.ok) { setState({ status: "failed", refusal: r.refusal }); return null; }
      setState({ status: "done" });
      return { ...r, parts: parts.length === 0 ? undefined : [...parts, holdPart(r.bytes)] };
    } catch {
      if (alive.current) setState({ status: "failed", refusal: { error: "unavailable" } });
      return null;
    }
  };
  return { state, run, alive, available: api !== undefined };
}

function storedText(a: AttachmentView, copy: AttachmentCopy, channel: boolean): string | null {
  const d = copy.direct;
  switch (a.state) {
    case "uploading": return copy.uploading;
    case "stored_for_later": return a.storedUntil === undefined ? null : copy.keptUntil(copy.formatDay(a.storedUntil));
    // With no way to send straight to them on this device, "waiting" would promise something that cannot happen.
    case "waiting_for_recipient": return channel ? d.waiting : d.waitingNoWay;
    case "transferring": return d.sending;
    case "peer_says_received": return d.peerSaysReceived;
    case "delivered_locally": return d.delivered;
    case "not_confirmed": return d.notConfirmed;
    case "not_offered": return d.notOffered;
    case "remote_direct": return channel ? d.availableWhileOnline : d.cannotGet;
    case "remote": return null;
  }
}

/** Takes a direct offer back (the file is no longer served; the message stays). Always offered while the file is still ours to take back. */
function useWithdraw(services: ConversationServices, messageId: MessageId): { readonly busy: boolean; readonly run: () => void } {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = (): void => {
    if (busy) return;
    const r = resolveIntent(services, "withdraw-direct-offer", { messageId });
    if (r.status !== "intent") return;
    setBusy(true);
    void services.client.dispatch(r.intent).catch(() => undefined).finally(() => { if (alive.current) setBusy(false); });
  };
  return { busy, run };
}

function FileChip({ services, messageId, a, copy, onView, recordedName, count = 1 }: { /** Attachments that make up this file (ADR-0422). */ readonly count?: number; /** The name for a recording, which travels without one. */ readonly recordedName?: string; readonly services: ConversationServices; readonly messageId: MessageId; readonly a: AttachmentView; readonly copy: AttachmentCopy; readonly onView?: (() => void) | undefined }) {
  const { state, run, available, alive } = useOpen(services, messageId, a.index, count);
  const name = safeFileName(a.filename ?? recordedName, copy.file);
  const stored = storedText(a, copy, services.directChannel === true);
  const status = stored !== null && count > 1 && services.directChannel === true && STILL_GOING.has(a.state) ? `${stored} · ${copy.direct.keepOpen}` : stored;
  const withdraw = useWithdraw(services, messageId);
  const [saved, setSaved] = useState<SaveFileOutcome | "choosing" | "started" | null>(null);
  const download = async () => {
    setSaved(null);
    const r = await run();
    if (!r?.ok) return;
    const out = saveBytes(r.parts ?? r.bytes, safeFileName(r.filename ?? a.filename ?? recordedName, copy.file));
    if (typeof out === "boolean") { setSaved(out ? "started" : "failed"); return; }
    setSaved("choosing");
    setSaved(await out);
  };
  // A GIF moves in the chat itself, and only after a press: nothing is fetched or set moving on its own (ADR-0399).
  const gif = a.mediaType === GIF && a.state === "remote" && available && count === 1;
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => () => { if (playing !== null) URL.revokeObjectURL(playing); }, [playing]);
  // A photo is a picture in the chat, not a file row. It is still fetched only on a press, which tells the sender's delivery service.
  const [picture, setPicture] = useState<string | null>(null);
  useEffect(() => () => { if (picture !== null) URL.revokeObjectURL(picture); }, [picture]);
  const tile = isPhoto(a.mediaType) && a.mediaType !== GIF && a.state === "remote" && available && onView !== undefined && count === 1;
  // A photo that comes onto the screen is shown from this device's kept copy, which fetches nothing. With the setting on,
  // one not kept yet is fetched then, and not before: a long chat does not fetch what nobody scrolled to (ADR-0473).
  const box = useRef<HTMLDivElement>(null);
  const due = useRef(() => {});
  due.current = () => {
    const api = services.client.attachments;
    if (api === undefined || picture !== null) return;
    void api.open(services.ctx, messageId, a.index, { keptOnly: true }).then((kept) => {
      if (!alive.current) return;
      if (kept.ok && typeof URL.createObjectURL === "function") setPicture(URL.createObjectURL(new Blob([kept.bytes as Uint8Array<ArrayBuffer>], { type: a.mediaType })));
      else if (!kept.ok && services.autoShowPhotos === true) void see();
    }).catch(() => undefined);
  };
  useEffect(() => {
    const el = box.current;
    if (!tile || el === null) return;
    if (typeof IntersectionObserver !== "function") { due.current(); return; }
    const watch = new IntersectionObserver((seen) => {
      if (!seen.some((entry) => entry.isIntersecting)) return;
      watch.disconnect();
      due.current();
    });
    watch.observe(el);
    return () => { watch.disconnect(); };
  }, [tile, services.autoShowPhotos, messageId, a.index]);
  const see = async () => {
    const r = await run();
    if (r?.ok && typeof URL.createObjectURL === "function") setPicture(URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: a.mediaType })));
    else if (r?.ok) onView?.();
  };
  const play = async () => {
    setSaved(null);
    const r = await run();
    if (r?.ok && typeof URL.createObjectURL === "function") setPlaying(URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: GIF })));
  };
  // A file offered straight from their device is fetched over the direct channel, where this device has one (ADR-0194).
  const fetchable = available && (a.state === "remote" || (a.state === "remote_direct" && services.directChannel === true));
  const done = saved === null || saved === "choosing" ? "" : saved === "started" ? copy.downloaded : savedWords(saved, copy);
  if (tile) {
    return (
      <div className="om-photo" data-state={a.state} ref={box}>
        <button type="button" className="om-photo__tile" aria-label={copy.photo.view(name)} aria-haspopup={picture === null ? undefined : "dialog"} disabled={state.status === "busy"} onClick={() => { if (picture === null) void see(); else onView(); }}>
          {picture === null ? <>
            <Icon name="eye" size={28} />
            <span>{copy.photo.tile} · {copy.size(a.size)}</span>
            <span className="om-photo__tap">{state.status === "busy" ? copy.downloading : copy.photo.tap}</span>
          </> : <img className="om-photo__img" src={picture} alt={name} />}
        </button>
        <Button variant="quiet" className="om-file__action" aria-label={copy.download(name)} disabled={state.status === "busy"} onClick={() => { void download(); }}>
          <Icon name="download" size={18} /> {copy.download("").trim()}
        </Button>
        <span className="om-file__note" role="status">{state.status === "done" ? done : state.status === "failed" ? copy.refusal(state.refusal) : ""}</span>
      </div>
    );
  }
  return (
    <div className="om-file" data-state={a.state}>
      <span className="om-file__icon" aria-hidden="true"><Icon name="file" /></span>
      <span className="om-file__meta">
        <bdi className="om-file__name">{name}</bdi>
        <span className="om-file__detail">{copy.size(a.size)}{status === null ? "" : ` · ${status}`}</span>
      </span>
      {gif ? (
        <Button variant="quiet" className="om-file__action" aria-label={playing === null ? copy.gif.playName(name) : copy.gif.stopName(name)} disabled={state.status === "busy"} onClick={() => { if (playing === null) void play(); else setPlaying(null); }}>
          <Icon name={playing === null ? "play" : "close"} size={16} /> {playing === null ? copy.gif.play : copy.gif.stop}
        </Button>
      ) : null}
      {a.state === "remote" && available && onView !== undefined && !gif ? (
        <Button variant="quiet" className="om-file__action" aria-haspopup="dialog" aria-label={copy.photo.view(name)} onClick={onView}>{copy.photo.open}</Button>
      ) : null}
      {fetchable ? (
        <Button variant="quiet" className="om-file__action" aria-label={copy.download(name)} disabled={state.status === "busy"} onClick={() => { void download(); }}>
          <Icon name="download" size={18} /> {state.status === "busy" ? copy.downloading : copy.download("").trim()}
        </Button>
      ) : null}
      {a.state === "not_confirmed" && count === 1 && services.sendAgain !== undefined ? (
        <Button variant="quiet" className="om-file__action" onClick={() => { services.sendAgain?.(messageId, a.index); }}>{copy.direct.sendAgain}</Button>
      ) : null}
      {a.state === "waiting_for_recipient" || a.state === "transferring" || a.state === "peer_says_received" ? (
        <Button variant="quiet" className="om-file__action" disabled={withdraw.busy} onClick={withdraw.run}>{withdraw.busy ? copy.direct.withdrawing : copy.direct.withdraw}</Button>
      ) : null}
      {playing === null ? null : <img className="om-file__gif" src={playing} alt={name} />}
      <span className="om-file__note" role="status">
        {state.status === "done" ? done : state.status === "failed" ? copy.refusal(state.refusal) : ""}
      </span>
    </div>
  );
}

/** "Voice note.webm": a recording has no name of its own, and one without an ending would not open where it is saved. */
const recordedAs = (label: string, mediaType: string): string => {
  const kind = /^(?:audio|video)\/(webm|ogg|mp4)/.exec(mediaType)?.[1];
  return kind === undefined ? label : `${label}.${kind === "mp4" && mediaType.startsWith("audio/") ? "m4a" : kind}`;
};

/** The recorded sound opens only when the person plays it; the browser's own audio controls give play, pause, time and seeking. */
function VoiceNote({ services, messageId, a, waveform, copy }: { readonly services: ConversationServices; readonly messageId: MessageId; readonly a: AttachmentView; readonly waveform: readonly number[] | undefined; readonly copy: AttachmentCopy }) {
  const { state, run, available } = useOpen(services, messageId, a.index);
  const [url, setUrl] = useState<string | null>(null);
  const [unplayable, setUnplayable] = useState(false);
  useEffect(() => () => { if (url !== null) URL.revokeObjectURL(url); }, [url]);
  const status = storedText(a, copy, services.directChannel === true);
  // Play is replaced by the browser's player: focus follows, so it can be paused without hunting.
  const player = useRef<HTMLAudioElement>(null);
  useEffect(() => { if (url !== null && focusLost()) player.current?.focus({ preventScroll: true }); }, [url]);
  const play = async () => {
    const r = await run();
    if (r?.ok && typeof URL.createObjectURL === "function") setUrl(URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: r.mediaType.startsWith("audio/") ? r.mediaType : "audio/webm" })));
  };
  // One browser's recording may not play in another: then it is a file to save (ADR-0402).
  if (unplayable) return <FileChip services={services} messageId={messageId} a={a} copy={copy} recordedName={recordedAs(copy.voice.note, a.mediaType)} />;
  return (
    <div className="om-voice" data-state={a.state}>
      <span className="om-voice__head">
        <Icon name="mic" size={18} />
        <span className="om-voice__label">{copy.voice.note}</span>
        {a.durationMs === undefined ? null : <span className="om-voice__time">{copy.voice.duration(a.durationMs)}</span>}
        {status === null ? null : <span className="om-voice__detail">{status}</span>}
      </span>
      {waveform === undefined ? null : (
        <span className="om-voice__wave" aria-hidden="true">{waveform.slice(0, 64).map((v, i) => <span key={i} style={{ blockSize: `${String(Math.max(8, Math.round((v / 255) * 100)))}%` }} />)}</span>
      )}
      {url !== null ? <audio ref={player} className="om-voice__audio" controls autoPlay src={url} aria-label={copy.voice.note} onError={() => { setUnplayable(true); }} /> : a.state === "remote" && available ? (
        <Button variant="secondary" disabled={state.status === "busy"} onClick={() => { void play(); }}>
          <Icon name="play" size={16} /> {state.status === "busy" ? copy.voice.loading : copy.voice.play}
        </Button>
      ) : null}
      <span className="om-file__note" role="status">{state.status === "failed" ? copy.refusal(state.refusal) : ""}</span>
    </div>
  );
}

/** A video message (ADR-0402): nothing is fetched or set moving until the person presses Play; then the browser's own controls. */
function VideoNote({ services, messageId, a, copy }: { readonly services: ConversationServices; readonly messageId: MessageId; readonly a: AttachmentView; readonly copy: AttachmentCopy }) {
  const { state, run, available } = useOpen(services, messageId, a.index);
  const [url, setUrl] = useState<string | null>(null);
  const [unplayable, setUnplayable] = useState(false);
  useEffect(() => () => { if (url !== null) URL.revokeObjectURL(url); }, [url]);
  const status = storedText(a, copy, services.directChannel === true);
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (url !== null && focusLost()) player.current?.focus({ preventScroll: true }); }, [url]);
  const play = async () => {
    const r = await run();
    if (r?.ok && typeof URL.createObjectURL === "function") setUrl(URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: r.mediaType.startsWith("video/") ? r.mediaType : "video/webm" })));
  };
  if (unplayable) return <FileChip services={services} messageId={messageId} a={a} copy={copy} recordedName={recordedAs(copy.videoNote.note, a.mediaType)} />;
  return (
    <div className="om-voice om-video-note" data-state={a.state}>
      <span className="om-voice__head">
        <Icon name="video" size={18} />
        <span className="om-voice__label">{copy.videoNote.note}</span>
        {a.durationMs === undefined ? null : <span className="om-voice__time">{copy.voice.duration(a.durationMs)}</span>}
        {status === null ? null : <span className="om-voice__detail">{status}</span>}
      </span>
      {url !== null ? <video ref={player} className="om-video-note__player" controls autoPlay playsInline src={url} aria-label={copy.videoNote.note} onError={() => { setUnplayable(true); }} /> : a.state === "remote" && available ? (
        <Button variant="secondary" disabled={state.status === "busy"} onClick={() => { void play(); }}>
          <Icon name="play" size={16} /> {state.status === "busy" ? copy.videoNote.loading : copy.videoNote.play}
        </Button>
      ) : null}
      <span className="om-file__note" role="status">{state.status === "failed" ? copy.refusal(state.refusal) : ""}</span>
    </div>
  );
}

const degrees = (e7: number): string => (e7 / 10_000_000).toFixed(4);

/** A one-shot point: the numbers, a label and how sure the phone was. No map is fetched, so opening a chat tells nobody where you looked. */
export function LocationCard({ card, copy, services }: { readonly card: LocationCardView; readonly copy: AttachmentCopy; readonly services: Pick<ConversationServices, "mapHref"> }) {
  return (
    <div className="om-loc" role="group" aria-label={copy.location.card}>
      <span className="om-loc__icon" aria-hidden="true"><Icon name="pin" /></span>
      <span className="om-loc__meta">
        <bdi className="om-loc__label">{card.label ?? copy.location.card}</bdi>
        <span className="om-loc__point">{copy.location.point(degrees(card.latE7), degrees(card.lonE7))}</span>
        {card.accuracyM === undefined ? null : <span className="om-loc__accuracy">{copy.location.accuracy(card.accuracyM)}</span>}
        <OpenInMaps services={services} latE7={card.latE7} lonE7={card.lonE7} label={copy.location.openInMaps} />
      </span>
    </div>
  );
}

/**
 * A sender-built link card (ADR-0320): inert text only, nothing is fetched to draw it. The real destination is the host read from the URL, shown
 * apart from the sender's title so a misleading title cannot pass for the site. The message text keeps the link itself.
 */
export function LinkPreviewCard({ card, copy }: { readonly card: LinkPreviewView; readonly copy: AttachmentCopy }) {
  return (
    <div className="om-link" role="group" aria-label={copy.linkPreview.card(card.host)}>
      <span className="om-link__host"><bdi>{card.host}</bdi></span>
      <bdi className="om-link__title">{card.title}</bdi>
      {card.description === undefined ? null : <bdi className="om-link__description">{card.description}</bdi>}
    </div>
  );
}

/** Everything a message carries besides its text. The text is always shown too (a card never replaces it). */
export function MessageAttachments({ services, item, copy, renderWebp, reviewPack, onViewPhoto, conversationId, cardCopy, outgoing }: {
  /** Whether the message is ours, so a live location offers Stop (ADR-0405). */
  readonly outgoing?: boolean | undefined;
  /** The words of a shared contact card, which only a 1:1 chat shows (ADR-0401). */
  readonly cardCopy?: ContactCardCopy | undefined;
  /** The 1:1 chat, which a view-once message needs to be opened. */
  readonly conversationId?: ConversationId | undefined;
  readonly services: ConversationServices; readonly item: Pick<ConversationTimelineItem, "attachments" | "messageId" | "presentation" | "viewOnce">; readonly copy: AttachmentCopy;
  readonly reviewPack?: { readonly label: string; readonly open: (index: number) => void } | undefined;
  readonly renderWebp?: ((index: number, fallback: ReactNode) => ReactNode) | undefined;
  /** Opens the photo viewer on one of this message's pictures. */
  readonly onViewPhoto?: ((messageId: MessageId, index: number) => void) | undefined;
}) {
  const files = item.attachments ?? [];
  const voice = item.presentation?.voiceNote;
  const card = item.presentation?.locationCard;
  const video = item.presentation?.videoNote;
  const link = item.presentation?.linkPreview;
  const contact = item.presentation?.contactCard;
  const live = item.presentation?.liveLocation;
  const pieced = item.presentation?.filePieces;
  // A view-once message shows its own row and nothing that would fetch, save or preview the file (ADR-0400).
  if (item.viewOnce !== undefined && conversationId !== undefined) {
    return <div className="om-attachments"><ViewOnceMessage services={services} conversationId={conversationId} item={item} once={item.viewOnce} copy={copy} /></div>;
  }
  if (files.length === 0 && card === undefined && link === undefined && contact === undefined && live === undefined) return null;
  return (
    <div className="om-attachments">
      {pieced !== undefined && files.length > 1 && files[0] !== undefined ? <FileChip services={services} messageId={item.messageId} a={asOneFile(files, pieced.size)} count={files.length} copy={copy} /> : files.map((a) => {
        if (video?.attachmentIndex === a.index) return <VideoNote key={a.index} services={services} messageId={item.messageId} a={a} copy={copy} />;
        if (voice?.attachmentIndex === a.index) return <VoiceNote key={a.index} services={services} messageId={item.messageId} a={a} waveform={voice.waveform} copy={copy} />;
        const file = <FileChip key={a.index} services={services} messageId={item.messageId} a={a} copy={copy} onView={onViewPhoto === undefined || !isPhoto(a.mediaType) ? undefined : () => { onViewPhoto(item.messageId, a.index); }} />;
        if (a.mediaType === "image/webp" && renderWebp !== undefined) {
          return <Fragment key={a.blobId}>{renderWebp(a.index, file)}</Fragment>;
        }
        if (a.mediaType === PACK_FILE_MEDIA_TYPE && a.state === "remote" && reviewPack !== undefined) {
          return <Fragment key={a.index}>{file}
            <Button variant="quiet" aria-haspopup="dialog" onClick={() => { reviewPack.open(a.index); }}>{reviewPack.label}</Button>
          </Fragment>;
        }
        return file;
      })}
      {card === undefined ? null : <LocationCard card={card} copy={copy} services={services} />}
      {live === undefined || conversationId === undefined ? null : <LiveLocationCard services={services} conversationId={conversationId} messageId={item.messageId} live={live} outgoing={outgoing === true} copy={copy} />}
      {link === undefined ? null : <LinkPreviewCard card={link} copy={copy} />}
      {contact === undefined || conversationId === undefined || cardCopy === undefined ? null : <ContactCard services={services} conversationId={conversationId} messageId={item.messageId} card={contact} copy={cardCopy} />}
    </div>
  );
}
