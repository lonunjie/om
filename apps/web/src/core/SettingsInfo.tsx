// Two short, read-only parts of Settings (ADR-UIUX-0019 job 2). "What your Beacon can see" restates the metadata design
// (METADATA_THREAT_MODEL sections 2, 4 and 7) in plain words, with the beta line and no security claim. "Space used" reads this
// browser's own estimate; there is no separate store of downloaded files to clear (photos and files live inside their chats), so
// it offers no clear action rather than one that could remove messages.
import { useEffect, useState } from "react";
import { Text } from "@om/ui";
import { appStrings as t } from "../copy/en";

export function BeaconSees() {
  const c = t.beaconSees;
  return (
    <section className="om-lock" aria-labelledby="om-beacon-sees-h">
      <Text as="h2" size="lg" weight="bold" id="om-beacon-sees-h">{c.heading}</Text>
      <Text as="p">{c.cannot}</Text>
      <ul className="om-whatsnew">{c.sees.map((line) => <li key={line}>{line}</li>)}</ul>
      <Text as="p">{c.runner}</Text>
      <Text as="p" size="sm" role="note">{c.beta}</Text>
    </section>
  );
}

export const amount = (bytes: number): string => (bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1_000_000).toFixed(1)} MB`);

// Some browsers (and test DOMs) have no StorageManager although the types say there always is one.
const browserEstimate = async (): Promise<StorageEstimate | undefined> => { try { return await navigator.storage.estimate(); } catch { return undefined; } };
const browserPersisted = async (): Promise<boolean | undefined> => { try { return await navigator.storage.persisted(); } catch { return undefined; } };

export function StorageUsed({ estimate = browserEstimate, persisted = browserPersisted }: {
  readonly estimate?: () => Promise<StorageEstimate | undefined>;
  readonly persisted?: () => Promise<boolean | undefined>;
}) {
  const c = t.storageUsed;
  const [used, setUsed] = useState<number | null | undefined>(undefined);
  const [kept, setKept] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    let live = true;
    estimate().then((e) => { if (live) setUsed(typeof e?.usage === "number" ? e.usage : null); }, () => { if (live) setUsed(null); });
    persisted().then((p) => { if (live) setKept(p); }, () => undefined);
    return () => { live = false; };
  }, [estimate, persisted]);
  return (
    <section className="om-lock" aria-labelledby="om-storage-used-h">
      <Text as="h2" size="lg" weight="bold" id="om-storage-used-h">{c.heading}</Text>
      {used === undefined ? null : <Text as="p" role="status">{used === null ? c.unknown : c.used(amount(used))}</Text>}
      <Text as="p" size="sm" tone="secondary">{c.where}</Text>
      <Text as="p" size="sm">{c.kept}</Text>
      {kept === false ? <Text as="p" size="sm" role="note">{c.mayClear}</Text> : null}
    </section>
  );
}
