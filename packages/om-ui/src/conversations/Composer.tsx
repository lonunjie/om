import { continueList, formatShortcut, plainOf, withoutEmptyItem } from "./markup";
import { ScheduleForm, takeHeld, withTaken, ScheduledList } from "./Schedule";
import type { ScheduleControl } from "./Schedule";
import { useMentions } from "./MentionPicker";
import { picksOf, type MentionCandidate } from "./mentions";
import { useEffect, useRef, useState, type ClipboardEvent, useId } from "react";
import type { KeyboardEvent, ReactNode, SyntheticEvent } from "react";
import type { ConversationId, CoreIntent, LocationFix, OperationHandle, OutcomeClass, RejectReason, PickedFile } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import type { ConversationCopy } from "./copy";
import { firstOutcome, resolveIntent, type ConversationServices } from "./services";
import { attachmentInputs, MAX_STAGED, RecordingBar, StagedTray, unsealed, useStaging, withQuality, type ComposerCapture, type StagedItem } from "./staging";
import { ComposerMore, type ComposerMoreItem } from "./ComposerMore";
import { ExpressivePickerSheet } from "../expressive/Picker";
import type { ExpressiveSurface } from "../expressive/host";
import type { ReplyTarget } from "./ConversationView";
import { ReplyChip } from "./chatContext";
import { LinkDraft, useLinkDraft } from "./LinkDraft";
import { focusLost, useFocusOnReply, useKeepWriting } from "../shell/primitives/focus";
import "./conversations.css";

export type { ComposerCapture, StagedItem } from "./staging";

export interface InputPrivacy { readonly spellcheck: boolean; readonly autocomplete: "on" | "off" }
const PRIVATE_DEFAULT: InputPrivacy = { spellcheck: false, autocomplete: "off" };

export interface ComposerProps {
  readonly services: ConversationServices;
  readonly conversationId: ConversationId;
  readonly copy: ConversationCopy;
  /** The other person's name, for the refusal said while they recover their account. */
  readonly peerName?: string;
  /** Controlled draft: the parent owns it, so it survives mode transitions and remounts. */
  readonly draft: string;
  /** `sent` comes with the emptying after a send: empty the box only if it still holds exactly that text. The send may be answered after
   *  this box was replaced by another one, and newer words are not this box's to remove. */
  readonly onDraftChange: (next: string, sent?: string) => void;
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
  /** Starts the reply again when a held message that answered one is taken back to edit (ADR-0418). */
  readonly onRestoreReply?: (target: ReplyTarget) => void;
  /**
   * The person turned Link previews on and this chat has no disappearing timer (ADR-0320, ADR-0327). Then the composer offers a
   * card for a link in the draft, built only from the title a paste brought or one the person types: nothing is fetched.
   */
  readonly linkPreviews?: boolean;
  /** A send answered after this box was replaced (another chat was opened): what went out, so the host can take those files out of
   *  this chat's tray and end that reply. */
  readonly onSentAway?: (sent: { readonly fileIds: readonly string[]; readonly replyTo?: string }) => void;
  /** Stickers and emoji packs, offered behind "+". */
  readonly expressive?: ExpressiveSurface;
}

/** Clear the draft only for these; Rejected and NeedsUserAction leave it intact. */
const MAX_INPUT_PX = 160;
const NO_CANDIDATES: readonly MentionCandidate[] = [];
/** A keyboard with a real Enter key sends on Enter (Shift+Enter adds a line); a touch screen keeps Enter as a new line and sends with the button. */
const enterSends = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;

/** What is left in the box once `sent` has gone out: nothing, only what was typed after it, or, where the words themselves were changed, all of it. */
export const leftAfter = (now: string, sent: string): string => (now.startsWith(sent) ? now.slice(sent.length).trimStart() : now);

const clearsDraft = (o: OutcomeClass): boolean => o.kind === "Committed" || o.kind === "PendingAuthorization" || o.kind === "PendingNetwork" || o.kind === "PendingReconciliation";

type Place = { readonly status: "asking" } | { readonly status: "confirm"; readonly fix: LocationFix };

const degrees = (e7: number): string => (e7 / 10_000_000).toFixed(4);

export function Composer({ services, conversationId, copy, peerName, peerAccount, schedule, draft, onDraftChange, inputPrivacy = PRIVATE_DEFAULT, onSent, trailing, capture, staged, onStagedChange, incoming, onIncomingTaken, replyTo, onCancelReply, onRestoreReply, linkPreviews = false, expressive, onSentAway }: ComposerProps) {
  const att = copy.attachments;
  const refusal = (reason: RejectReason): string => (reason === "peer_recovering" && peerName !== undefined ? copy.composer.peerRecovering(peerName) : copy.composer.rejected[reason]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useKeepWriting(conversationId, input);
  useFocusOnReply(replyTo?.messageId, input);
  const [scheduling, setScheduling] = useState(false);
  const mentions = useMentions({ candidates: peerAccount !== undefined && peerName !== undefined && peerName.trim() !== "" ? [{ id: peerAccount, name: peerName }] : NO_CANDIDATES, copy: copy.mentions, draft, onDraftChange, input, ctx: services.ctx, chat: conversationId });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // The reply shown now, which can be a newer one than a send still on its way answers.
  const replyRef = useRef(replyTo);
  replyRef.current = replyTo;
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
  const link = useLinkDraft(linkPreviews, draft);

  // ---- the tray ----
  const [stickersOpen, setStickersOpen] = useState(false);
  const { pasteFiles, items, itemsRef, setItems, hasVoice, canAttach, canRecord, canRecordVideo, recording, elapsed, pickFiles, startVideo, startVoice, stopVoice, discardVoice, seal } =
    useStaging({ services, att, conversationId, capture, staged, onStagedChange, incoming, onIncomingTaken, allowDirect: true, setNotice });
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => { if (!pasteFiles(e)) link.onPaste(e); };
  const place = capture?.location;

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

  /** `liveFor`: seconds to keep sharing for (ADR-0405); absent sends this one place. */
  const sendLocation = async (fix: LocationFix, liveFor?: number): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const key = `${String(fix.latE7)},${String(fix.lonE7)},${String(fix.accuracyM)},${String(liveFor)}`;
      let intent = locInflight.current?.key === key ? locInflight.current.intent : null;
      if (intent === null) {
        const params: Record<string, unknown> = { conversationId, latE7: fix.latE7, lonE7: fix.lonE7 };
        if (fix.accuracyM !== undefined) params["accuracyM"] = Math.min(1_000_000, Math.max(1, Math.round(fix.accuracyM)));
        if (liveFor !== undefined) { params["durationS"] = liveFor; params["note"] = att.live.note; }
        const r = resolveIntent(services, liveFor === undefined ? "send-location" : "start-live-location", params);
        if (r.status !== "intent") { setNotice(copy.composer.sendFailed); return; }
        intent = r.intent;
        locInflight.current = { key, intent };
      }
      const { handle, outcome } = await settle(intent);
      if (!alive()) return;
      if (clearsDraft(outcome)) { locInflight.current = null; setSpot(null); onSent?.(handle); }
      else if (outcome.kind === "Rejected") { locInflight.current = null; setSpot(null); setNotice(liveFor !== undefined && outcome.reason === "conflict" ? att.live.already : refusal(outcome.reason)); }
      else if (outcome.kind === "NeedsUserAction") setNotice(copy.composer.needsAction[outcome.action]);
    } catch {
      if (mounted.current) setNotice(copy.composer.sendFailed);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  // ---- send ----
  const sendable = draft.trim() !== "" || items.length > 0;
  // Send switches itself off while it works, which drops focus: put a keyboard user back in the box.
  const refocus = useRef(false);
  useEffect(() => {
    if (busy || !refocus.current) return;
    refocus.current = false;
    if (focusLost() && enterSends()) input.current?.focus({ preventScroll: true });
  }, [busy]);
  // View once (ADR-0400): offered for one picture, video or voice note that goes through the delivery service.
  const [onceAsked, setOnceAsked] = useState(false);
  const onceHint = useId();
  const single = items.length === 1 && items[0] !== undefined && items[0].direct !== true && items[0].pieces === undefined && /^(image|video|audio)\//.test(items[0].mediaType) ? items[0] : null;
  const once = onceAsked && single !== null;
  // A switch never carries over to the next file.
  useEffect(() => { if (items.length === 0) setOnceAsked(false); }, [items.length]);

  const submit = async (): Promise<void> => {
    const text = draftRef.current;
    const tray = itemsRef.current;
    if (busy || recording !== null || (text.trim() === "" && tray.length === 0)) return;
    if (once && (text.trim() !== "" || replyTo !== undefined && replyTo !== null)) { setNotice(att.viewOnce.noWords); return; }
    refocus.current = input.current?.form?.contains(document.activeElement) === true;
    setBusy(true);
    setNotice(null);
    try {
      let resolved = tray;
      const direct = tray.some((i) => i.direct === true);
      if (direct && (tray.some((i) => i.direct !== true) || services.directChannel !== true)) { setNotice(tray.some((i) => i.direct !== true) ? att.direct.alone : att.direct.unavailable); return; }
      // A file sent in pieces is the whole message's files (ADR-0422).
      if (tray.length > 1 && tray.some((i) => i.pieces !== undefined)) { setNotice(att.direct.alone); return; }
      if (tray.length > 0) {
        const sealed = await seal(tray, direct, once);
        if (sealed === null || !alive()) return;
        resolved = sealed;
      }
      // Mentions go with a text-only message (a caption stays plain): the ranges are read from the exact text being sent.
      const words = withoutEmptyItem(text);
      const ranges = resolved.length === 0 ? mentions.ranges(words) : [];
      // The card goes only with a text-only message.
      const card = resolved.length === 0 ? link.cardFor(words) : null;
      const key = `${once ? "once" : ""}${card === null ? "" : `${card.url}\u0001${card.title}`}\u0000${words}\u0000${resolved.map((i) => i.blobId ?? i.id).join(",")}\u0000${replyTo?.messageId ?? ""}\u0000${ranges.map((r) => `${String(r.start)}-${String(r.end)}-${r.account}`).join(",")}`;
      let intent = inflight.current?.key === key ? inflight.current.intent : null;
      if (intent === null) {
        const r = resolved.length === 0
          ? resolveIntent(services, "send-message", { conversationId, text: words, ...(replyTo ? { replyTo: replyTo.messageId } : {}), ...(ranges.length > 0 ? { mentions: ranges } : {}), ...(card === null ? {} : { linkPreview: card }) })
          : once ? resolveIntent(services, "send-view-once", { conversationId, blobId: resolved[0]?.blobId ?? "" })
          : resolveIntent(services, direct ? "send-attachments-direct" : "send-attachments", {
            conversationId, text: words, ...(replyTo ? { replyTo: replyTo.messageId } : {}),
            attachments: attachmentInputs(resolved),
          });
        if (r.status !== "intent") { setNotice(copy.composer.sendFailed); return; }
        intent = r.intent;
        inflight.current = { key, intent };
      }
      const { handle, outcome } = await settle(intent);
      if (!alive()) {
        if (!clearsDraft(outcome)) return;
        if (draftRef.current === text) onDraftChange("", text);
        onSentAway?.({ fileIds: resolved.map((i) => i.id), ...(replyTo ? { replyTo: replyTo.messageId } : {}) });
        return;
      }
      if (clearsDraft(outcome)) {
        inflight.current = null;
        if (draftRef.current === text) { onDraftChange("", text); mentions.reset(); }
        else if (text !== "" && leftAfter(draftRef.current, text) !== draftRef.current) onDraftChange(leftAfter(draftRef.current, text), draftRef.current);
        if (card !== null) link.setPreview(null);
        if (replyRef.current?.messageId === replyTo?.messageId) onCancelReply?.();
        if (resolved.length > 0) setItems(itemsRef.current.filter((i) => !resolved.some((r) => r.id === i.id)));
        onSent?.(handle);
      } else if (outcome.kind === "Rejected") {
        inflight.current = null;
        // The service said no to a file: it cannot be sent as it is (no retry), the words stay.
        if (outcome.reason === "too_large") setItems(itemsRef.current.filter((i) => !resolved.some((r) => r.id === i.id)));
        // Core keeps a sealed file for a day: one that waited longer in the box is sealed again by the next Send.
        else if (resolved.length > 0) setItems(unsealed(itemsRef.current, resolved.map((i) => i.id)));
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
    if (mentions.onKeyDown(e) || formatShortcut(e, onDraftChange)) return;
    if (e.key === "Escape" && replyTo && onCancelReply) { e.preventDefault(); onCancelReply(); return; }
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    if (e.ctrlKey || e.metaKey || (!e.shiftKey && enterSends())) { e.preventDefault(); void submit(); }
    else continueList(e, onDraftChange);
  };

  // Voice takes Send's place while there is nothing to send; with words or a file waiting it moves behind "+".
  const voiceTrails = canRecord && !sendable && recording === null && !hasVoice;
  const recordItem: ComposerMoreItem = { label: att.recordVoice, icon: "mic", disabled: busy || recording !== null || hasVoice, onSelect: () => { void startVoice(); } };
  const stickers = expressive !== undefined && services.client.expressive?.available() === true ? expressive : undefined;
  // A held reply taken back to edit answers the same message again, if it is still there.
  const restoreReply = (id: string | undefined): void => {
    if (id === undefined || onRestoreReply === undefined) return;
    services.client.query({ kind: "GetConversationView", ctx: services.ctx, conversationId }).then((view) => {
      const item = view.timeline.find((x) => x.messageId === id);
      if (item !== undefined) onRestoreReply({ messageId: item.messageId, preview: Array.from(plainOf(item.text)).slice(0, 140).join(""), hasAttachment: (item.attachments?.length ?? 0) > 0, outgoing: item.direction === "outgoing" });
    }, () => undefined);
  };
  const more: readonly ComposerMoreItem[] = [
    ...(canAttach ? [{ label: att.attach, icon: "attach" as const, disabled: busy || items.length >= MAX_STAGED, onSelect: () => { void pickFiles(); } }] : []),
    ...(canRecord && !voiceTrails ? [recordItem] : []),
    ...(canRecordVideo ? [{ label: att.recordVideo, icon: "video" as const, disabled: busy || recording !== null || hasVoice, onSelect: () => { void startVideo(); } }] : []),
    ...(place === undefined ? [] : [{ label: att.shareLocation, icon: "pin" as const, disabled: busy || spot !== null, onSelect: () => { void askLocation(); } }]),
    ...(stickers === undefined ? [] : [{ label: stickers.copy.picker, icon: "smile" as const, onSelect: () => { setStickersOpen(true); } }]),
    ...(schedule === undefined || once || items.some((i) => i.direct === true) ? [] : [{ label: schedule.copy.action, icon: "delivery" as const, disabled: busy || recording !== null || !sendable || scheduling, onSelect: () => { setScheduling(true); } }]),
  ];
  return (
    <>
      {schedule === undefined ? null : <ScheduledList control={schedule} conversationId={conversationId} onEdit={(item) => { void takeHeld(schedule, item, itemsRef.current.length > 0, setItems, setNotice).then((taken) => { if (!taken) return; mentions.keep(picksOf(item.text, item.mentions ?? [])); onDraftChange(withTaken(draftRef.current, item.text)); restoreReply(item.replyTo); }); }} />}
      {schedule !== undefined && scheduling ? <ScheduleForm control={schedule} conversationId={conversationId} text={withoutEmptyItem(draft)} files={items} extra={{ ...(replyTo ? { replyTo: replyTo.messageId } : {}), mentions: items.length > 0 ? [] : mentions.ranges(withoutEmptyItem(draft)) }} held={schedule.items.length} onDone={() => { setScheduling(false); if (items.length > 0) setItems(itemsRef.current.filter((i) => !items.includes(i))); onDraftChange(""); mentions.reset(); if (replyTo) onCancelReply?.(); }} onCancel={() => { setScheduling(false); }} /> : null}
    <form className="om-composer" onSubmit={onSubmit}>
      {replyTo ? <ReplyChip copy={copy.reply} who={peerName ?? ""} outgoing={replyTo.outgoing} preview={replyTo.preview} busy={busy} onCancel={() => { onCancelReply?.(); }} /> : null}
      <StagedTray items={items} att={att} disabled={busy} onRemove={(id) => { setItems(itemsRef.current.filter((i) => i.id !== id)); }} onQuality={(full) => { setItems(withQuality(itemsRef.current, full)); }} />
      {single === null ? null : (
        <div className="om-once-switch">
          <label className="om-contact__calls">
            <input type="checkbox" role="switch" checked={once} disabled={busy} aria-describedby={onceHint} onChange={(e) => { setOnceAsked(e.target.checked); setNotice(null); }} />
            {" "}{att.viewOnce.toggle}
          </label>
          {once ? <span id={onceHint} className="om-once-switch__hint">{att.viewOnce.hint}</span> : null}
        </div>
      )}
      <RecordingBar recording={recording} elapsed={elapsed} att={att} onStop={() => { void stopVoice(); }} onDiscard={discardVoice} />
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
              <div className="om-location-live" role="group" aria-label={att.live.offer}>
                <p>{att.live.offer}</p>
                {([[900, att.live.for15Minutes], [3600, att.live.for1Hour], [28800, att.live.for8Hours]] as const).map(([seconds, label]) => (
                  <Button key={seconds} variant="secondary" disabled={busy} onClick={() => { void sendLocation(spot.fix, seconds); }}>{label}</Button>
                ))}
                <p className="om-location-confirm__point">{att.live.hint}</p>
              </div>
            </>
          )}
        </div>
      )}
      <LinkDraft link={link} copy={att.linkPreview} busy={busy} offer={items.length === 0} spellCheck={inputPrivacy.spellcheck} />
      {mentions.picker}
      <div className="om-composer__pill">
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
      </div>
      {notice === null ? null : <p className="om-composer__notice" role="alert">{notice}</p>}
    </form>
    {stickers !== undefined && stickersOpen ? <ExpressivePickerSheet services={services} surface={stickers} conversationId={conversationId} onClose={() => { setStickersOpen(false); }} /> : null}
    </>
  );
}
