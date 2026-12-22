// SPDX-License-Identifier: MPL-2.0
// Shown in the browser when a sign-in begun in the Android app came back here (ADR-0364).
import { Text } from "@om/ui";
import { appReturnCopy as c } from "../copy/en";

export function AppReturnScreen({ href }: { readonly href: string }) {
  return (
    <main className="om-page om-stack">
      <Text as="h1" size="xl" weight="bold">{c.title}</Text>
      <Text as="p">{c.body}</Text>
      <p><a className="om-appreturn" href={href}>{c.open}</a></p>
    </main>
  );
}
