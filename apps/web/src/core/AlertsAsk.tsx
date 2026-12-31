// The early ask for notifications (ADR-UIUX-0019 amendment, 2026-12-21): one card at the top of the chat list with one big
// "Turn on notifications" button and "Not now", shown at a natural moment, once the person has a chat or a message has arrived
// (an empty app asking for permission is noise). It stays opt-in because the browser needs the person's own tap, and the push
// service learns when this device is woken (ADR-0210; settings that reveal something start off). "Not now" asks again after a
// week at the earliest, and after the third "Not now" it stops asking: Settings > Notifications stays the place to turn it on.
// Where the browser needs OM on the home screen first (iPhone), it says so instead, once.
import { useEffect, useState } from "react";
import { Button, Icon, Text, type AlertsServices } from "@om/ui";
import { hostBridge } from "@om/web-platform";
import { alertsAskCopy as c, appAlertsAsk } from "../copy/en";
import { diagLog } from "./diagLog";

const KEY = "om.alerts-ask-v2";
const OLD_KEY = "om.alerts-asked-v1";
export const ASK_AGAIN_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_ASKS = 3;

interface AskState { readonly asks: number; readonly last: number; readonly done: boolean }
const read = (): AskState => {
  try {
    const s = globalThis.localStorage;
    const raw = s.getItem(KEY);
    if (raw === null) return s.getItem(OLD_KEY) === null ? { asks: 0, last: 0, done: false } : { asks: 1, last: 0, done: false };
    const v = JSON.parse(raw) as Partial<AskState>;
    return { asks: typeof v.asks === "number" ? v.asks : MAX_ASKS, last: typeof v.last === "number" ? v.last : 0, done: v.done === true };
  } catch { return { asks: MAX_ASKS, last: 0, done: true }; }
};
const write = (s: AskState): void => { try { globalThis.localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* asks again next visit, at most */ } };

/** Whether the ask may show now: never after it was answered yes or settled, at most three times, and a week apart. */
export const mayAsk = (s: AskState, now: number): boolean => !s.done && s.asks < MAX_ASKS && (s.asks === 0 || now - s.last >= ASK_AGAIN_MS);

export function AlertsAsk({ alerts, ready, now = Date.now }: { readonly alerts: AlertsServices; /** The person has a chat, or a message arrived. */ readonly ready: boolean; readonly now?: () => number }) {
  const [show, setShow] = useState<"ask" | "install" | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!ready || !mayAsk(read(), now())) return;
    const live = { on: true };
    void (async () => {
      try {
        const [availability, status] = await Promise.all([alerts.availability(), alerts.status()]);
        // A guest whose inviter's Beacon cannot alert them (ADR-0354): not asked now, and still asked after setup.
        if (!live.on || availability === "unfinished") return;
        if (status.on || status.permission === "denied" || (availability !== "ready" && availability !== "needs_install")) { write({ ...read(), done: true }); return; }
        setShow(availability === "ready" ? "ask" : "install");
      } catch { /* not asked this time */ }
    })();
    return () => { live.on = false; };
  }, [alerts, ready, now]);
  if (show === null) return null;
  const later = (): void => { const s = read(); write({ asks: s.asks + 1, last: now(), done: s.done || show === "install" }); setShow(null); };
  const yes = (): void => {
    setBusy(true);
    void alerts.enable({ confirmedMaximum: false }).then((r) => { diagLog.add("notifications", { result: r, from: "ask" }); }, () => undefined).finally(() => {
      write({ ...read(), done: true });
      setBusy(false);
      setShow(null);
    });
  };
  return (
    <section className="om-page" aria-label={c.label}>
      <div className="om-card om-stack om-notify-ask">
        <span className="om-notify-ask__icon" aria-hidden="true"><Icon name="bell" size={28} /></span>
        <Text as="h2" size="md" weight="bold">{c.heading}</Text>
        <Text as="p" role="status">{show !== "ask" ? c.install : hostBridge() === undefined ? c.ask : appAlertsAsk}</Text>
        {show === "ask" ? (
          <div className="om-notify-ask__actions">
            <Button variant="primary" className="om-notify-ask__yes" disabled={busy} onClick={yes}>{c.yes}</Button>
            <Button variant="quiet" disabled={busy} onClick={later}>{c.no}</Button>
          </div>
        ) : <div className="om-notify-ask__actions"><Button variant="quiet" onClick={later}>{c.gotIt}</Button></div>}
      </div>
    </section>
  );
}
