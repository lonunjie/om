// "My QR code" as a screen of its own: the code, a way to hand it on (share or save the picture, share or copy the link) and the
// scanner for the other person's code. The invite logic is the invite step's own (`useInvite`).
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { OmMark } from "../shell/primitives/OmMark";
import { Text } from "../shell/primitives/Text";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";
import { useInvite, type InviteSeed, type UseInviteOptions } from "./useInvite";

export interface QrImageActions {
  /** Hands the picture to the share sheet. "unavailable" where this device cannot share a picture. */
  readonly share?: (() => Promise<"shared" | "cancelled" | "failed">) | undefined;
  readonly save: () => Promise<boolean>;
}

export interface QrScreenProps extends Omit<UseInviteOptions, "initialLink" | "seed"> {
  readonly seed?: InviteSeed | undefined;
  /** Draws the code card for a link; the host keeps hold of it to make the picture. */
  readonly renderCard: (link: string, expiresAt: number) => ReactNode;
  readonly image: QrImageActions;
}

export function QrScreen({ renderCard, image, ...options }: QrScreenProps) {
  const { copy, platform, scanQr } = options;
  const { invite, status, busy, say, run, autoAdd, changeAutoAdd, shareFailedOnce, showLink, linkOf, ensureInvite, share: sendLink, copyClick, scan } = useInvite(options);
  // Opening this screen asks for the code, so it is made at once: nothing to press first.
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (asked) return;
    setAsked(true);
    void ensureInvite();
  });
  const link = invite === null ? null : linkOf(invite);
  const canCamera = scanQr !== undefined && platform.camera().state !== "unavailable";
  // One way out for the link, the one this device has (ADR-UIUX-0023 rule 5): the share sheet, else Copy.
  const canSendLink = platform.share().state !== "unavailable";

  // A picture can travel further than the person meant (a post, a printout), so before it leaves, the first scan asks for
  // their yes again (ADR-0361 adds the first person by itself; ADR-UIUX-0024). The switch shows the change.
  async function withAskFirst(then: () => Promise<void>): Promise<void> {
    if (autoAdd) {
      if (!(await changeAutoAdd(false))) return;
      say("status", copy.qrScreen.askFirst);
    }
    await then();
  }
  const save = (): Promise<void> => withAskFirst(async () => { if (!(await image.save())) say("alert", copy.qrScreen.imageFailed); });
  const share = image.share;
  const shareImage = (): Promise<void> => withAskFirst(async () => {
    if (share === undefined) return;
    if ((await share()) === "failed") say("alert", copy.shareFailed);
  });

  return (
    <section className="om-qrscreen" aria-labelledby="om-qrscreen-h">
      <Text as="h1" size="xl" weight="bold" id="om-qrscreen-h">{copy.qrScreen.title}</Text>
      {invite !== null && link !== null ? (
        <figure className="om-onb__qr" aria-label={copy.qrLabel} data-invite-link={link}>{renderCard(link, invite.expiresAt)}</figure>
      ) : (
        <div className="om-qrscreen__wait">{status === null ? <><OmMark live size="4rem" /><VisuallyHidden>{copy.qrScreen.making}</VisuallyHidden></> : null}</div>
      )}
      {status?.kind === "done" ? (
        <p className="om-onb__done" role="status"><span className="om-onb__done-mark" aria-hidden="true"><Icon name="check" size={20} /></span><VisuallyHidden>{status.text}</VisuallyHidden></p>
      ) : status ? <p className="om-onb__status" role={status.kind === "alert" ? "alert" : "status"}>{status.text}</p> : null}
      {showLink && link !== null ? <code className="om-onb__link" aria-label={copy.linkLabel} translate="no">{link}</code> : null}
      <div className="om-onb__actions">
        {share !== undefined ? <Button variant="primary" disabled={busy || invite === null} onClick={run(shareImage)}><Icon name="share" size={20} />{copy.qrScreen.share}</Button> : null}
        <Button variant={share === undefined ? "primary" : "secondary"} disabled={busy || invite === null} onClick={run(save)}><Icon name="download" size={20} />{copy.qrScreen.save}</Button>
        {canSendLink ? <Button variant="quiet" disabled={busy || invite === null} onClick={run(sendLink)}><Icon name="link" size={20} />{copy.share}</Button> : null}
        {!canSendLink || shareFailedOnce ? <Button variant="quiet" disabled={busy || invite === null} onClick={run(copyClick)}><Icon name="link" size={20} />{copy.copyLink}</Button> : null}
        {canCamera ? <Button variant="quiet" disabled={busy} onClick={run(scan)}><Icon name="scan" size={20} />{copy.scan}</Button> : null}
        {status?.kind === "status" && invite === null ? <Button variant="quiet" disabled={busy} onClick={run(ensureInvite)}>{copy.qrScreen.retry}</Button> : null}
      </div>
      <label className="om-onb__auto">
        <input type="checkbox" role="switch" checked={autoAdd} onChange={(e) => { void changeAutoAdd(e.target.checked); }} />
        <span><span className="om-onb__auto-label">{copy.autoAdd}</span><span className="om-onb__auto-hint">{copy.autoAddHint}</span></span>
      </label>
    </section>
  );
}
