import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ConversationServices } from "../conversations/services";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { Text } from "../shell/primitives/Text";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";
import type { InviteUnavailableCode, OnboardingCopy } from "./copy";
import type { OnboardingPlatform } from "./platform";
import { StepHeading } from "./StepHeading";
import { useInvite, type InviteSeed } from "./useInvite";

export interface InviteFirstProps {
  readonly services: ConversationServices;
  readonly platform: OnboardingPlatform;
  readonly copy: OnboardingCopy["invite"];
  /** QR encode/decode libraries are not bundled: without these slots the QR controls are hidden, not broken. */
  readonly renderQr?: (payload: string) => ReactNode;
  readonly scanQr?: () => Promise<string | null>;
  /** Offered each scanned code first; true means the caller has taken it (it is not an invitation). */
  readonly otherCode?: (payload: string) => boolean;
  /** The form of the invite a person sends (Core's own `om:` link is not something a phone camera or a chat app opens). */
  readonly shareLink?: (coreLink: string) => string;
  readonly onAccepted: () => void;
  /** Omit where the step is not skippable because it is the screen itself (the empty Chats list). */
  readonly onSkip?: () => void;
  /** Bound on waiting for the provider before the step shows the honest "queued" state (default 15 s). */
  readonly settleTimeoutMs?: number;
  /** Which choice takes focus first when this opens inside a sheet (a result chosen in the Omnibar). Default: share. */
  readonly focusChoice?: "share" | "scan" | "qr";
  /** Text to start the "have an invite" field with (a link typed into the Omnibar). */
  readonly initialLink?: string;
  /** Where "Show my QR" opens the code's own screen (handed the invite already made here). Without it the code shows in place. */
  readonly onShowQr?: (seed: InviteSeed) => void;
}

export function InviteFirst({ services, platform, copy, renderQr, scanQr, otherCode, shareLink, onAccepted, onSkip, onShowQr, settleTimeoutMs, focusChoice = "share", initialLink }: InviteFirstProps) {
  const { invite, status, busy, setBusy, run, pasted, setPasted, autoAdd, changeAutoAdd, shareFailedOnce, showLink, linkOf, ensureInvite, acceptLink, share, copyClick, scan } =
    useInvite({ services, platform, copy, scanQr, otherCode, shareLink, onAccepted, settleTimeoutMs, initialLink });
  const [showQr, setShowQr] = useState(false);
  const figure = useRef<HTMLElement>(null);
  // The code appears where the person can see it, not below the edge of the screen.
  useEffect(() => {
    const el = figure.current;
    if (showQr && el !== null && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [showQr, invite]);

  async function qr(): Promise<void> {
    if (onShowQr !== undefined) { onShowQr({ invite, autoAdd }); return; }
    setBusy(true);
    try { if (await ensureInvite()) setShowQr(true); } finally { setBusy(false); }
  }

  const hidden: InviteUnavailableCode[] = [];
  if (!renderQr) hidden.push("qr_renderer_missing");
  if (!scanQr) hidden.push("scan_slot_missing");
  else if (platform.camera().state === "unavailable") hidden.push("camera_unavailable");
  const canShare = platform.share().state !== "unavailable";

  return (
    <section className="om-onb__step" aria-labelledby="om-onb-invite-h">
      <StepHeading id="om-onb-invite-h">{copy.heading}</StepHeading>
      {copy.body ? <Text as="p">{copy.body}</Text> : null}
      <div className="om-onb__actions" role="group" aria-label={copy.heading} data-hidden-actions={hidden.join(" ")}>
        {canShare ? <Button variant="primary" disabled={busy} data-sheet-initial={focusChoice === "share" ? "" : undefined} onClick={run(share)}><Icon name="share" size={20} />{copy.share}</Button>
          : <Button variant="primary" disabled={busy} data-sheet-initial={focusChoice === "share" ? "" : undefined} onClick={run(copyClick)}><Icon name="link" size={20} />{copy.copyLink}</Button>}
        {scanQr && !hidden.includes("camera_unavailable") ? <Button disabled={busy} data-sheet-initial={focusChoice === "scan" ? "" : undefined} onClick={run(scan)}><Icon name="scan" size={20} />{copy.scan}</Button> : null}
        {renderQr ? <Button disabled={busy} data-sheet-initial={focusChoice === "qr" ? "" : undefined} onClick={run(qr)}><Icon name="qr" size={20} />{copy.showQr}</Button> : null}
        {canShare && shareFailedOnce ? <Button variant="quiet" disabled={busy} onClick={run(copyClick)}><Icon name="link" size={20} />{copy.copyLink}</Button> : null}
      </div>
      <label className="om-onb__auto">
        <input type="checkbox" role="switch" checked={autoAdd} onChange={(e) => { void changeAutoAdd(e.target.checked); }} />
        <span><span className="om-onb__auto-label">{copy.autoAdd}</span><span className="om-onb__auto-hint">{copy.autoAddHint}</span></span>
      </label>
      {status?.kind === "done" ? (
        <p className="om-onb__done" role="status"><span className="om-onb__done-mark" aria-hidden="true"><Icon name="check" size={20} /></span><VisuallyHidden>{status.text}</VisuallyHidden></p>
      ) : status ? <p className="om-onb__status" role={status.kind === "alert" ? "alert" : "status"}>{status.text}</p> : null}
      {invite ? (
        <div className="om-onb__invite">
          {showLink ? (
            <>
              <Text as="p" size="sm" weight="bold" id="om-onb-invite-link-l">{copy.linkLabel}</Text>
              <code className="om-onb__link" aria-labelledby="om-onb-invite-link-l" translate="no">{linkOf(invite)}</code>
            </>
          ) : null}
          <Text as="p" size="sm" tone="secondary">{copy.expires(invite.expiresAt)}</Text>
          {showQr && renderQr ? <figure ref={figure} className="om-onb__qr" aria-label={copy.qrLabel}>{renderQr(linkOf(invite))}</figure> : null}
        </div>
      ) : null}
      <details className="om-onb__more" open={initialLink !== undefined && initialLink !== "" ? true : undefined}>
      <summary>{copy.haveInvite}</summary>
      <form className="om-onb__accept" aria-label={copy.acceptHeading} onSubmit={(e) => { e.preventDefault(); void acceptLink(pasted); }}>
        <label className="om-onb__field">
          <span>{copy.acceptLabel}</span>
          <input
            type="text" className="om-onb__input" value={pasted} inputMode="url"
            autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
            onChange={(e) => { setPasted(e.target.value); }}
          />
        </label>
        <Button type="submit" disabled={busy}>{copy.accept}</Button>
      </form>
      </details>
      {onSkip ? <div className="om-onb__actions"><Button variant="quiet" disabled={busy} onClick={onSkip}>{copy.skip}</Button></div> : null}
    </section>
  );
}
