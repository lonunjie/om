// SPDX-License-Identifier: MPL-2.0
// What a tester sees instead of setup (ADR-0461): the wait while the two accounts are made, the ended state, and a link that cannot be used.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, OnboardingFrame, Text } from "@om/ui";
import { onboardingCopy, testerCopy as c } from "../copy/en";

export function TesterFrame({ heading, body, action, onAction, other, onOther, busy = false }: { readonly heading: string; readonly body?: string; readonly action?: string; readonly onAction?: () => void; readonly other?: string; readonly onOther?: () => void; readonly busy?: boolean }) {
  return (
    <OnboardingFrame copy={onboardingCopy.frame} stepKey={heading}>
      <section className="om-onb__step" aria-labelledby="om-tester-h">
        <h1 id="om-tester-h" className="om-onb__heading">{heading}</h1>
        {body === undefined ? null : <Text as="p">{body}</Text>}
        {busy ? <div className="om-onb__waiting" role="status"><span className="om-onb__spinner" aria-hidden="true" /></div> : null}
        {action === undefined ? null : (
          <div className="om-onb__actions">
            <Button variant="primary" onClick={onAction}>{action}</Button>
            {other === undefined ? null : <Button variant="quiet" onClick={onOther}>{other}</Button>}
          </div>
        )}
      </section>
    </OnboardingFrame>
  );
}

/** Runs `work` once, showing the wait; a failure offers it again. */
export function TesterWait({ work }: { readonly work: () => Promise<void> }) {
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const run = useCallback((): void => {
    if (running.current) return;
    running.current = true;
    setFailed(false);
    work().then(() => { running.current = false; }, () => { running.current = false; setFailed(true); });
  }, [work]);
  useEffect(run, []);
  return failed
    ? <TesterFrame heading={c.failed.heading} body={c.failed.body} action={c.failed.action} onAction={run} />
    : <TesterFrame heading={c.making.heading} body={c.making.body} busy />;
}
