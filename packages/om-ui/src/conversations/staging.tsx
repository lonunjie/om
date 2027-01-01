import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import { focusLost } from "../shell/primitives/focus";
import { PACK_FILE_MEDIA_TYPE } from "@om/platform-api";
import type { AttachmentPlanView, AudioRecording, CameraApi, FilesApi, LocationApi, MicrophoneApi, PickedFile } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import { isPhoto, safeFileName } from "./Attachments";
import { photoForSending } from "../media/sendPhoto";
import type { AttachmentCopy } from "./copy";
import type { ConversationServices } from "./services";
import "./conversations.css";

// What a composer holds before Send: picked files and a recorded voice note. Chats and groups use this one.

/** What this device can capture. A control appears only for a family that is present; files and voice also need Core's file path. */
export interface ComposerCapture {
  readonly files?: FilesApi;
  readonly microphone?: MicrophoneApi;
  readonly camera?: CameraApi;
  readonly location?: LocationApi;
}

/** Something chosen or recorded and waiting for Send. Held in memory only; Core seals it when the message is sent. */
export interface StagedItem {
  readonly id: string;
  readonly kind: "file" | "voice" | "video_note";
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly durationMs?: number;
  readonly bytes: Uint8Array;
  /** Set once Core has sealed it, so a retry of the same Send does not seal it again. */
  readonly blobId?: string;
  /** A file too big for one piece (ADR-0422): read a piece at a time, never whole; `bytes` is then empty. */
  readonly pieces?: { readonly count: number; readonly read: (index: number) => Promise<Uint8Array> };
  /** The sealed pieces, in order; `blobId` is the first. */
  readonly pieceIds?: readonly string[];
  /** Too big for the delivery service: it goes straight to the other person while they are online, in a message of its own. */
  readonly direct?: boolean;
  /** A photo has two forms, the smaller one and the file as picked (ADR-0406): the one not chosen waits here. */
  readonly other?: { readonly name: string; readonly mediaType: string; readonly bytes: Uint8Array };
  /** The person chose the file as picked. */
  readonly full?: boolean;
}

/** Swaps every photo in the tray to the chosen form. A form that was already sealed is sealed again. */
export function withQuality(items: readonly StagedItem[], full: boolean): readonly StagedItem[] {
  return items.map((i) => {
    if (i.other === undefined || (i.full ?? false) === full) return i;
    const { other } = i;
    const rest = Object.fromEntries(Object.entries(i).filter(([k]) => k !== "blobId" && k !== "other")) as Omit<StagedItem, "blobId" | "other">;
    return { ...rest, name: other.name, mediaType: other.mediaType, bytes: other.bytes, size: other.bytes.length, full, other: { name: i.name, mediaType: i.mediaType, bytes: i.bytes } };
  });
}

/** Forgets what Core sealed for these: once a send was refused Core may no longer hold it, so the next Send seals them again. */
export const unsealed = (items: readonly StagedItem[], ids: readonly string[]): readonly StagedItem[] =>
  items.map((i) => (i.blobId === undefined || !ids.includes(i.id) ? i : Object.fromEntries(Object.entries(i).filter(([k]) => k !== "blobId" && k !== "pieceIds")) as unknown as StagedItem));

/** What Core is asked to send: each sealed file, and each piece of a large one in its order. */
export const attachmentInputs = (items: readonly StagedItem[]): readonly { readonly blobId: string; readonly voiceNote?: Record<string, never>; readonly videoNote?: boolean; readonly piece?: boolean }[] =>
  items.flatMap((i) => (i.pieceIds !== undefined
    ? i.pieceIds.map((blobId) => ({ blobId, piece: true }))
    : [{ blobId: i.blobId ?? "", ...(i.kind === "voice" ? { voiceNote: {} } : i.kind === "video_note" ? { videoNote: true } : {}) }]));

/** A file worth looking at as a photo; what it really is gets decided from its bytes. */
const mayBePhoto = (f: PickedFile): boolean => f.mimeType.startsWith("image/") || /\.(heic|heif)$/i.test(f.name);

/** The fixed overhead Core adds to every sealed file; a file this close to the limit is refused before anything is read. */
const SEAL_OVERHEAD = 16;
export const MAX_STAGED = 8;
/** One piece of a large file (ADR-0422): the largest object Core seals, less the seal. */
export const PIECE_BYTES = 16 * 1024 * 1024 - SEAL_OVERHEAD;
/** A message holds this many attachments, so a file is at most this many pieces. */
export const MAX_PIECES = 32;
/** Sent straight to them, each piece is one of Core's 16 live offers and stays sealed in memory until it arrives (ADR-0465). */
export const MAX_DIRECT_PIECES = 16;
/** Offers that still hold a place among those 16. */
const LIVE_OFFER: ReadonlySet<string> = new Set(["waiting_for_recipient", "transferring", "peer_says_received"]);
/** A video message stops by itself after this long (ADR-0402). */
export const MAX_VIDEO_MS = 60_000;

/** What a host's recording may also tell: `ended` settles when capture is over, also when it ended by itself. `stop` still answers what was recorded. */
interface SelfEnding { readonly ended?: Promise<void> }

type Recording = { readonly video?: boolean } & ({ readonly status: "starting" } | { readonly status: "on"; readonly rec: AudioRecording; readonly startedAt: number; readonly preview?: unknown });

let stagedSeq = 0;

export interface StagingOptions {
  readonly services: ConversationServices;
  readonly att: AttachmentCopy;
  /** Ends a recording when the chat changes. */
  readonly conversationId: string;
  readonly capture?: ComposerCapture | undefined;
  /** Controlled tray (the parent keeps it across remounts); without it the hook keeps its own. */
  readonly staged?: readonly StagedItem[] | undefined;
  readonly onStagedChange?: ((next: readonly StagedItem[]) => void) | undefined;
  readonly incoming?: readonly PickedFile[] | undefined;
  readonly onIncomingTaken?: (() => void) | undefined;
  /** A file too big for the delivery service may be offered straight to the other person (one-to-one chats only). */
  readonly allowDirect: boolean;
  readonly setNotice: (notice: string | null) => void;
}

export function useStaging({ services, att, conversationId, capture, staged, onStagedChange, incoming, onIncomingTaken, allowDirect, setNotice }: StagingOptions) {
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  /** A function, so a check after an await is not narrowed away: the component may have unmounted meanwhile. */
  const alive = (): boolean => mounted.current;
  const [ownStaged, setOwnStaged] = useState<readonly StagedItem[]>([]);
  const items = staged ?? ownStaged;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const setItems = (next: readonly StagedItem[]): void => {
    itemsRef.current = next;
    if (onStagedChange) onStagedChange(next); else setOwnStaged(next);
  };
  /** One recording, voice or video, waits for Send at a time. */
  const hasVoice = items.some((i) => i.kind !== "file");

  const files = capture?.files;
  const microphone = capture?.microphone;
  const canAttach = files !== undefined && services.client.attachments !== undefined;
  const canRecord = microphone !== undefined && services.client.attachments !== undefined;
  const camera = capture?.camera;
  const canRecordVideo = camera?.startRecording !== undefined && services.client.attachments !== undefined;

  /** Said before anything is read or sent: the delivery service's own advertised ceiling. `null`: no limit known yet. */
  const tooBig = (size: number): boolean => {
    const limits = services.client.attachments?.limits();
    return limits !== null && limits !== undefined && size + SEAL_OVERHEAD > limits.maxBlobBytes;
  };
  const maxFile = (): number | null => {
    const limits = services.client.attachments?.limits();
    return limits === null || limits === undefined ? null : Math.max(0, limits.maxBlobBytes - SEAL_OVERHEAD);
  };
  /** Only a store that takes whole pieces takes a large file (ADR-0422): the small spool is not filled with one video. */
  const goesInPieces = (size: number): boolean => {
    const limits = services.client.attachments?.limits();
    if (limits === null || limits === undefined || limits.maxBlobBytes < PIECE_BYTES + SEAL_OVERHEAD) return false;
    const count = Math.ceil(size / PIECE_BYTES);
    return count <= MAX_PIECES && (limits.maxSpoolBytes === undefined || size + count * SEAL_OVERHEAD <= limits.maxSpoolBytes);
  };

  /**
   * A file too big for one object, offered straight to them in pieces (ADR-0465). Nothing is read here. Answers the tray
   * item, or the words that refuse it. Without a way to send it straight, today's refusal stands.
   */
  const directPieces = async (f: PickedFile, slice: (start: number, end: number) => Promise<Uint8Array>, staging: readonly StagedItem[]): Promise<{ readonly item: StagedItem } | { readonly refused: string }> => {
    const refused = { refused: att.tooBig(maxFile()) };
    if (services.directChannel !== true) return refused;
    // Where this host has the same-Wi-Fi choice, it is the way there: off for this contact means no way.
    if (services.nearby !== undefined) {
      const view = await services.nearby.state(conversationId).catch(() => null);
      if (view?.enabled !== true) return view?.available === true ? { refused: `${att.tooBig(maxFile())} ${att.direct.needNearby}` } : refused;
    }
    const plan: AttachmentPlanView | null = await services.client.query({ kind: "PlanAttachment", ctx: services.ctx, size: PIECE_BYTES }).catch(() => null);
    if (plan?.kind !== "offer_direct") return refused;
    const count = Math.ceil(f.size / PIECE_BYTES);
    if (count > MAX_DIRECT_PIECES) return { refused: att.direct.tooBigDirect(MAX_DIRECT_PIECES * PIECE_BYTES) };
    const offers = await services.client.query({ kind: "GetDirectOffers", ctx: services.ctx }).catch(() => []);
    const taken = offers.filter((o) => LIVE_OFFER.has(o.state)).length + staging.reduce((n, i) => n + (i.direct === true ? i.pieces?.count ?? 1 : 0), 0);
    if (taken + count > MAX_DIRECT_PIECES) return { refused: att.direct.busy };
    return { item: { id: `s${String(++stagedSeq)}`, kind: "file", name: safeFileName(f.name, att.file), mediaType: f.mimeType || "application/octet-stream", size: f.size, bytes: new Uint8Array(0), direct: true, pieces: { count, read: (i) => slice(i * PIECE_BYTES, Math.min(f.size, (i + 1) * PIECE_BYTES)) } } };
  };

  const pickFiles = async (): Promise<void> => {
    if (files === undefined) return;
    setNotice(null);
    let picked;
    try { picked = await files.pick({ multiple: true }); } catch { return; }
    if (!alive()) return;
    await addFiles(picked);
  };

  const addFiles = async (picked: readonly PickedFile[]): Promise<void> => {
    const next: StagedItem[] = [];
    let refused: string | null = null;
    for (const f of picked) {
      if (itemsRef.current.length + next.length >= MAX_STAGED) { refused = att.tooMany(MAX_STAGED); break; }
      const isPack = services.client.expressive?.available() === true && (f.mimeType === PACK_FILE_MEDIA_TYPE || f.name.toLowerCase().endsWith(".ompack"));
      let read: Uint8Array | undefined;
      if (!isPack && mayBePhoto(f)) {
        try {
          read = await f.bytes();
          const smaller = await photoForSending(safeFileName(f.name, att.file), read);
          if (!alive()) return;
          if (smaller === "heic_unsupported") refused = att.heicAsFile;
          else if (smaller !== "as_is" && !tooBig(smaller.bytes.length)) {
            // The file as picked is offered too, unless the delivery service would not take it.
            const other = tooBig(read.length) ? undefined : { name: safeFileName(f.name, att.file), mediaType: f.mimeType || "application/octet-stream", bytes: read };
            next.push({ id: `s${String(++stagedSeq)}`, kind: "file", name: smaller.name, mediaType: smaller.mediaType, size: smaller.bytes.length, bytes: smaller.bytes, ...(other === undefined ? {} : { other }) });
            continue;
          }
          if (!alive()) return;
        } catch { /* unreadable here: handled below like any other file */ }
      }
      const slice = f.slice?.bind(f);
      if (tooBig(f.size) && !isPack && slice !== undefined && goesInPieces(f.size)) {
        const count = Math.ceil(f.size / PIECE_BYTES);
        next.push({ id: `s${String(++stagedSeq)}`, kind: "file", name: safeFileName(f.name, att.file), mediaType: f.mimeType || "application/octet-stream", size: f.size, bytes: new Uint8Array(0), pieces: { count, read: (i) => slice(i * PIECE_BYTES, Math.min(f.size, (i + 1) * PIECE_BYTES)) } });
        continue;
      }
      // Without a store no limit is known, and one object still holds at most a piece.
      if (f.size > PIECE_BYTES && (tooBig(f.size) || services.client.attachments?.limits() === null) && !isPack && allowDirect && slice !== undefined) {
        const out = await directPieces(f, slice, [...itemsRef.current, ...next]);
        if (!alive()) return;
        if ("item" in out) { next.push(out.item); refused = att.direct.keepOpen; } else refused = out.refused;
        continue;
      }
      if (tooBig(f.size)) {
        if (isPack || !allowDirect) { refused = att.tooBig(maxFile()); continue; }
        // Core says whether a file this big may still go straight to them; we only offer it where this host can do that.
        const plan: AttachmentPlanView | null = await services.client.query({ kind: "PlanAttachment", ctx: services.ctx, size: f.size }).catch(() => null);
        if (!alive()) return;
        if (plan?.kind !== "offer_direct") { refused = att.tooBig(maxFile()); continue; }
        if (services.directChannel !== true) { refused = `${att.direct.tooBigNotSent(maxFile())} ${att.direct.unavailable}`; continue; }
        try {
          const bytes = await f.bytes();
          if (!alive()) return;
          next.push({ id: `s${String(++stagedSeq)}`, kind: "file", name: safeFileName(f.name, att.file), mediaType: f.mimeType === "" ? "application/octet-stream" : f.mimeType, size: bytes.length, bytes, direct: true });
          refused = `${att.direct.tooBigNotSent(maxFile())} ${att.direct.offer}`;
        } catch { refused = att.refusal({ error: "unavailable" }); }
        continue;
      }
      try {
        const bytes = read ?? await f.bytes();
        if (!alive()) return;
        next.push({ id: `s${String(++stagedSeq)}`, kind: "file", name: safeFileName(f.name, att.file), mediaType: isPack ? PACK_FILE_MEDIA_TYPE : f.mimeType || "application/octet-stream", size: bytes.length, bytes });
      } catch { refused = att.refusal({ error: "unavailable" }); }
    }
    // A photo added after full quality was chosen follows that choice, so the switch never reads off while one goes as picked.
    // Reading takes time: what was added, removed or sent meanwhile stands, so this goes after the tray as it is now.
    const room = Math.max(0, MAX_STAGED - itemsRef.current.length);
    if (next.length > room) refused = att.tooMany(MAX_STAGED);
    if (room > 0 && next.length > 0) {
      const all = [...itemsRef.current, ...next.slice(0, room)];
      setItems(all.some((i) => i.full === true) ? withQuality(all, true) : all);
    }
    if (refused !== null) setNotice(refused);
  };

  const taken = useRef<readonly PickedFile[] | null>(null);
  useEffect(() => {
    if (incoming === undefined || incoming === taken.current || services.client.attachments === undefined) return;
    taken.current = incoming;
    onIncomingTaken?.();
    void addFiles(incoming);
  }, [incoming]);

  // ---- voice note ----
  const [recording, setRecording] = useState<Recording | null>(null);
  const recRef = useRef<AudioRecording | null>(null);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (recording?.status !== "on") return undefined;
    const t = setInterval(() => { setElapsed(Date.now() - recording.startedAt); }, 500);
    return () => { clearInterval(t); };
  }, [recording]);
  // The microphone is never left open: leaving the conversation or the screen ends the recording and drops it.
  useEffect(() => () => { recRef.current?.cancel(); recRef.current = null; }, [conversationId]);

  const videoRef = useRef(false);
  /** Counts starts and discards: a microphone that answers after its recording was discarded is let go at once. */
  const attempt = useRef(0);
  const start = async (video: boolean): Promise<void> => {
    const begin = video ? camera?.startRecording?.bind(camera) : microphone?.startRecording.bind(microphone);
    if (begin === undefined || recording !== null || hasVoice) return;
    const said = video ? att.videoNote : att.voice;
    videoRef.current = video;
    const mine = ++attempt.current;
    setNotice(null);
    setRecording({ status: "starting", video });
    setElapsed(0);
    let r: AudioRecording | "denied" | "failed";
    try { r = await begin(); } catch { r = "failed"; }
    if (!alive() || attempt.current !== mine) { if (typeof r === "object") r.cancel(); return; }
    if (r === "denied" || r === "failed") { setRecording(null); setNotice(r === "denied" ? said.denied : said.failed); return; }
    recRef.current = r;
    setRecording({ status: "on", video, rec: r, startedAt: Date.now(), ...("preview" in r ? { preview: r.preview } : {}) });
    // It ended by itself: what was recorded goes to review, and nobody talks into a microphone that is off.
    const started: AudioRecording & SelfEnding = r;
    void started.ended?.then(() => { if (recRef.current === started) void stopVoice(); });
  };
  const startVoice = (): Promise<void> => start(false);
  const startVideo = (): Promise<void> => start(true);
  const stopVoice = async (): Promise<void> => {
    const rec = recRef.current;
    if (rec === null) return;
    recRef.current = null;
    const video = videoRef.current;
    try {
      const out = await rec.stop();
      if (!alive()) return;
      setRecording(null);
      if (out.bytes.length === 0) { setNotice(att.voice.nothing); return; }
      if (tooBig(out.bytes.length)) { setNotice(att.tooBig(maxFile())); return; }
      setItems([...itemsRef.current, { id: `s${String(++stagedSeq)}`, kind: video ? "video_note" : "voice", name: video ? att.videoNote.note : att.voice.note, mediaType: out.mimeType, size: out.bytes.length, durationMs: out.durationMs, bytes: out.bytes }]);
    } catch {
      if (mounted.current) { setRecording(null); setNotice(video ? att.videoNote.failed : att.voice.failed); }
    }
  };
  useEffect(() => { if (recording?.video === true && recording.status === "on" && elapsed >= MAX_VIDEO_MS) void stopVoice(); }, [elapsed, recording]);
  const discardVoice = (): void => {
    attempt.current += 1;
    recRef.current?.cancel();
    recRef.current = null;
    setRecording(null);
  };

  /**
   * Seals each staged file once (a later retry reuses the blob Core already holds) and returns the tray with its blob ids,
   * or `null` when one was refused (said here) or the composer is gone.
   */
  /** `unnamed` seals without the file name (a view-once file keeps none). */
  const seal = async (tray: readonly StagedItem[], direct: boolean, unnamed = false): Promise<readonly StagedItem[] | null> => {
    const api = services.client.attachments;
    if (api === undefined) { setNotice(att.refusal({ error: "unsupported" })); return null; }
    if (direct && api.prepareDirect === undefined) { setNotice(att.refusal({ error: "unsupported" })); return null; }
    let sealed = tray;
    for (const item of tray) {
      if (item.blobId !== undefined) continue;
      const prepare = direct && api.prepareDirect !== undefined ? api.prepareDirect.bind(api) : api.prepare.bind(api);
      const meta = { mediaType: item.mediaType, ...(item.kind === "file" && !unnamed ? { filename: item.name } : {}), ...(item.durationMs === undefined ? {} : { durationMs: item.durationMs }) };
      const ids: string[] = [];
      for (let at = 0; at < (item.pieces?.count ?? 1); at += 1) {
        let bytes = item.bytes;
        if (item.pieces !== undefined) {
          try { bytes = await item.pieces.read(at); } catch { setNotice(att.refusal({ error: "unavailable" })); return null; }
          if (!alive()) return null;
        }
        const r = await prepare(services.ctx, bytes, item.pieces === undefined ? meta : { ...meta, piece: true });
        if (!alive()) return null;
        if (!r.ok) {
          // A file the service will not take can never be sent as it is, so it leaves the tray; anything else stays for another try.
          if (r.refusal.error === "too_large") setItems(itemsRef.current.filter((i) => i.id !== item.id));
          setNotice(att.refusal(r.refusal));
          return null;
        }
        ids.push(r.blobId);
      }
      const done = { ...item, blobId: ids[0] ?? "", ...(item.pieces === undefined ? {} : { pieceIds: ids }) };
      sealed = sealed.map((i) => (i.id === item.id ? done : i));
      setItems(itemsRef.current.map((i) => (i.id === item.id ? done : i)));
    }
    return sealed;
  };

  /** A picture or GIF pasted from the clipboard or a keyboard is staged like a picked file; pasted words stay words. */
  const pasteFiles = (e: ClipboardEvent<HTMLTextAreaElement>): boolean => {
    const data = e.clipboardData;
    if (!canAttach || data.files.length === 0 || data.getData("text/plain") !== "") return false;
    e.preventDefault();
    void addFiles(Array.from(data.files, (f): PickedFile => ({ name: f.name, size: f.size, mimeType: f.type, bytes: async () => new Uint8Array(await f.arrayBuffer()) })));
    return true;
  };

  return { pasteFiles, items, itemsRef, setItems, hasVoice, canAttach, canRecord, canRecordVideo, recording, elapsed, pickFiles, startVideo, startVoice, stopVoice, discardVoice, tooBig, maxFile, seal };
}

/** The sound just recorded, previewable before it is sent. The object URL lives exactly as long as the item. */
function VoicePreview({ item, label, video = false }: { readonly item: StagedItem; readonly label: string; readonly video?: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return undefined;
    const u = URL.createObjectURL(new Blob([item.bytes as Uint8Array<ArrayBuffer>], { type: item.mediaType }));
    setUrl(u);
    return () => { URL.revokeObjectURL(u); };
  }, [item]);
  return url === null ? null : video ? <video className="om-video-note__player" controls playsInline src={url} aria-label={label} /> : <audio className="om-staged__audio" controls src={url} aria-label={label} />;
}

/** A small look at a photo before it is sent. The object URL lives exactly as long as the item. */
function Thumb({ item }: { readonly item: StagedItem }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return undefined;
    const u = URL.createObjectURL(new Blob([item.bytes as Uint8Array<ArrayBuffer>], { type: item.mediaType }));
    setUrl(u);
    return () => { URL.revokeObjectURL(u); };
  }, [item.bytes, item.mediaType]);
  return url === null ? <Icon name="file" size={18} /> : <img className="om-staged__thumb" src={url} alt="" />;
}

/** The files and the voice note waiting for Send, each removable. */
export function StagedTray({ items, att, disabled, onRemove, onQuality }: { readonly items: readonly StagedItem[]; readonly att: AttachmentCopy; readonly disabled: boolean; readonly onRemove: (id: string) => void; readonly onQuality: (full: boolean) => void }) {
  const photos = items.filter((i) => i.other !== undefined);
  // A removed row takes its button with it: focus goes to the next file, else back to the composer.
  const removed = useRef<{ readonly form: HTMLFormElement | null; readonly at: number } | null>(null);
  useEffect(() => {
    const r = removed.current;
    if (r === null) return;
    removed.current = null;
    if (!focusLost()) return;
    const left = r.form?.querySelectorAll<HTMLElement>(".om-staged__remove") ?? [];
    (left[Math.min(r.at, left.length - 1)] ?? r.form?.querySelector<HTMLElement>(".om-composer__more, .om-composer__input"))?.focus({ preventScroll: true });
  }, [items.length]);
  if (items.length === 0) return null;
  const full = photos.length > 0 && photos.every((i) => i.full === true);
  return (
    <>
    <ul className="om-staged" aria-label={att.tray}>
      {items.map((item, i) => (
        <li key={item.id} className="om-staged__item" data-kind={item.kind}>
          <span className="om-staged__icon" aria-hidden="true">{item.kind === "file" && item.direct !== true && item.pieces === undefined && isPhoto(item.mediaType) ? <Thumb item={item} /> : <Icon name={item.kind === "voice" ? "mic" : item.kind === "video_note" ? "video" : "file"} size={18} />}</span>
          <span className="om-staged__meta">
            <bdi className="om-staged__name">{item.kind === "voice" ? att.voice.review : item.kind === "video_note" ? att.videoNote.review : item.name}</bdi>
            <span className="om-staged__size">{item.durationMs === undefined ? att.size(item.size) : `${att.voice.duration(item.durationMs)} · ${att.size(item.size)}`}{item.direct === true ? ` · ${att.direct.send}` : ""}</span>
          </span>
          {item.kind === "voice" ? <VoicePreview item={item} label={att.voice.review} /> : item.kind === "video_note" ? <VoicePreview item={item} label={att.videoNote.review} video /> : null}
          <IconButton className="om-staged__remove" label={att.removeStaged(item.name)} icon={<Icon name="close" size={18} />} disabled={disabled} onClick={(e) => { removed.current = { form: e.currentTarget.closest("form"), at: i }; onRemove(item.id); }} />
        </li>
      ))}
    </ul>
    {photos.length === 0 ? null : (
      <label className="om-staged__quality">
        <input type="checkbox" role="switch" checked={full} disabled={disabled} onChange={(e) => { onQuality(e.target.checked); }} />
        <span>{att.fullQuality}{full ? <span className="om-staged__quality-note">{att.fullQualityNote}</span> : null}</span>
      </label>
    )}
    </>
  );
}

/** Shown while the microphone is open. */
export function RecordingBar({ recording, elapsed, att, onStop, onDiscard }: { readonly recording: Recording | null; readonly elapsed: number; readonly att: AttachmentCopy; readonly onStop: () => void; readonly onDiscard: () => void }) {
  const bar = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement | null>(null);
  const ended = useRef(false);
  const status = recording?.status;
  // The microphone button becomes a switched-off Send while recording: move to Stop. Afterwards move to Send (or the mic again).
  useEffect(() => {
    if (status !== undefined) form.current = bar.current?.closest("form") ?? null;
    if (status === "on" && focusLost()) bar.current?.querySelector("button")?.focus({ preventScroll: true });
    if (status === undefined && ended.current) {
      ended.current = false;
      if (focusLost()) form.current?.querySelector<HTMLElement>(".om-composer__send")?.focus({ preventScroll: true });
    }
  }, [status]);
  const live = useRef<HTMLVideoElement>(null);
  const preview = recording?.status === "on" ? recording.preview : undefined;
  useEffect(() => { if (live.current !== null && preview !== undefined && preview !== null) live.current.srcObject = preview as MediaProvider; }, [preview]);
  if (recording === null) return null;
  const label = recording.video ? att.videoNote.recording : att.voice.recording;
  return (
    <div ref={bar} className="om-recording" role="group" aria-label={label}>
      {recording.video ? <video ref={live} className="om-video-note__live" muted autoPlay playsInline aria-hidden="true" /> : null}
      <span className="om-recording__dot" aria-hidden="true" />
      <span className="om-recording__label" role="status">{label}</span>
      <span className="om-recording__time" aria-hidden="true">{att.voice.elapsed(elapsed)}</span>
      <Button variant="primary" disabled={recording.status !== "on"} onClick={() => { ended.current = true; onStop(); }}>{att.voice.stop}</Button>
      <Button variant="quiet" onClick={() => { ended.current = true; onDiscard(); }}>{att.voice.discard}</Button>
    </div>
  );
}
