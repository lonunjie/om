import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import { Loader } from "../shell/primitives/Loader";
import { Text } from "../shell/primitives/Text";
import type { OnboardingCopy } from "./copy";
import { OnboardingFrame } from "./OnboardingFrame";
import { StepHeading } from "./StepHeading";

/** The words of the invitee's join screen (ADR-0354). No vendor or infrastructure word appears here except in the info text, which says what the inviter's side can see. */
export interface JoinInviteCopy {
  /** `<name> invited you`; `name` is null when the link carried none. */
  readonly heading: (name: string | null) => string;
  readonly nameLabel: string;
  readonly namePlaceholder: string;
  readonly nameMissing: string;
  readonly nameTooLong: (max: number) => string;
  readonly join: string;
  readonly infoLabel: string;
  readonly info: readonly string[];
  /** Asked first (ADR-0377 decision 4): nothing exists yet, and someone who has OM already needs no second one. */
  readonly otherDevice: string;
  readonly useExisting: string;
  /** The loader's own lines while joining (honest and light). */
  readonly joiningLabel: string;
  readonly joiningLines: (name: string | null) => readonly string[];
  /** The inviter's side cannot take a new person right now. */
  readonly full: (name: string | null) => string;
  readonly normalSetup: string;
  readonly failed: string;
  readonly retry: string;
}

export type JoinResult = "joined" | "full" | "failed";

export interface JoinInviteProps {
  readonly copy: JoinInviteCopy;
  readonly frame: OnboardingCopy["frame"];
  readonly inviter: string | null;
  /** Makes the person's keys and mailbox on the inviter's side. `joined` leaves the page (the app restarts on it); anything else comes back here. */
  readonly onJoin: (name: string) => Promise<JoinResult>;
  /** Leaves the invite path for the ordinary setup page (the invite is still kept). */
  readonly onNormalSetup: () => void;
  /** "Already use OM on another device?": opens the page that takes that device's link. Omit where devices cannot be linked. */
  readonly onOtherDevice?: () => void;
  /** Under the card's own actions: a quiet offer from the host (the Google Play badge on Android). */
  readonly footer?: ReactNode;
}

const NAME_MAX = 64;

export function JoinInvite({ copy, frame, inviter, onJoin, onNormalSetup, onOtherDevice, footer }: JoinInviteProps) {
  const [name, setName] = useState("");
  const [shown, setShown] = useState(false);
  const [phase, setPhase] = useState<"form" | "joining" | "full" | "failed">("form");
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const infoId = useId();
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const trimmed = name.trim();
  const problem: "missing" | "too_long" | null = trimmed === "" ? "missing" : Array.from(trimmed).length > NAME_MAX ? "too_long" : null;

  const join = (): void => {
    if (problem !== null) { setShown(true); field.current?.focus(); return; }
    setPhase("joining");
    onJoin(trimmed).then((r) => { if (mounted.current && r !== "joined") setPhase(r); }, () => { if (mounted.current) setPhase("failed"); });
  };

  if (phase === "joining") return <Loader label={copy.joiningLabel} lines={copy.joiningLines(inviter)} everyMs={2600} />;
  if (phase === "full") {
    return (
      <OnboardingFrame copy={frame} stepKey="join-full">
        <section className="om-onb__step" aria-labelledby="om-join-full">
          <StepHeading id="om-join-full">{copy.full(inviter)}</StepHeading>
          <div className="om-onb__actions"><Button variant="quiet" onClick={onNormalSetup}>{copy.normalSetup}</Button></div>
        </section>
      </OnboardingFrame>
    );
  }
  return (
    <OnboardingFrame copy={frame} stepKey="join">
      <section className="om-onb__step" aria-labelledby="om-join-h">
        <StepHeading id="om-join-h">{copy.heading(inviter)}</StepHeading>
        {onOtherDevice === undefined ? null : (
          <div className="om-onb__ask">
            <Text as="p">{copy.otherDevice}</Text>
            <Button variant="quiet" onClick={onOtherDevice}>{copy.useExisting}</Button>
          </div>
        )}
        <label htmlFor="om-join-name" className="om-onb__sr">{copy.nameLabel}</label>
        <input
          id="om-join-name" ref={field} className="om-onb__input om-onb__input--text om-onb__input--name" type="text" enterKeyHint="go" value={name} maxLength={NAME_MAX * 2}
          placeholder={copy.namePlaceholder} autoComplete="nickname" autoCapitalize="words" spellCheck={false} aria-invalid={shown && problem !== null}
          onChange={(e) => { setName(e.target.value); }}
          onKeyDown={(e) => { if (e.key === "Enter") join(); }}
        />
        {shown && problem === "missing" ? <p role="alert" data-code="name_missing">{copy.nameMissing}</p> : null}
        {shown && problem === "too_long" ? <p role="alert" data-code="name_too_long">{copy.nameTooLong(NAME_MAX)}</p> : null}
        {phase === "failed" ? <p role="alert" data-code="join_failed">{copy.failed}</p> : null}
        <div className="om-onb__actions">
          <Button variant="primary" onClick={join}>{phase === "failed" ? copy.retry : copy.join}</Button>
          <IconButton label={copy.infoLabel} icon={<Icon name="info" />} aria-expanded={open} aria-controls={infoId} onClick={() => { setOpen((v) => !v); }} />
        </div>
        <div id={infoId} hidden={!open}>{copy.info.map((p) => <Text as="p" size="sm" key={p}>{p}</Text>)}</div>
        <div className="om-onb__actions">
          <Button variant="quiet" onClick={onNormalSetup}>{copy.normalSetup}</Button>
        </div>
        {footer}
      </section>
    </OnboardingFrame>
  );
}
