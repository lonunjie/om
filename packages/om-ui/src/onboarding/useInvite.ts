// The invite one person makes and hands on: creating it, whether its first user is added by itself (ADR-0361), sharing or
// copying its link, and accepting another person's. Shared by the invite step (`InviteFirst`) and the QR code screen.
import { useEffect, useRef, useState } from "react";
import { canonicalInviteLink, parseInviteLink } from "@om/platform-api";
import type { InviteView, OperationId } from "@om/platform-api";
import { resolveIntent, settledOutcome } from "../conversations/services";
import type { ConversationServices } from "../conversations/services";
import { useToast } from "../shell/layout/Toast";
import { useReturnAfterBusy } from "../shell/primitives/focus";
import type { OnboardingCopy } from "./copy";
import type { OnboardingPlatform } from "./platform";

export interface InviteSeed {
  /** The invite already made on the screen that opened this one, so one visit hands out one link. */
  readonly invite: InviteView | null;
  readonly autoAdd: boolean;
}

export interface UseInviteOptions {
  readonly services: ConversationServices;
  readonly platform: OnboardingPlatform;
  readonly copy: OnboardingCopy["invite"];
  readonly scanQr?: (() => Promise<string | null>) | undefined;
  /** Offered each scanned code first; true means the caller has taken it (it is not an invitation). */
  readonly otherCode?: ((payload: string) => boolean) | undefined;
  /** The form of the invite a person sends (Core's own `om:` link is not something a phone camera or a chat app opens). */
  readonly shareLink?: ((coreLink: string) => string) | undefined;
  readonly onAccepted: () => void;
  /** Bound on waiting for the provider before the step shows the honest "queued" state (default 15 s). */
  readonly settleTimeoutMs?: number | undefined;
  readonly seed?: InviteSeed | undefined;
  /** Text to start the "have an invite" field with (a link typed into the Omnibar). */
  readonly initialLink?: string | undefined;
}

/** How long an unconfirmed invite is watched in the background (the bounded wait only decides what the step says). */
const LONG_WAIT_MS = 2 ** 31 - 1;

export function useInvite({ services, platform, copy, scanQr, otherCode, shareLink, onAccepted, settleTimeoutMs, seed, initialLink }: UseInviteOptions) {
  const [invite, setInvite] = useState<InviteView | null>(seed?.invite ?? null);
  const [status, setStatus] = useState<{ readonly kind: "status" | "alert" | "done"; readonly text: string } | null>(null);
  const [pasted, setPasted] = useState(initialLink ?? "");
  // On for each new invite: the person inviting has already chosen who to send it to (ADR-0361).
  const [autoAdd, setAutoAdd] = useState(seed?.autoAdd ?? true);
  const autoAddRef = useRef(seed?.autoAdd ?? true);
  const [busy, setBusy] = useState(false);
  // One way out, the one this device has (operator, 2026-12-27): the share sheet, which can copy too; else Copy. Copy also
  // appears when sharing fails.
  const [shareFailedOnce, setShareFailedOnce] = useState(false);
  // The link is private and long: it is only written out when it could not be copied, so it can be selected by hand.
  const [showLink, setShowLink] = useState(false);
  const mounted = useRef(true);
  const inviteRef = useRef<InviteView | null>(seed?.invite ?? null);
  /** An invite the provider has not confirmed yet (a slow Home): later clicks wait on it instead of creating another. */
  const pendingInvite = useRef<OperationId | null>(null);
  const abort = useRef(new AbortController());
  // Leaving the step ends any wait for the provider and drops its observer.
  useEffect(() => {
    mounted.current = true;
    abort.current = new AbortController();
    const mine = abort.current;
    return () => { mounted.current = false; mine.abort(); };
  }, []);
  const settle = (id: Parameters<typeof settledOutcome>[1]) => settledOutcome(services, id, { signal: abort.current.signal, ...(settleTimeoutMs !== undefined ? { timeoutMs: settleTimeoutMs } : {}) });
  const toast = useToast();
  const say = (kind: "status" | "alert" | "done", text: string): void => {
    if (!mounted.current) return;
    if (kind === "done" && toast !== null) { setStatus(null); toast.show(text); return; } // a confirmation is a toast when the app has one
    setStatus({ kind, text });
  };
  // A confirmation is a green tick that fades by itself; it is not text to read or dismiss.
  useEffect(() => {
    if (status?.kind !== "done") return;
    const t = setTimeout(() => { setStatus(null); }, 2600);
    return () => { clearTimeout(t); };
  }, [status]);

  /** Keeps watching an unconfirmed invite after the bounded wait, so the link appears when the Home finally answers. */
  function keepWatching(operationId: OperationId): void {
    const have = (): boolean => inviteRef.current !== null || !mounted.current; // re-read after every await
    void settledOutcome(services, operationId, { signal: abort.current.signal, timeoutMs: LONG_WAIT_MS }).then(async (o) => {
      if (o.kind !== "Committed" || have()) return;
      const view = await services.client.query({ kind: "GetInvite", ctx: services.ctx, operationId });
      if (!view || have()) return;
      inviteRef.current = view;
      pendingInvite.current = null;
      if (autoAddRef.current) await setAutoAccept(view, true);
      setInvite(view);
      setStatus(null);
    }, () => undefined);
  }

  /** Tells Core what this invite does with its first user. Failing to turn it on only means OM asks, as before. */
  async function setAutoAccept(view: InviteView, enabled: boolean): Promise<boolean> {
    try {
      const r = resolveIntent(services, "set-invite-auto-accept", { inviteOperationId: view.operationId, enabled });
      if (r.status !== "intent") throw new Error("blocked");
      await services.client.dispatch(r.intent);
      return true;
    } catch {
      if (!enabled) say("alert", copy.failed);
      return false;
    }
  }

  async function changeAutoAdd(on: boolean): Promise<boolean> {
    setAutoAdd(on);
    autoAddRef.current = on;
    return inviteRef.current === null ? true : setAutoAccept(inviteRef.current, on);
  }

  async function ensureInvite(): Promise<InviteView | null> {
    if (inviteRef.current) return inviteRef.current;
    try {
      let operationId = pendingInvite.current;
      if (operationId === null) {
        const r = resolveIntent(services, "create-invite", {});
        if (r.status !== "intent") throw new Error("blocked");
        operationId = (await services.client.dispatch(r.intent)).operationId;
      }
      const outcome = await settle(operationId);
      if (outcome.kind === "PendingNetwork" || outcome.kind === "PendingReconciliation") {
        // No provider yet, or a slow one: the invite is queued on this device, not usable to share. Later clicks wait on
        // this same operation, and the link shows up by itself if the provider confirms it.
        if (pendingInvite.current === null) keepWatching(operationId);
        pendingInvite.current = operationId;
        say("status", copy.queued);
        return null;
      }
      pendingInvite.current = null;
      if (outcome.kind !== "Committed") throw new Error("not committed");
      const view = await services.client.query({ kind: "GetInvite", ctx: services.ctx, operationId });
      if (!view) throw new Error("missing");
      inviteRef.current = view;
      if (autoAddRef.current) await setAutoAccept(view, true);
      if (mounted.current) setInvite(view);
      return view;
    } catch {
      say("alert", copy.failed);
      return null;
    }
  }

  async function acceptLink(text: string): Promise<void> {
    const parsed = parseInviteLink(text);
    if (!parsed.ok) { say("alert", copy.parseError[parsed.reason]); return; }
    setBusy(true);
    try {
      const r = resolveIntent(services, "accept-invitation", { link: canonicalInviteLink(parsed.token) });
      if (r.status !== "intent") throw new Error("blocked");
      const handle = await services.client.dispatch(r.intent);
      const outcome = await settle(handle.operationId);
      if (!mounted.current) return;
      if (outcome.kind === "Committed") onAccepted();
      else if (outcome.kind === "PendingNetwork" || outcome.kind === "PendingReconciliation") say("status", copy.queued);
      else say("alert", outcome.kind === "Rejected" ? copy.rejected[outcome.reason] : copy.failed);
    } catch {
      say("alert", copy.failed);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function share(): Promise<void> {
    setBusy(true);
    try {
      const view = await ensureInvite();
      if (!view) return;
      const cap = platform.share();
      if (cap.state === "unavailable") { await copyLink(view, copy.sharedByCopy); return; } // no share sheet here: the link is copied
      const res = await cap.api.share({ title: copy.shareTitle, text: copy.shareText, url: linkOf(view) });
      if (res === "failed") { setShareFailedOnce(true); say("alert", copy.shareFailed); }
    } catch {
      setShareFailedOnce(true);
      say("alert", copy.shareFailed);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const linkOf = (view: InviteView): string => (shareLink ? shareLink(view.link) : view.link);

  /** Copy goes through the Action Registry like every platform capability; the invite link is not secret, so it is not marked sensitive. */
  async function copyLink(view: InviteView | null, done: string): Promise<void> {
    const clipboard = platform.clipboard();
    if (!view) return;
    const r = services.registry.resolve({ actionId: "copy-text", params: { sensitive: false }, ctx: services.ctx, origin: "direct" });
    const failed = (): void => { if (mounted.current) setShowLink(true); say("alert", copy.copyFailed); };
    if (clipboard.state === "unavailable" || r.status !== "platform" || r.request.capability !== "Clipboard") { failed(); return; }
    try {
      const res = await clipboard.api.write(linkOf(view), { sensitive: false });
      if (res === "written") { if (mounted.current) setShowLink(false); say("done", done); } else failed();
    } catch { failed(); }
  }

  async function copyClick(): Promise<void> {
    setBusy(true);
    try { await copyLink(await ensureInvite(), copy.copied); } finally { if (mounted.current) setBusy(false); }
  }

  // The camera permission is requested here, from the click, never on mount.
  async function scan(): Promise<void> {
    const cam = platform.camera();
    if (cam.state === "unavailable" || !scanQr) return;
    setBusy(true);
    try {
      if ((await cam.api.requestAccess()) !== "granted") { say("alert", copy.scanDenied); return; }
      const payload = await scanQr();
      if (payload === null) { say("status", copy.scanNothing); return; }
      if (otherCode?.(payload) === true) return;
      await acceptLink(payload);
    } catch {
      say("alert", copy.failed);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  // The pressed button switches itself off while it works, and so do the others: come back to it afterwards.
  const remember = useReturnAfterBusy(busy);
  const run = (fn: () => Promise<unknown>) => (): void => { remember(); void fn(); };

  return {
    invite, status, busy, setBusy, say, run, pasted, setPasted, autoAdd, changeAutoAdd, shareFailedOnce, showLink,
    linkOf, ensureInvite, acceptLink, share, copyClick, scan,
  };
}
