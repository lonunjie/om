// SPDX-License-Identifier: MPL-2.0
// Shown in the browser when a sign-in begun in the Android app came back here (ADR-0364).
import { useEffect } from "react";
import { Text } from "@om/ui";
import { appReturnCopy as c } from "../copy/en";

const go = (url: string): void => { window.location.assign(url); };

export function AppReturnScreen({ href, open = go }: { readonly href: string; readonly open?: (url: string) => void }) {
  // Try to go back without a tap. A browser may refuse that, so the button stays.
  useEffect(() => { if (href.startsWith("intent:")) open(href); }, [href, open]);
  return (
    <main className="om-page om-appreturn">
      <Text as="h1" size="xl" weight="bold">{c.title}</Text>
      <a className="om-button om-appreturn__open" data-variant="primary" href={href}>{c.open}</a>
    </main>
  );
}
