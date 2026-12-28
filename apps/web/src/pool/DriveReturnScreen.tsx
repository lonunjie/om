// SPDX-License-Identifier: MPL-2.0
// The separate window after a Google sign-in (ADR-0428): it closes by itself where the browser lets it.
import { Text } from "@om/ui";
import { storagePoolCopy as c } from "../copy/en";

export function DriveReturnScreen() {
  return (
    <main className="om-page om-stack">
      <Text as="p">{c.drive.returned}</Text>
    </main>
  );
}
