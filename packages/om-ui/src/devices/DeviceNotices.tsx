import { useState } from "react";
import { Button } from "../shell/primitives/Button";
import { SecurityNoticeBanner } from "../shell/theme/SecurityNoticeBanner";
import type { DevicesCopy } from "./copy";
import { useLiveQuery, type SettingsServices } from "./operation";
import "./devices.css";

const seenKey = (profileId: string): string => `om:notices-seen:${profileId}`;
const readSeen = (key: string): readonly string[] => {
  try {
    const v: unknown = JSON.parse(globalThis.localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
};

/**
 * The enrollment notice (R-166, ACCOUNT_CONTINUITY_AND_CONTROL 4.1): when another device joins this account, every
 * other device says so, on a reserved surface that themes cannot restyle (UI-04) and that nothing can keep from appearing.
 * It is a strip of its own so it shows on every screen. Once the person here says it was them, this device stops showing it
 * (operator, 2027-01-02); each other device still shows its own until answered there, and Settings > Devices keeps the list.
 */
export function DeviceNotices({ services, copy }: { readonly services: SettingsServices; readonly copy: DevicesCopy }) {
  const live = useLiveQuery(services, { kind: "GetDevices", ctx: services.ctx }, "device-notices");
  const key = seenKey(services.ctx.profileId);
  const [answered, setAnswered] = useState<readonly string[]>([]);
  if (live.status !== "ready") return null;
  const seen = new Set([...readSeen(key), ...answered]);
  const idOf = (n: { readonly deviceId: string; readonly code: string; readonly at: number }): string => `${n.code}:${n.deviceId}:${String(n.at)}`;
  const notices = live.value.value.notices.filter((n) => !seen.has(idOf(n)));
  if (notices.length === 0) return null;
  const answer = (id: string): void => {
    const next = [...seen, id];
    try { globalThis.localStorage.setItem(key, JSON.stringify(next)); } catch { /* not kept: it shows again next time, which is the safe way to fail */ }
    setAnswered(next);
  };
  return (
    <div className="om-devices__banners om-devices__notices" aria-label={copy.noticesLabel} role="group">
      {notices.map((n) => (
        <SecurityNoticeBanner key={idOf(n)} reasonCode={n.code} label={n.code === "agent_connected" ? copy.agentNotice(n.label) : copy.deviceLinkedNotice(n.label, n.at)}>
          <Button className="om-devices__notice-ok" onClick={() => { answer(idOf(n)); }}>{copy.noticeSeen}</Button>
        </SecurityNoticeBanner>
      ))}
    </div>
  );
}
