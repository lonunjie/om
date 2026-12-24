// The gentle "Finish setting up" bar for someone who chatted first on an inviter's delivery service (ADR-0354), and the same words in
// place of the writing box once sending waits. The one button is the ordinary sign-in setup; when it is done the host moves this
// install to the new service (homeSettings.ts) and the bar goes away.
import { BeaconExplainer, CloudflareSignIn, type CloudflareSignInServices, type CloudflareSignInCopy } from "@om/ui";
import { beaconExplainerCopy, guestCopy, useExistingCopy } from "../copy/en";

export interface GuestBarProps {
  readonly variant: "bar" | "composer";
  readonly signIn: CloudflareSignInServices | undefined;
  readonly copy: CloudflareSignInCopy;
  readonly onFinished: () => void;
  /** "Use my existing OM instead" (ADR-0377 decision 4). */
  readonly onUseExisting?: () => void;
  /** When the inviter's service said this guest place ends (unix seconds, R-266); the bar then says by when to finish. */
  readonly closesAt?: number;
  /** The clock (ms), for whether that day has passed. */
  readonly now?: number;
}

/** The day a guest place ends, in the person's own words for dates. */
export const closingDay = (closesAt: number, locale?: string): string =>
  new Date(closesAt * 1000).toLocaleDateString(locale, { month: "long", day: "numeric" });

/** What the bar says: the closing notice when there is one, otherwise the gentle bar or, in place of the writing box, that sending waits. */
export function guestBarText(variant: "bar" | "composer", closesAt: number | undefined, now: number): readonly string[] {
  if (closesAt === undefined) return [variant === "bar" ? guestCopy.bar : guestCopy.waits];
  if (now >= closesAt * 1000) return [guestCopy.closed];
  const closing = guestCopy.closing(closingDay(closesAt));
  return variant === "bar" ? [closing] : [guestCopy.waits, closing];
}

export function GuestBar({ variant, signIn, copy, onFinished, onUseExisting, closesAt, now }: GuestBarProps) {
  const lines = guestBarText(variant, closesAt, now ?? Date.now());
  return (
    <div className={`om-guest om-guest--${variant}`} role="region" aria-label={guestCopy.bar}>
      {lines.map((line) => <p key={line} className="om-guest__text" role="status">{line}</p>)}
      {signIn === undefined || signIn.isReturn() ? null : (
        <>
          <BeaconExplainer copy={beaconExplainerCopy} />
          <CloudflareSignIn services={signIn} copy={copy} idPrefix="om-guest" onConnected={onFinished} {...(onUseExisting === undefined ? {} : { onUseExisting })} />
          {onUseExisting === undefined ? null : <button type="button" className="om-onb__others-toggle" onClick={onUseExisting}>{useExistingCopy.ask}</button>}
        </>
      )}
    </div>
  );
}
