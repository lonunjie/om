// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { SYSTEM_ALERTS, entryOf, isPutAway, pickAlert, putAway, resetSystemAlertsForTest, unusuallyBusy, type ActiveAlert } from "./systemAlerts";

beforeEach(() => { globalThis.localStorage.clear(); resetSystemAlertsForTest(); });
const a = (id: ActiveAlert["id"], occurrence = "1"): ActiveAlert => ({ id, occurrence });

describe("the alert registry", () => {
  it("registers each alert once, and what is not working cannot be put away", () => {
    expect(new Set(SYSTEM_ALERTS.map((e) => e.id)).size).toBe(SYSTEM_ALERTS.length);
    expect(entryOf("beacon.full").hideFor).toBeNull();
    expect(entryOf("guest.closing").hideFor).toBeNull();
    putAway(a("beacon.full"), 10);
    expect(isPutAway(a("beacon.full"), 11)).toBe(false);
  });

  it("calls the day unusually busy only when half is used at twice the pace that would last it", () => {
    const resetsAt = 86_400;
    const at = (hour: number) => hour * 60 * 60 * 1000;
    expect(unusuallyBusy({ percent: 50, resetsAt }, at(6))).toBe(true);
    expect(unusuallyBusy({ percent: 49, resetsAt }, at(1))).toBe(false);
    expect(unusuallyBusy({ percent: 97, resetsAt }, at(11))).toBe(true);
    expect(unusuallyBusy({ percent: 97, resetsAt }, at(20))).toBe(false); // heavy use over a long day
    expect(unusuallyBusy({ percent: 97, resetsAt }, at(25))).toBe(false); // yesterday's reading
    expect(unusuallyBusy({ percent: 97, resetsAt: 4_000_000_000 }, at(1))).toBe(false);
  });

  it("shows the highest first, and the next one once that is put away", () => {
    const active = [a("guest.finish"), a("beacon.uploadsWait"), a("beacon.update")];
    expect(pickAlert(active, 0)?.id).toBe("beacon.uploadsWait");
    putAway(a("beacon.uploadsWait"), 0);
    expect(pickAlert(active, 1)?.id).toBe("beacon.update");
  });

  it("brings an alert back once its time is up, and at once when it is a new occurrence", () => {
    const day = entryOf("beacon.update").hideFor as number;
    putAway(a("beacon.update", "monday"), 100);
    expect(isPutAway(a("beacon.update", "monday"), 100 + day - 1)).toBe(true);
    expect(isPutAway(a("beacon.update", "monday"), 100 + day)).toBe(false);
    expect(isPutAway(a("beacon.update", "tuesday"), 101)).toBe(false);
  });

  it("keeps the guest bar away until OM is next opened", () => {
    putAway(a("guest.finish"), 0);
    expect(isPutAway(a("guest.finish"), Number.MAX_SAFE_INTEGER)).toBe(true);
    resetSystemAlertsForTest(); // what a new launch does
    expect(isPutAway(a("guest.finish"), 0)).toBe(false);
  });
});
