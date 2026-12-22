import { PACK_FILE_MEDIA_TYPE } from "@om/platform-api";
import { ScheduleForm, ScheduledList } from "./Schedule";
import type { ScheduleControl } from "./Schedule";
import { useMentions } from "./MentionPicker";
import type { MentionCandidate } from "./mentions";
import { useEffect, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent, ReactNode, SyntheticEvent } from "react";
import type { AttachmentPlanView, AudioRecording, ConversationId, CoreIntent, FilesApi, LocationApi, LocationFix, MicrophoneApi, OperationHandle, OutcomeClass, RejectReason, PickedFile } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import type { ConversationCopy } from "./copy";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";
import { safeFileName } from "./Attachments";
import { ComposerMore, type ComposerMoreItem } from "./ComposerMore";
import { ExpressivePickerSheet } from "../expressive/Picker";
import type { ExpressiveSurface } from "../expressive/host";
import type { ReplyTarget } from "./ConversationView";
import { ReplyChip } from "./chatContext";
import { carries, cleanTitle, hostOf, linksIn, previewFromPaste, type DraftPreview } from "./linkPreviewDraft";
import "./conversations.css";

export interface InputPrivacy { readonly spellcheck: boolean; readonly autocomplete: "on" | "off" }
const PRIVATE_DEFAULT: InputPrivacy = { spellcheck: false, autocomplete: "off" };

/** What this device can capture. A control appears only for a family that is present; files and voice also need Core's file path. */
export interface ComposerCapture {
  readonly files?: FilesApi;
  readonly microphone?: MicrophoneApi;
  readonly location?: LocationApi;
}

/** Something chosen or recorded and waiting for Send. Held in memory only; Core seals it when the message is sent. */
export interface StagedItem {
  readonly id: string;
  readonly kind: "file" | "voice";
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly durationMs?: number;
  readonly bytes: Uint8Array;
  /** Set once Core has sealed it, so a retry of the same Send does not seal it again. */
  readonly blobId?: string;
  /** Too big for the delivery service: it goes straight to the other person while they are online, in a message of its own. */
  readonly direct?: boolean;
}

export interface ComposerProps {
  readonly services: ConversationServices;
  readonly conversationId: ConversationId;
  readonly copy: ConversationCopy;
  /** The other person's name, for the refusal said while they recover their account. */
  readonly peerName?: string;
  /** Controlled draft: the parent owns it, so it survives mode transitions and remounts. */
  readonly draft: string;
  readonly onDraftChange: (next: string) => void;
  readonly inputPrivacy?: InputPrivacy;
  readonly onSent?: (handle: OperationHandle) => void;
  /** Controls placed immediately before Send, in the strong lower-trailing reach area (the Omnibar trigger; OMNIBAR_TRIGGER_AND_TRANSITION.md s2). */
  readonly trailing?: ReactNode;
  readonly capture?: ComposerCapture;
  /** Files another app shared to this chat (ADR-0364): staged like picked ones, never sent by themselves. */
  readonly incoming?: readonly PickedFile[];
  readonly onIncomingTaken?: () => void;
  /** Controlled tray (the parent keeps it across remounts); without it the Composer keeps its own. */
  readonly staged?: readonly StagedItem[];
  readonly onStagedChange?: (next: readonly StagedItem[]) => void;
  /** The message being answered: shown as a chip above the box and named in the send (`reply_to`). Controlled by the parent, like the draft. */
  readonly replyTo?: ReplyTarget | null;
  /** The other person's AccountID (hex), so they can be mentioned (ADR-0222). Without it no mention list is offered. */
  readonly peerAccount?: string;
  /** Device-local scheduled send (ADR-0224). Without it no scheduling is offered. */
  readonly schedule?: ScheduleControl;
  /** Ends the reply (the cancel control, Escape, or after a send). */
  readonly onCancelReply?: () => void;
  /**
   * The person turned Link previews on and this chat has no disappearing timer (ADR-0320, ADR-0327). Then the composer offers a
   * card for a link in the draft, built only from the title a paste brought or one the person types: nothing is fetched.
   */
  readonly linkPreviews?: boolean;
  /** Stickers and emoji packs, offered behind "+". */
  readonly expressive?: ExpressiveSurface;
}

/** Clear the draft only for these; Rejected and NeedsUserAction leave it intact. */
const MAX_INPUT_PX = 160;
/** The fixed overhead Core adds to every sealed file; a file this close to the limit is refused before anything is read. */
const SEAL_OVERHEAD = 16;
const MAX_STAGED = 8;
const NO_CANDIDATES: readonly MentionCandidate[] = [];
/** A keyboard with a real Enter key sends on Enter (Shift+Enter adds a line); a touch screen keeps Enter as a new line and sends with the button. */
const enterSends = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;

const clearsDraft = (o: OutcomeClass): boolean => o.kind === "Committed" || o.kind === "PendingAuthorization" || o.kind === "PendingNetwork" || o.kind === "PendingReconciliation";

type Recording = { readonly status: "starting" } | { readonly status: "on"; readonly rec: AudioRecording; readonly startedAt: number };
type Place = { readonly status: "asking" } | { readonly status: "confirm"; readonly fix: LocationFix };

let stagedSeq = 0;
const degrees = (e7: number): string => (e7 / 10_000_000).toFixed(4);

/** The sound just recorded, previewable before it is sent. The object URL lives exactly as long as the item. */
function VoicePreview({ item, label }: { readonly item: StagedItem; readonly label: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (typeof URL.createObjectURL !== "function") return undefined;
    const u = URL.createObjectURL(new Blob([item.bytes as Uint8Array<ArrayBuffer>], { type: item.mediaType }));
    setUrl(u);
    return () => { URL.revokeObjectURL(u); };
  }, [item]);
  return url === null ? null : <audio className="om-staged__audio" controls src={url} aria-label={label} />;
}

export function Composer({ services, conversationId, copy, peerName, peerAccount, schedule, draft, onDraftChange, inputPrivacy = PRIVATE_DEFAULT, onSent, trailing, capture, staged, onStagedChange, incoming, onIncomingTaken, replyTo, onCancelReply, linkPreviews = false, expressive }: ComposerProps) {
  const att = copy.attachments;
  const refusal = (reason: RejectReason): string => (reason === "peer_recovering" && peerName !== undefined ? copy.composer.peerRecovering(peerName) : copy.composer.rejected[reason]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [scheduling, setScheduling] = useState(false);
  const mentions = useMentions({ candidates: peerAccount !== undefined && peerName !== undefined && peerName.trim() !== "" ? [{ id: peerAccount, name: peerName }] : NO_CANDIDATES, copy: copy.mentions, draft, onDraftChange, input });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  /** A function, so a check after an await is not narrowed away: the component may have unmounted meanwhile. */
  const alive = (): boolean => mounted.current;
  // The box grows with what is typed, up to a few lines, then scrolls.
  useEffect(() => {
    const el = input.current;
    if (el === null) return;
    el.style.blockSize = "auto";
    el.style.blockSize = `${String(Math.min(el.scrollHeight, MAX_INPUT_PX))}px`;
  }, [draft]);
  // Typing hints (ADR-0288): report the composer only; Core decides whether anything is sent, and nothing is unless the person
  // turned it on and a direct channel is already open.
  // A saved draft shown on opening the chat is not typing: only a change counts.
  const typing = services.typing;
  const typedFrom = useRef<{ readonly conversationId: string; readonly draft: string } | null>(null);
  useEffect(() => {
    const before = typedFrom.current;
    typedFrom.current = { conversationId, draft };
    if (typing === undefined || before?.conversationId !== conversationId || before.draft === draft) return;
    if (draft.trim() === "") typing.done(conversationId); else typing.input(conversationId);
  }, [typing, conversationId, draft]);
  useEffect(() => (typing === undefined ? undefined : () => { typing.done(conversationId); }), [typing, conversationId]);
  // After a dispatch error or NeedsUserAction, resubmitting the same text re-dispatches the same intent (same OperationId).
  const inflight = useRef<{ readonly key: string; readonly intent: CoreIntent } | null>(null);
  // The offered link card (ADR-0327). It is shown and sent only while the draft still carries its link as a word.
  const [preview, setPreview] = useState<DraftPreview | null>(null);
  const shownPreview = linkPreviews && preview !== null && carries(draft, preview.url) ? preview : null;
  const firstLink = linkPreviews && shownPreview === null ? (linksIn(draft)[0] ?? null) : null;
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!linkPreviews || shownPreview !== null) return;
    const offered = previewFromPaste(e.clipboardData.getData("text/html"), e.clipboardData.getData("text/plain"));
    if (offered !== null) setPreview(offered);
  };

  // ---- the tray ----
  const [stickersOpen, setStickersOpen] = useState(false);
  const [ownStaged, setOwnStaged] = useState<readonly StagedItem[]>([]);
  const items = staged ?? ownStaged;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const setItems = (next: readonly StagedItem[]): void => {
    itemsRef.current = next;
    if (onStagedChange) onStagedChange(next); else setOwnStaged(next);
  };
  const hasVoice = items.some((i) => i.kind === "voice");

  const files = capture?.files;
  const microphone = capture?.microphone;
  const place = capture?.location;
  const canAttach = files !== undefined && services.client.attachments !== undefined;
  const canRecord = microphone !== undefined && services.client.attachments !== undefined;

  /** Said before anything is read or sent: the delivery service's own advertised ceiling. `null`: no limit known yet. */
  const tooBig = (size: number): boolean => {
    const limits = services.client.attachments?.limits();
    return limits !== null && limits !== undefined && size + SEAL_OVERHEAD > limits.maxBlobBytes;
  };
  const maxFile = (): number | null => {
    const limits = services.client.attachments?.limits();
    return limits === null || limits === undefined ? null : Math.max(0, limits.maxBlobBytes - SEAL_OVERHEAD);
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
    const next = [...itemsRef.current];
    let refused: string | null = null;
    for (const f of picked) {
      if (next.length >= MAX_STAGED) break;
      const isPack = services.client.expressive?.available() === true && (f.mimeType === PACK_FILE_MEDIA_TYPE || f.name.toLowerCase().endsWith(".ompack"));
      if (tooBig(f.size)) {
        if (isPack) { refused = att.tooBig(maxFile()); continue; }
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
        const bytes = await f.bytes();
        if (!alive()) return;
        next.push({ id: `s${String(++stagedSeq)}`, kind: "file", name: safeFileName(f.name, att.file), mediaType: isPack ? PACK_FILE_MEDIA_TYPE : f.mimeType || "application/octet-stream", size: bytes.length, bytes });
      } catch { refused = att.refusal({ error: "unavailable" }); }
    }
    setItems(next);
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

  const startVoice = async (): Promise<void> => {
    if (microphone === undefined || recording !== null || hasVoice) return;
    setNotice(null);
    setRecording({ status: "starting" });
    setElapsed(0);
    let r: AudioRecording | "denied" | "failed";
    try { r = await microphone.startRecording(); } catch { r = "failed"; }
    if (!alive()) { if (typeof r === "object") r.cancel(); return; }
    if (r === "denied" || r === "failed") { setRecording(null); setNotice(r === "denied" ? att.voice.denied : att.voice.failed); return; }
    recRef.current = r;
    setRecording({ status: "on", rec: r, startedAt: Date.now() });
  };
  const stopVoice = async (): Promise<void> => {
    const rec = recRef.current;
    if (rec === null) return;
    recRef.current = null;
    try {
      const out = await rec.stop();
      if (!alive()) return;
      setRecording(null);
      if (out.bytes.length === 0) { setNotice(att.voice.nothing); return; }
      if (tooBig(out.bytes.length)) { setNotice(att.tooBig(maxFile())); return; }
      setItems([...itemsRef.current, { id: `s${String(++stagedSeq)}`, kind: "voice", name: att.voice.note, mediaType: out.mimeType, size: out.bytes.length, durationMs: out.durationMs, bytes: out.bytes }]);
    } catch {
      if (mounted.current) { setRecording(null); setNotice(att.voice.failed); }
    }
  };
  const discardVoice = (): void => {
    recRef.current?.cancel();
    recRef.current = null;
    setRecording(null);
  };

  // ---- one-shot location ----
  const [spot, setSpot] = useState<Place | null>(null);
  const locInflight = useRef<{ readonly key: string; readonly intent: CoreIntent } | null>(null);
  const askLocation = async (): Promise<void> => {
    if (place === undefined || spot !== null) return;
    setNotice(null);
    setSpot({ status: "asking" });
    let fix: LocationFix | "denied" | "unavailable";
    try { fix = await place.current(); } catch { fix = "unavailable"; }
    if (!alive()) return;
    if (fix === "denied" || fix === "unavailable") { setSpot(null); setNotice(fix === "denied" ? att.location.denied : att.location.unavailable); return; }
    setSpot({ status: "confirm", fix });
  };
  const panel = useRef<HTMLDivElement>(null);
  const confirming = spot?.status === "confirm";
  useEffect(() => { if (confirming) panel.current?.focus(); }, [confirming]);

  /** Dispatches and reads the first outcome; the shared tail of every kind of send. */
  const settle = async (intent: CoreIntent): Promise<{ readonly handle: OperationHandle; readonly outcome: OutcomeClass }> => {
    const handle = await services.client.dispatch(intent);
    return { handle, outcome: await firstOutcome(services, handle.operationId) };
  };

  const sendLocation = async (fix: LocationFix): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const key = `${String(fix.latE7)},${String(fix.lonE7)},${String(fix.accuracyM)}`;
      let intent = locInflight.current?.key === key ? locInflight.current.intent : null;
      if (intent === null) {
        const params: Record<string, unknown> = { conversationId, latE7: fix.latE7, lonE7: fix.lonE7 };
        if (fix.accuracyM !== undefined) params["accuracyM"] = Math.min(1_000_000, Math.max(1, Math.round(fix.accuracyM)));
        const r = resolveIntent(services, "send-location", params);
        if (r.status !== "intent") { setNotice(copy.composer.sendFailed); return; }
        intent = r.intent;
        locInflight.current = { key, intent };
      }
      const { handle, outcome } = await settle(intent);
      if (!alive()) return;
      if (clearsDraft(outcome)) { locInflight.current = null; setSpot(null); onSent?.(handle); }
      else if (outcome.kind === "Rejected") { locInflight.current = null; setSpot(null); setNotice(refusal(outcome.reason)); }
      else if (outcome.kind === "NeedsUserAction") setNotice(copy.composer.needsAction[outcome.action]);
    } catch {
      if (mounted.current) setNotice(copy.composer.sendFailed);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  // ---- send ----
  const sendable = draft.trim() !== "" || items.length > 0;
  const submit = async (): Promise<void> => {
    const text = draftRef.current;
    const tray = itemsRef.current;
    if (busy || recording !== null || (text.trim() === "" && tray.length === 0)) return;
    setBusy(true);
    setNotice(null);
    try {
      let resolved = tray;
      const direct = tray.some((i) => i.direct === true);
      if (direct && (tray.some((i) => i.direct !== true) || services.directChannel !== true)) { setNotice(tray.some((i) => i.direct !== true) ? att.direct.alone : att.direct.unavailable); return; }
      if (tray.length > 0) {
        const api = services.client.attachments;
        if (api === undefined) { setNotice(att.refusal({ error: "unsupported" })); return; }
        if (direct && api.prepareDirect === undefined) { setNotice(att.refusal({ error: "unsupported" })); return; }
        // Seal each once: a later retry reuses the blob Core already holds.
        for (const item of tray) {
          if (item.blobId !== undefined) continue;
          const r = await (direct && api.prepareDirect !== undefined ? api.prepareDirect.bind(api) : api.prepare.bind(api))(services.ctx, item.bytes, { mediaType: item.mediaType, ...(item.kind === "file" ? { filename: item.name } : {}), ...(item.durationMs === undefined ? {} : { durationMs: item.durationMs }) });
          if (!alive()) return;
          if (!r.ok) {
            // A file the service will not take can never be sent as it is, so it leaves the tray; anything else stays for another try.
            if (r.refusal.error === "too_large") setItems(itemsRef.current.filter((i) => i.id !== item.id));
            setNotice(att.refusal(r.refusal));
            return;
          }
          resolved = resolved.map((i) => (i.id === item.id ? { ...i, blobId: r.blobId } : i));
          setItems(itemsRef.current.map((i) => (i.id === item.id ? { ...i, blobId: r.blobId } : i)));
        }
      }
      // Mentions go with a text-only message (a caption stays plain): the ranges are read from the exact text being sent.
      const ranges = resolved.length === 0 ? mentions.ranges(text) : [];
      // The card goes only with a text-only message whose text still carries its link, and only with a title (ADR-0327).
      const cardTitle = preview === null ? "" : cleanTitle(preview.title);
      const card = resolved.length === 0 && linkPreviews && preview !== null && carries(text, preview.url) && cardTitle !== "" ? { url: preview.url, title: cardTitle } : null;
      const key = `${card === null ? "" : `${card.url}\u0001${card.title}`}\u0000${text}\u0000${resolved.map((i) => i.blobId ?? i.id).join(",")}\u0000${replyTo?.messageId ?? ""}\u0000${ranges.map((r) => `${String(r.start)}-${String(r.end)}-${r.account}`).join(",")}`;
      let intent = inflight.current?.key === key ? inflight.current.intent : null;
      if (intent === null) {
        const r = resolved.length === 0
          ? resolveIntent(services, "send-message", { conversationId, text, ...(replyTo ? { replyTo: replyTo.messageId } : {}), ...(ranges.length > 0 ? { mentions: ranges } : {}), ...(card === null ? {} : { linkPreview: card }) })
          : resolveIntent(services, direct ? "send-attachments-direct" : "send-attachments", {
            conversationId, text, ...(replyTo ? { replyTo: replyTo.messageId } : {}),
            attachments: resolved.map((i) => ({ blobId: i.blobId ?? "", ...(i.kind === "voice" ? { voiceNote: {} } : {}) })),
          });
        if (r.status !== "intent") { setNotice(copy.composer.sendFailed); return; }
        intent = r.intent;
        inflight.current = { key, intent };
      }
      const { handle, outcome } = await settle(intent);
      if (!alive()) { if (clearsDraft(outcome) && draftRef.current === text) onDraftChange(""); return; }
      if (clearsDraft(outcome)) {
        inflight.current = null;
        if (draftRef.current === text) { onDraftChange(""); mentions.reset(); }
        if (card !== null) setPreview(null);
        onCancelReply?.();
        if (resolved.length > 0) setItems(itemsRef.current.filter((i) => !resolved.some((r) => r.id === i.id)));
        onSent?.(handle);
      } else if (outcome.kind === "Rejected") {
        inflight.current = null;
        // The service said no to a file: it cannot be sent as it is (no retry), the words stay.
        if (outcome.reason === "too_large") setItems(itemsRef.current.filter((i) => !resolved.some((r) => r.id === i.id)));
        setNotice(refusal(outcome.reason));
      } else if (outcome.kind === "NeedsUserAction") {
        setNotice(copy.composer.needsAction[outcome.action]);
      }
    } catch {
      if (mounted.current) setNotice(copy.composer.sendFailed);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const onSubmit = (e: SyntheticEvent): void => { e.preventDefault(); void submit(); };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (mentions.onKeyDown(e)) return;
    if (e.key === "Escape" && replyTo && onCancelReply) { e.preventDefault(); onCancelReply(); return; }
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    if (e.ctrlKey || e.metaKey || (!e.shiftKey && enterSends())) { e.preventDefault(); void submit(); }
  };

  // Voice takes Send's place while there is nothing to send; with words or a file waiting it moves behind "+".
  const voiceTrails = canRecord && !sendable && recording === null && !hasVoice;
  const recordItem: ComposerMoreItem = { label: att.recordVoice, icon: "mic", disabled: busy || recording !== null || hasVoice, onSelect: () => { void startVoice(); } };
  const stickers = expressive !== undefined && services.client.expressive?.available() === true ? expressive : undefined;
  const more: readonly ComposerMoreItem[] = [
    ...(canAttach ? [{ label: att.attach, icon: "attach" as const, disabled: busy || items.length >= MAX_STAGED, onSelect: () => { void pickFiles(); } }] : []),
    ...(canRecord && !voiceTrails ? [recordItem] : []),
    ...(place === undefined ? [] : [{ label: att.shareLocation, icon: "pin" as const, disabled: busy || spot !== null, onSelect: () => { void askLocation(); } }]),
    ...(stickers === undefined ? [] : [{ label: stickers.copy.picker, icon: "smile" as const, onSelect: () => { setStickersOpen(true); } }]),
    ...(schedule === undefined || items.length > 0 || replyTo ? [] : [{ label: schedule.copy.action, icon: "delivery" as const, disabled: busy || recording !== null || draft.trim() === "" || scheduling, onSelect: () => { setScheduling(true); } }]),
  ];
  return (
    <>
      {schedule === undefined ? null : <ScheduledList control={schedule} conversationId={conversationId} onEdit={(item) => { schedule.cancel(item.id); onDraftChange(item.text); }} />}
      {schedule !== undefined && scheduling ? <ScheduleForm control={schedule} conversationId={conversationId} text={draft} held={schedule.items.length} onDone={() => { setScheduling(false); onDraftChange(""); mentions.reset(); }} onCancel={() => { setScheduling(false); }} /> : null}
    <form className="om-composer" onSubmit={onSubmit}>
      {replyTo ? <ReplyChip copy={copy.reply} who={peerName ?? ""} outgoing={replyTo.outgoing} preview={replyTo.preview} busy={busy} onCancel={() => { onCancelReply?.(); }} /> : null}
      {items.length === 0 ? null : (
        <ul className="om-staged" aria-label={att.tray}>
          {items.map((item) => (
            <li key={item.id} className="om-staged__item" data-kind={item.kind}>
              <span className="om-staged__icon" aria-hidden="true"><Icon name={item.kind === "voice" ? "mic" : "file"} size={18} /></span>
              <span className="om-staged__meta">
                <bdi className="om-staged__name">{item.kind === "voice" ? att.voice.review : item.name}</bdi>
                <span className="om-staged__size">{item.durationMs === undefined ? att.size(item.size) : `${att.voice.duration(item.durationMs)} · ${att.size(item.size)}`}{item.direct === true ? ` · ${att.direct.send}` : ""}</span>
              </span>
              {item.kind === "voice" ? <VoicePreview item={item} label={att.voice.review} /> : null}
              <IconButton className="om-staged__remove" label={att.removeStaged(item.kind === "voice" ? att.voice.note : item.name)} icon={<Icon name="close" size={18} />} disabled={busy} onClick={() => { setItems(itemsRef.current.filter((i) => i.id !== item.id)); }} />
            </li>
          ))}
        </ul>
      )}
      {recording === null ? null : (
        <div className="om-recording" role="group" aria-label={att.voice.recording}>
          <span className="om-recording__dot" aria-hidden="true" />
          <span className="om-recording__label" role="status">{att.voice.recording}</span>
          <span className="om-recording__time" aria-hidden="true">{att.voice.elapsed(elapsed)}</span>
          <Button variant="primary" disabled={recording.status !== "on"} onClick={() => { void stopVoice(); }}>{att.voice.stop}</Button>
          <Button variant="quiet" onClick={discardVoice}>{att.voice.discard}</Button>
        </div>
      )}
      {spot === null ? null : (
        <div ref={panel} className="om-location-confirm" role="group" aria-labelledby="om-loc-h" tabIndex={-1}>
          {spot.status === "asking" ? <p role="status">{att.location.asking}</p> : (
            <>
              <p id="om-loc-h" className="om-location-confirm__heading">{att.location.heading}</p>
              <p className="om-location-confirm__point">{att.location.point(degrees(spot.fix.latE7), degrees(spot.fix.lonE7))}{spot.fix.accuracyM === undefined ? "" : ` · ${att.location.accuracy(Math.max(1, Math.round(spot.fix.accuracyM)))}`}</p>
              <p>{att.location.confirm}</p>
              <div className="om-location-confirm__actions">
                <Button variant="primary" disabled={busy} onClick={() => { void sendLocation(spot.fix); }}>{att.location.send}</Button>
                <Button variant="quiet" disabled={busy} onClick={() => { setSpot(null); locInflight.current = null; }}>{att.location.cancel}</Button>
              </div>
            </>
          )}
        </div>
      )}
      {shownPreview === null ? null : (
        <div className="om-link-draft" role="group" aria-label={att.linkPreview.card(hostOf(shownPreview.url))}>
          <span className="om-link-draft__host">{hostOf(shownPreview.url)}</span>
          <input className="om-link-draft__title" aria-label={att.linkPreview.titleLabel} value={shownPreview.title} maxLength={256} disabled={busy}
            spellCheck={inputPrivacy.spellcheck} autoComplete="off" onChange={(e) => { setPreview({ url: shownPreview.url, title: e.target.value }); }} />
          <IconButton className="om-link-draft__remove" label={att.linkPreview.remove} icon={<Icon name="close" size={18} />} disabled={busy} onClick={() => { setPreview(null); }} />
        </div>
      )}
      {firstLink === null || items.length > 0 ? null : (
        <Button variant="quiet" className="om-link-draft__offer" disabled={busy} onClick={() => { setPreview({ url: firstLink, title: "" }); }}>{att.linkPreview.offer}</Button>
      )}
      {mentions.picker}
      <ComposerMore label={copy.composer.more} closeLabel={copy.composer.moreClose} items={more} />
      <textarea
        ref={input} className="om-composer__input" aria-label={copy.composer.label} placeholder={copy.composer.placeholder} rows={1}
        value={draft} spellCheck={inputPrivacy.spellcheck} autoComplete={inputPrivacy.autocomplete} autoCorrect={inputPrivacy.autocomplete}
        onChange={mentions.onChange} onKeyDown={onKeyDown} onPaste={onPaste} onSelect={mentions.onSelect} {...mentions.inputProps}
      />
      {trailing}
      {voiceTrails
        ? <IconButton className="om-composer__send" label={att.recordVoice} icon={<Icon name="mic" />} disabled={busy} onClick={() => { void startVoice(); }} />
        : <IconButton type="submit" className="om-composer__send" data-variant="primary" label={copy.composer.send} icon={<Icon name="send" />} disabled={busy || recording !== null || !sendable} />}
      {notice === null ? null : <p className="om-composer__notice" role="alert">{notice}</p>}
    </form>
    {stickers !== undefined && stickersOpen ? <ExpressivePickerSheet services={services} surface={stickers} conversationId={conversationId} onClose={() => { setStickersOpen(false); }} /> : null}
    </>
  );
}
