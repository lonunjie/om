// SPDX-License-Identifier: MPL-2.0
// The owner's choice past the free media allowance (ADR-0304 rule 4), read and saved at the owner's own Home with the
// admission secret this device holds for it. A device without that secret (not the one that set the Home up, or a
// build-default Home) never asks: the choice belongs to whoever runs the Home and pays for it.
import { MEDIA_SETTINGS_PATH, mediaSettingsBody, parseMediaSettingsState, type MediaSettings, type MediaSettingsState } from "@om/home-wire";
import { exchange, type HttpOptions } from "./http";

/** `unavailable`: no admission secret here, or this Home has no media allowance to choose about (`not_found`). `failed`: anything else. */
export type MediaSettingsResult = { readonly kind: "ok"; readonly state: MediaSettingsState } | { readonly kind: "unavailable" } | { readonly kind: "failed" };

export interface MediaSettingsClient {
  read(): Promise<MediaSettingsResult>;
  save(settings: MediaSettings): Promise<MediaSettingsResult>;
}

const MAX_REPLY_BYTES = 4096;

export function createMediaSettingsClient(base: string, http: HttpOptions): MediaSettingsClient {
  const call = async (method: "GET" | "PUT", settings?: MediaSettings): Promise<MediaSettingsResult> => {
    if (http.admission === undefined) return { kind: "unavailable" };
    const r = await exchange(http, `${base}${MEDIA_SETTINGS_PATH}`, {
      method, maxReplyBytes: MAX_REPLY_BYTES,
      ...(settings === undefined ? {} : { body: new TextEncoder().encode(JSON.stringify(mediaSettingsBody(settings))), headers: { "content-type": "application/json" } }),
    });
    if (r.kind === "home") return r.error.name === "not_found" ? { kind: "unavailable" } : { kind: "failed" };
    if (r.kind !== "ok") return { kind: "failed" };
    try {
      const state = parseMediaSettingsState(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(r.body)));
      return state === undefined ? { kind: "failed" } : { kind: "ok", state };
    } catch { return { kind: "failed" }; }
  };
  return { read: () => call("GET"), save: (settings) => call("PUT", settings) };
}
