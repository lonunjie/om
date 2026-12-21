// Asks for message alerts once, in one plain line, only after the first message has arrived (an empty app asking for permission is noise).
// Where the browser needs OM on the home screen first (iPhone), it says so instead. Settings > Alerts stays the place to change it later.
import { useEffect, useState } from "react";
import { Button, Text, type AlertsServices } from "@om/ui";
import { alertsAskCopy as c } from "../copy/en";

const KEY = "om.alerts-asked-v1";
const asked = (): boolean => { try { return globalThis.localStorage.getItem(KEY) !== null; } catch { return true; } };
const markAsked = (): void => { try { globalThis.localStorage.setItem(KEY, "1"); } catch { /* it then asks again next time, once per page load at most */ } };

export function AlertsAsk({ alerts, messageArrived }: { readonly alerts: AlertsServices; readonly messageArrived: boolean }) {
  const [show, setShow] = useState<"ask" | "install" | null>(null);
  useEffect(() => {
    if (!messageArrived || asked()) return;
    const live = { on: true };
    void (async () => {
      try {
        const [availability, status] = await Promise.all([alerts.availability(), alerts.status()]);
        if (!live.on) return;
        if (status.on || status.permission === "denied" || (availability !== "ready" && availability !== "needs_install")) { markAsked(); return; }
        setShow(availability === "ready" ? "ask" : "install");
      } catch { /* not asked this time */ }
    })();
    return () => { live.on = false; };
  }, [alerts, messageArrived]);
  if (show === null) return null;
  const done = (): void => { markAsked(); setShow(null); };
  return (
    <div className="om-guest om-guest--bar" role="region" aria-label={c.label}>
      <Text as="p" className="om-guest__text" role="status">{show === "ask" ? c.ask : c.install}</Text>
      <div className="om-settings__actions">
        {show === "ask" ? (
          <>
            <Button variant="primary" onClick={() => { void alerts.enable({ confirmedMaximum: false }).catch(() => undefined).finally(done); }}>{c.yes}</Button>
            <Button variant="quiet" onClick={done}>{c.no}</Button>
          </>
        ) : <Button variant="quiet" onClick={done}>{c.gotIt}</Button>}
      </div>
    </div>
  );
}
