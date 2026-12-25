// Every alert OM itself raises at the top of the chat list, registered once (ADR-0359), as settings are (ADR-UIUX-0019). The order
// is the priority: one alert shows at a time, the first one here that is true and not put away. A new system alert finds its place by
// adding a row; `systemAlerts.test.ts` fails on an alert that is shown without one.
//
// What earns a row: something the person can act on, or that explains why a thing they expect is not happening. News (What's new)
// and early warnings with nothing to do (most of today's free use gone) stay where people look for them, not here.
//
// Not here, on purpose: security notices (reserved, never queued or put away, THEMES and ENDPOINT_COERCION), and what other people
// send (requests, invites), which are not OM speaking.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export interface SystemAlertEntry {
  readonly id: string;
  /**
   * How long "Not now" puts it away, after which it comes back if still true. `null`: it cannot be put away, because something the
   * person relies on is not working. `"launch"`: until OM is next opened.
   */
  readonly hideFor: number | "launch" | null;
  /** The decision that owns the alert. */
  readonly adr: string;
}

export const SYSTEM_ALERTS = [
  { id: "beacon.busy", hideFor: 4 * HOUR, adr: "ADR-0391" },
  { id: "beacon.full", hideFor: null, adr: "ADR-0356" },
  { id: "beacon.storageFull", hideFor: null, adr: "ADR-0356" },
  { id: "beacon.spent", hideFor: 4 * HOUR, adr: "ADR-0358" },
  { id: "beacon.repair", hideFor: DAY, adr: "ADR-0358" },
  { id: "guest.closing", hideFor: null, adr: "ADR-0354" },
  { id: "beacon.uploadsWait", hideFor: 4 * HOUR, adr: "ADR-0356" },
  { id: "beacon.storageLow", hideFor: 4 * HOUR, adr: "ADR-0356" },
  { id: "group.join", hideFor: 4 * HOUR, adr: "ADR-0369" },
  { id: "beacon.update", hideFor: 3 * DAY, adr: "ADR-0358" },
  { id: "guest.finish", hideFor: "launch", adr: "ADR-0354" },
] as const satisfies readonly SystemAlertEntry[];

/**
 * Today's free use is going unusually fast (ADR-0391): at least half is used, at twice the pace that would last the day or more. The
 * Beacon's figures cannot say who made the requests, so this is never called a flood.
 */
export function unusuallyBusy(use: { readonly percent: number; readonly resetsAt: number }, now: number): boolean {
  const passed = (now - (use.resetsAt * 1000 - DAY)) / DAY;
  return passed > 0 && passed < 1 && use.percent >= 50 && use.percent / 100 >= 2 * passed;
}

export type SystemAlertId = (typeof SYSTEM_ALERTS)[number]["id"];

/** An alert that is true now. `occurrence` names this instance of it: a new one shows even if the last one was put away. */
export interface ActiveAlert { readonly id: SystemAlertId; readonly occurrence: string }

const KEY = "om.system-alerts-v1";
type Put = Partial<Record<SystemAlertId, { readonly occurrence: string; readonly at: number }>>;
const putThisLaunch = new Set<string>();

const read = (): Put => {
  try {
    const v: unknown = JSON.parse(globalThis.localStorage.getItem(KEY) ?? "{}");
    return typeof v === "object" && v !== null ? v : {};
  } catch { return {}; }
};

export const entryOf = (id: SystemAlertId): SystemAlertEntry => SYSTEM_ALERTS.find((e) => e.id === id) ?? { id, hideFor: null, adr: "ADR-0359" };

export function isPutAway(alert: ActiveAlert, now: number): boolean {
  const { hideFor } = entryOf(alert.id);
  if (hideFor === null) return false;
  if (hideFor === "launch") return putThisLaunch.has(`${alert.id}|${alert.occurrence}`);
  const p = read()[alert.id];
  return p !== undefined && p.occurrence === alert.occurrence && now >= p.at && now - p.at < hideFor;
}

export function putAway(alert: ActiveAlert, now: number): void {
  const { hideFor } = entryOf(alert.id);
  if (hideFor === null) return;
  // Also held in memory, so the alert still goes away where storage is blocked or full.
  if (hideFor === "launch") { putThisLaunch.add(`${alert.id}|${alert.occurrence}`); return; }
  try { globalThis.localStorage.setItem(KEY, JSON.stringify({ ...read(), [alert.id]: { occurrence: alert.occurrence, at: now } })); } catch { /* it comes back sooner, at most */ }
}

/** The one to show: the first in registry order that is true and not put away. */
export function pickAlert<A extends ActiveAlert>(active: readonly A[], now: number): A | undefined {
  for (const e of SYSTEM_ALERTS) {
    const a = active.find((x) => x.id === e.id);
    if (a !== undefined && !isPutAway(a, now)) return a;
  }
  return undefined;
}

export const resetSystemAlertsForTest = (): void => { putThisLaunch.clear(); };
