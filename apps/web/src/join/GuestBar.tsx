// The gentle "Finish setting up" bar for someone who chatted first on an inviter's delivery service (ADR-0354), and the same words in
// place of the writing box once sending waits. The one button is the ordinary sign-in setup; when it is done the host moves this
// install to the new service (homeSettings.ts) and the bar goes away.
import { CloudflareSignIn, type CloudflareSignInServices, type CloudflareSignInCopy } from "@om/ui";
import { guestCopy } from "../copy/en";

export interface GuestBarProps {
  readonly variant: "bar" | "composer";
  readonly signIn: CloudflareSignInServices | undefined;
  readonly copy: CloudflareSignInCopy;
  readonly onFinished: () => void;
}

export function GuestBar({ variant, signIn, copy, onFinished }: GuestBarProps) {
  return (
    <div className={`om-guest om-guest--${variant}`} role="region" aria-label={guestCopy.bar}>
      <p className="om-guest__text" role="status">{variant === "bar" ? guestCopy.bar : guestCopy.waits}</p>
      {signIn === undefined || signIn.isReturn() ? null : <CloudflareSignIn services={signIn} copy={copy} idPrefix="om-guest" onConnected={onFinished} />}
    </div>
  );
}
