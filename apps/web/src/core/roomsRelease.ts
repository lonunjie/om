// SPDX-License-Identifier: MPL-2.0
// Rooms (groups) stay out of signed releases until their pre-release items pass (ADR-0177 point 2, ADR-0301).
// Dev, harness, e2e and plain production builds keep them, so engineering and the groups end-to-end runs are unchanged.
// The groups module itself still ships in every build (ADR-0187); a signed release only offers no way into it.
declare const __OM_RELEASE_BUILD__: boolean | undefined;

/** Flip to true, by a reviewed change with its ADR, when Rooms may reach people. */
export const ROOMS_IN_RELEASE = false;

/** Whether a build offers Rooms: every build that is not a signed release, and a signed release once ROOMS_IN_RELEASE is set. */
export const roomsOffered = (releaseBuild: boolean, inRelease: boolean = ROOMS_IN_RELEASE): boolean => !releaseBuild || inRelease;

export const ROOMS_OFFERED = roomsOffered(typeof __OM_RELEASE_BUILD__ === "boolean" ? __OM_RELEASE_BUILD__ : false);
