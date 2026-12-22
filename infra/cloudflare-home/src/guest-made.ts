// SPDX-License-Identifier: AGPL-3.0-or-later
// R-266 for what a guest makes besides queues (key pools, descriptors, introduction services): who wrote the resource last, and when it
// closes. Kept in the object's own `meta` table, so the guest registry says only "this guest's place ended" (queue.ts does the same).
import { GUEST_LIMITS } from "./limits";
import { getMeta, metaNumber, metaString, run, setMeta } from "./sql";
import { nowSeconds } from "./util";

/** An authorised write by a live guest (its id) or by the owner (""). A new writer takes the resource over, so an earlier guest's end no longer applies. */
export function noteMaker(sql: SqlStorage, maker: string): void {
  if (getMeta(sql, "maker") === maker) return;
  setMeta(sql, "maker", maker);
  run(sql, "DELETE FROM meta WHERE k = 'closes_at'");
}

/**
 * The registry says `guestId`'s place ended at `endedAt`. True when this resource now has a closing time. A resource the owner or another
 * guest wrote since is left alone; one with no recorded writer was made by an older version, so the registry's record is all there is.
 */
export function noteEnding(sql: SqlStorage, endedAt: number, guestId: string): boolean {
  if (metaString(sql, "owner") === undefined) return false; // the guest was admitted for it but never made it
  const maker = metaString(sql, "maker");
  if (maker !== undefined && maker !== guestId) return false;
  const at = endedAt + GUEST_LIMITS.closureFloorSeconds;
  const known = closesAt(sql);
  setMeta(sql, "closes_at", known === undefined ? at : Math.min(known, at));
  return true;
}

export function closesAt(sql: SqlStorage): number | undefined {
  const at = metaNumber(sql, "closes_at", -1);
  return at < 0 ? undefined : at;
}

export function closed(sql: SqlStorage): boolean {
  const at = closesAt(sql);
  return at !== undefined && nowSeconds() >= at;
}
