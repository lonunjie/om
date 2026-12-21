// A calm bar when the connection to the service that carries messages is down. Nothing is lost (Core keeps everything queued and retries),
// so the words only say that. It appears after two checks in a row, so one slow answer never flashes it.
import { useEffect, useState } from "react";
import { beaconDownCopy } from "../copy/en";
import type { ConfiguredProvider } from "./provider";

const EVERY_MS = 5_000;

export function BeaconDown({ provider }: { readonly provider: ConfiguredProvider }) {
  const [down, setDown] = useState(false);
  useEffect(() => {
    const reach = (provider as { readonly reachability?: () => string } | null)?.reachability;
    if (provider === null || typeof reach !== "function") return;
    let misses = 0;
    const check = (): void => {
      misses = reach.call(provider) === "unreachable" ? misses + 1 : 0;
      setDown(misses >= 2);
    };
    const t = setInterval(check, EVERY_MS);
    return () => { clearInterval(t); setDown(false); };
  }, [provider]);
  return down ? <p role="status" className="om-notice-bar">{beaconDownCopy.waiting}</p> : null;
}
