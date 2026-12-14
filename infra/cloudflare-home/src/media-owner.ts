// SPDX-License-Identifier: AGPL-3.0-or-later
// Who may read and change the media setting past the free allowance (ADR-0304 rule 4, call review C-3). Kept apart from
// the Worker's runtime modules so it can be tested on its own.

/**
 * The one admission hash whose holder may read and change the media setting: `OM_MEDIA_OWNER` when set (it must be a
 * 64-character hex hash, else nobody), otherwise the only hash in `OM_ADMISSION` when there is exactly one. With several
 * admission hashes and no `OM_MEDIA_OWNER`, nobody may: a second admission secret given to someone else must never raise
 * the owner's paid limit.
 */
export function mediaOwnerHash(named: string | undefined, admission: readonly string[]): string | undefined {
  const owner = (named ?? "").trim().toLowerCase();
  if (owner !== "") return /^[0-9a-f]{64}$/.test(owner) ? owner : undefined;
  return admission.length === 1 ? admission[0] : undefined;
}
