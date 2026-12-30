// SPDX-License-Identifier: MPL-2.0
// In the Android app "save file" goes to the system file saver (ADR-0364); in a browser this answers nothing and the callers
// keep the browser download.
import { createWebPlatform, type SaveFileOutcome } from "@om/web-platform";

type Saver = (file: { readonly name: string; readonly bytes: Uint8Array | readonly Uint8Array[] }) => Promise<SaveFileOutcome>;

let found: { readonly save: Saver | undefined } | undefined;
export function hostFileSaver(): Saver | undefined {
  if (found === undefined) {
    const files = createWebPlatform().files();
    found = { save: files.state === "unavailable" ? undefined : (files.api as { readonly save?: Saver }).save };
  }
  return found.save;
}
