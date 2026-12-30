// The one alerts area at the top of the chat list (ADR-0359): one line, at most one button, the rest behind the info button. It reads
// what each source knows and shows the first alert in the registry's order (`systemAlerts.ts`). Calm and in the flow, never over chats.
import { useEffect, useState, type ReactNode } from "react";
import { Button, Icon, IconButton, InfoMore, freeUseLevel, type BeaconUpdateServices, type FreeUseServices, type FreeUseView } from "@om/ui";
import { freeUseCopy, systemAlertsCopy as c, beaconRepairCopy, beaconUpdateCopy } from "../copy/en";
import { pickAlert, putAway, entryOf, unusuallyBusy, type ActiveAlert } from "./systemAlerts";

// Both reads cost the person's own Beacon a request, so they are kept between visits to the chat list and asked again only when old.
export const FREE_USE_EVERY_MS = 15 * 60 * 1000;
export const REPAIR_EVERY_MS = 15 * 60 * 1000;
export const REPAIR_AGAIN_MS = 2 * 60 * 1000;
export const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;
const TICK_MS = 60 * 1000;

interface Kept<T> { at: number; value: T }
const freeUseKept = new WeakMap<FreeUseServices, Kept<FreeUseView | null>>();
const updateKept = new WeakMap<BeaconUpdateServices, Kept<boolean>>();

/** The clock, moving once a minute, and at once when OM comes back to the front: that is when a put-away alert may return. */
function useClock(now: () => number): number {
  const [at, setAt] = useState(now);
  useEffect(() => {
    const tick = (): void => { if (document.visibilityState !== "hidden") setAt(now()); };
    const t = setInterval(tick, TICK_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tick); };
  }, [now]);
  return at;
}

function useFreeUse(services: FreeUseServices | undefined, at: number): FreeUseView | null {
  const [view, setView] = useState<FreeUseView | null>(() => (services === undefined ? null : freeUseKept.get(services)?.value ?? null));
  useEffect(() => {
    if (services === undefined) { setView(null); return; }
    const kept = freeUseKept.get(services);
    // A reading whose day has ended says nothing about today.
    const over = kept?.value != null && at >= kept.value.resetsAt * 1000;
    if (kept !== undefined && !over && at - kept.at < FREE_USE_EVERY_MS) { setView(kept.value); return; }
    const next: Kept<FreeUseView | null> = { at, value: over ? null : kept?.value ?? null };
    freeUseKept.set(services, next);
    setView(next.value);
    services.read().then(
      (r) => { if (r.kind === "failed") return; next.value = r.kind === "ok" ? r.view : null; if (freeUseKept.get(services) === next) setView(next.value); },
      () => undefined,
    );
  }, [services, at]);
  return view;
}

function useUpdateReady(services: BeaconUpdateServices | undefined, at: number): boolean {
  const [ready, setReady] = useState<boolean>(() => (services === undefined ? false : updateKept.get(services)?.value ?? false));
  const [opened] = useState(at);
  useEffect(() => {
    if (services === undefined) { setReady(false); return; }
    const kept = updateKept.get(services);
    // An offer is asked about again each time the chat list opens, so it goes as soon as the update is done.
    const recheck = kept?.value === true && at === opened && kept.at !== opened;
    if (kept !== undefined && !recheck && at - kept.at < UPDATE_EVERY_MS) { setReady(kept.value); return; }
    const next: Kept<boolean> = { at, value: kept?.value ?? false };
    updateKept.set(services, next);
    services.available().then(
      (yes) => { next.value = yes; if (updateKept.get(services) === next) setReady(yes); },
      () => undefined,
    );
  }, [services, at, opened]);
  return ready;
}

/** True once two checks in a row, at least two minutes apart, got no answer: a short outage raises nothing. */
const repairKept = new WeakMap<BeaconUpdateServices, Kept<number>>();
function useRepairNeeded(services: BeaconUpdateServices | undefined, at: number): boolean {
  const [missed, setMissed] = useState<number>(() => (services === undefined ? 0 : repairKept.get(services)?.value ?? 0));
  const [opened] = useState(at);
  useEffect(() => {
    if (services === undefined) { setMissed(0); return; }
    const kept = repairKept.get(services);
    const recheck = (kept?.value ?? 0) >= 2 && at === opened && kept?.at !== opened;
    if (kept !== undefined && !recheck && at - kept.at < (kept.value === 1 ? REPAIR_AGAIN_MS : REPAIR_EVERY_MS)) { setMissed(kept.value); return; }
    const next: Kept<number> = { at, value: kept?.value ?? 0 };
    repairKept.set(services, next);
    services.available().then(
      (down) => { next.value = down ? next.value + 1 : 0; if (repairKept.get(services) === next) setMissed(next.value); },
      () => undefined,
    );
  }, [services, at, opened]);
  return missed >= 2;
}

interface Shown extends ActiveAlert {
  readonly line?: string;
  readonly more?: readonly string[];
  readonly action?: { readonly label: string; readonly run: () => void };
  /** A source with its own one-button control (the guest's sign-in) brings it whole. */
  readonly body?: ReactNode;
}

export interface SystemAlertsProps {
  readonly freeUse?: FreeUseServices | undefined;
  readonly update?: BeaconUpdateServices | undefined;
  /** Starts the update: the sign-in opens (ADR-0359, amended 2026-12-28). */
  readonly onUpdate: () => void;
  readonly repair?: BeaconUpdateServices | undefined;
  /** Opens where the Beacon is repaired. */
  readonly onRepair?: () => void;
  /** Opens "Move to a different Beacon" (ADR-0391). Absent: the alert has no button. */
  readonly onMove?: (() => void) | undefined;
  /** The guest's finish-setting-up bar (ADR-0354): `closing` once the inviter's service has said when the place ends. */
  readonly guest?: { readonly closing: boolean; readonly occurrence: string; readonly body: ReactNode } | undefined;
  /** People who said yes to a group and wait for an admin here (ADR-0369): one entry for all of them. */
  readonly joins?: { readonly count: number; /** Every one of them is a member's other device (ADR-0380). */ readonly devices?: boolean | undefined; readonly group: string; readonly occurrence: string; readonly open: () => void } | undefined;
  /** Told whether an alert is on screen, so that quieter cards can wait their turn. */
  readonly onShowing?: (showing: boolean) => void;
  readonly now?: () => number;
}

export function SystemAlerts({ freeUse, update, onUpdate, repair, onRepair, onMove, guest, joins, onShowing, now = Date.now }: SystemAlertsProps) {
  const at = useClock(now);
  const [, setPutCount] = useState(0);
  const use = useFreeUse(freeUse, at);
  const updateReady = useUpdateReady(update, at);
  const repairNeeded = useRepairNeeded(repair, at);

  const active: Shown[] = [];
  if (use !== null) {
    const level = freeUseLevel(use);
    const occurrence = String(use.resetsAt);
    if (unusuallyBusy(use, at)) active.push({ id: "beacon.busy", occurrence, line: c.busyLine, more: [c.busyBody, level === "full" ? freeUseCopy.fullBody(use.resetsAt) : c.busyWait(use.resetsAt), c.busyBlock], ...(onMove === undefined ? {} : { action: { label: c.busyAction, run: onMove } }) });
    if (level === "full") active.push({ id: "beacon.full", occurrence, line: freeUseCopy.fullTitle, more: [freeUseCopy.fullBody(use.resetsAt)] });
    // Stored data has no reset time, so one occurrence covers it until it is no longer true.
    if (level === "storedFull") active.push({ id: "beacon.storageFull", occurrence: "stored", line: freeUseCopy.storedFullTitle, more: [freeUseCopy.storedFullBody] });
    if (level === "storedNear") active.push({ id: "beacon.storageLow", occurrence: "stored", line: freeUseCopy.storedNearTitle, more: [freeUseCopy.storedNearBody] });
    if (level === "uploads") active.push({ id: "beacon.uploadsWait", occurrence, line: freeUseCopy.uploadsTitle, more: [freeUseCopy.uploadsBody(use.resetsAt)] });
  }
  // A silent Beacon that was nearly through its free day has most likely used it up, which no repair helps.
  const last = repairNeeded ? freeUse?.last?.() : undefined;
  // Only the daily figures run out and come back: `last` keeps no stored figure, and its percent is the daily one.
  const spent = last !== undefined && last.percent >= 80 ? last : undefined;
  if (spent !== undefined) active.push({ id: "beacon.spent", occurrence: String(spent.resetsAt), line: c.spentLine, more: [c.spentBody(spent.resetsAt)] });
  if (repairNeeded && spent === undefined && onRepair !== undefined) active.push({ id: "beacon.repair", occurrence: "down", line: c.repairLine, more: [beaconRepairCopy.body], action: { label: c.repairAction, run: onRepair } });
  if (joins !== undefined) active.push({ id: "group.join", occurrence: joins.occurrence, line: joins.devices === true ? c.joinDeviceLine(joins.group) : c.joinLine(joins.count, joins.group), more: [joins.devices === true ? c.joinDeviceMore : c.joinMore], action: { label: c.joinAction, run: joins.open } });
  // The button opens the sign-in itself, so what the card says before it (ADR-0130 rule 2: the permission) is behind the info button here.
  if (updateReady) {
    const words = beaconUpdateCopy.signIn;
    const more = [beaconUpdateCopy.body, words.intro, words.permission, ...(update?.signIn.asksForCalls === true ? [words.calls] : []), ...(update?.signIn.asksForStorage === true ? [words.storage] : []), words.account];
    active.push({ id: "beacon.update", occurrence: "ready", line: c.updateLine, more, action: { label: c.updateAction, run: onUpdate } });
  }
  if (guest !== undefined) active.push({ id: guest.closing ? "guest.closing" : "guest.finish", occurrence: guest.occurrence, body: guest.body });

  const alert = pickAlert(active, now());
  const showing = alert !== undefined;
  useEffect(() => { onShowing?.(showing); }, [showing, onShowing]);
  if (alert === undefined) return null;
  return (
    <div className="om-system-alert" role="region" aria-label={c.label} data-alert={alert.id}>
      <div className="om-system-alert__text">
        {alert.line === undefined ? alert.body : <div role="status"><InfoMore line={alert.line} more={alert.more ?? []} label={c.more} /></div>}
      </div>
      {alert.action === undefined ? null : <Button variant="primary" onClick={alert.action.run}>{alert.action.label}</Button>}
      {entryOf(alert.id).hideFor === null ? null : (
        <IconButton label={c.later} icon={<Icon name="close" />} onClick={() => { putAway(alert, now()); setPutCount((n) => n + 1); document.getElementById("om-main")?.focus({ preventScroll: true }); }} />
      )}
    </div>
  );
}
