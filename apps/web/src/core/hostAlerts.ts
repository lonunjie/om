// SPDX-License-Identifier: MPL-2.0
// Alerts inside the Android app (ADR-0364): a WebView has no Web Push, so the host keeps the Home's wake sockets open in a
// foreground service and shows one content-free notice. This file decides; the host only does what it is told. The switch,
// the two places that offer it and the Maximum Privacy rule are the same as for Web Push (pushAlerts.ts).
import { WATCH_LIMITS, checkWatchBase, fromHex, publicationPagePath, type Watch } from "@om/home-wire";
import type { PushClient } from "@om/provider-http";
import type { HostBridge } from "@om/web-platform";
import type { AlertsAvailability, AlertsServices, EnableResult } from "./pushAlerts";

export interface HostAlertsEnv {
  readonly bridge: HostBridge;
  readonly provider: { readonly push: PushClient } | null;
  readonly store: { get(k: string): string | null; set(k: string, v: string): void; remove(k: string): void };
  readonly profileCount: () => number;
  /** Runs `listener` when the app leaves the screen. */
  readonly onHidden: (listener: () => void) => void;
  readonly text: { readonly title: string; readonly body: string; readonly listening: string };
}

/** A channel page the host looks at, and the one after it when that page is filling up. */
interface Page { readonly url: string; readonly etag?: string; readonly next?: string }

/** The watch list as addresses. A place that is not a public https service is left out, as a Beacon would refuse it. */
function pagesOf(watches: readonly Watch[]): readonly Page[] {
  return watches.slice(0, WATCH_LIMITS.perDevice).flatMap((w) => {
    const base = checkWatchBase(w.base);
    if (base === undefined) return [];
    const at = (page: number): string => `${base}${publicationPagePath(fromHex(w.publication), w.log === "control" ? w.log : fromHex(w.log), page)}`;
    return [{ url: at(w.page), ...(w.etag === undefined ? {} : { etag: w.etag }), ...(w.more === true ? { next: at(w.page + 1) } : {}) }];
  });
}

const PREF = "om.alerts-host.v1";
const base64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));

export function createHostAlerts(env: HostAlertsEnv): AlertsServices {
  let maximum = false;
  /** Channel pages to look at. Kept in memory: the channel screen gives them again at each start. */
  let pages: readonly Page[] = [];
  const pref = (): { on: boolean; maxOk: boolean } => {
    try {
      const v = JSON.parse(env.store.get(PREF) ?? "null") as { on?: unknown; maxOk?: unknown } | null;
      return v !== null && v.on === true ? { on: true, maxOk: v.maxOk === true } : { on: false, maxOk: false };
    } catch { return { on: false, maxOk: false }; }
  };
  const permission = async (ask: boolean): Promise<"granted" | "denied" | "default"> => {
    const p = (await env.bridge.request("alerts.permission", { ask })).permission;
    return p === "granted" || p === "denied" ? p : "default";
  };
  const sockets = async () => (await env.provider?.push.background?.().catch(() => undefined));
  const stop = async (): Promise<void> => { await env.bridge.request("alerts.stop").catch(() => undefined); };

  /** Gives the host the mailboxes of now: new ones are added, muted and closed ones leave. */
  async function sync(): Promise<boolean> {
    const list = await sockets();
    const p = pref();
    if (!p.on || env.profileCount() !== 1 || (maximum && !p.maxOk)) return false;
    if ((list === undefined || list.length === 0) && pages.length === 0) { await stop(); return false; }
    await env.bridge.request("alerts.start", {
      ...env.text, sockets: (list ?? []).map((s) => ({ url: s.url, protocols: s.protocols, auth: base64(s.auth) })), pages,
    });
    return true;
  }

  async function availability(): Promise<AlertsAvailability> {
    if (env.provider === null || (await sockets()) === undefined) return "no_home";
    return env.profileCount() > 1 ? "many_profiles" : "ready";
  }

  async function disable(): Promise<void> {
    env.store.remove(PREF);
    await stop();
  }

  env.onHidden(() => { if (pref().on) void sync().catch(() => undefined); });

  return {
    availability,
    async status() {
      const p = pref();
      return { on: p.on, permission: await permission(false), maxOk: p.maxOk };
    },
    async enable({ confirmedMaximum }): Promise<EnableResult> {
      if ((await availability()) !== "ready" || (maximum && !confirmedMaximum)) return "unavailable";
      try {
        if ((await permission(true)) !== "granted") return "denied";
        env.store.set(PREF, JSON.stringify({ on: true, maxOk: confirmedMaximum }));
        if (await sync()) return "enabled";
      } catch { /* reported below */ }
      await disable();
      return "failed";
    },
    disable,
    async refresh({ maximum: strict }) {
      maximum = strict;
      if (!pref().on) return;
      if (env.profileCount() > 1) { await disable(); return; }
      if (maximum && !pref().maxOk) { await stop(); return; }
      // At a start nothing may be open yet (locked): an empty list here says nothing, leaving the screen sends the real one.
      if (((await sockets())?.length ?? 0) > 0) await sync().catch(() => undefined);
    },
    // Closed-app alerts for channels (ADR-0364 amendment 2026-12-30): the phone looks at the pages itself, so no Beacon is told what
    // this person follows.
    channels: {
      async state() {
        if ((await availability()) !== "ready") return "none";
        return pref().on && (await permission(false)) === "granted" ? "ready" : "off";
      },
      async set(watches) {
        pages = pagesOf(watches);
        if (!pref().on) return false;
        return sync();
      },
    },
  };
}
