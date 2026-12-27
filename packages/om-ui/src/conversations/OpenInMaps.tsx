// SPDX-License-Identifier: MPL-2.0
import type { ConversationServices } from "./services";

/** Hands a shared point to the phone's maps app, only when tapped: OM draws no map and fetches nothing (ADR-0405). */
export function OpenInMaps({ services, latE7, lonE7, label }: {
  readonly services: Pick<ConversationServices, "mapHref">; readonly latE7: number; readonly lonE7: number; readonly label: string;
}) {
  const href = services.mapHref?.(latE7, lonE7);
  if (href === undefined) return null;
  // A `geo:` or `maps:` address goes straight to the maps app and leaves OM where it is.
  return <a className="om-loc__open" href={href} rel="noopener noreferrer">{label}</a>;
}
