// SPDX-License-Identifier: MPL-2.0
// ADR-0475: what this identity's privacy level allows an outside GIF service.
import { useEffect } from "react";
import type { PrivacyPolicyLevel } from "@om/platform-api";
import { useLiveQuery } from "../devices/operation";
import type { ConversationServices } from "../conversations/services";
import type { GifSource } from "./gif";

export type GifLevel = "recommended" | "hardened" | "maximum";

/** A mix of settings is held to the stricter notice; a level that cannot be read is treated as Maximum. */
export const gifLevel = (level: PrivacyPolicyLevel | undefined): GifLevel =>
  level === "recommended" ? "recommended" : level === "hardened" || level === "custom" ? "hardened" : "maximum";

/** The level, or null while it loads. At Maximum the service is also switched off. */
export function useGifLevel(services: ConversationServices, gifs: GifSource | undefined): GifLevel | null {
  const live = useLiveQuery(services, { kind: "GetPrivacyLevel", ctx: services.ctx }, "privacy-level");
  const level = live.status === "loading" ? null : gifLevel(live.status === "failed" ? undefined : live.value.value);
  const profile = services.ctx.profileId;
  useEffect(() => {
    if (level === "maximum" && gifs?.enabled(profile) === true) gifs.setEnabled(profile, false);
  }, [level, gifs, profile]);
  return level;
}
