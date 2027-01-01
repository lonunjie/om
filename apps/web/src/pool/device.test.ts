// What the platform's answers mean for keeping files on a device (ADR-0464).
import { describe, expect, it, vi } from "vitest";
import { browserDevicePort, defaultDeviceCap } from "./device";

const nav = (userAgent: string, connection?: object, persisted = false) => {
  const persist = vi.fn(() => Promise.resolve(true));
  return { persist, nav: { userAgent, connection, storage: { persisted: () => Promise.resolve(persisted), persist, estimate: () => Promise.resolve({ quota: 10e9, usage: 4e9 }) } } as unknown as Navigator };
};

describe("this device as a place", () => {
  it("takes a tenth of what is free, 5 GB at most, and nothing from a nearly full device", () => {
    expect([defaultDeviceCap(6e9), defaultDeviceCap(900e9), defaultDeviceCap(100e6), defaultDeviceCap(undefined)]).toEqual([600_000_000, 5_000_000_000, 0, 500_000_000]);
  });

  it("does not make Firefox prompt unasked", async () => {
    const fox = nav("Mozilla/5.0 (X11; Linux) Gecko Firefox/140.0");
    const port = browserDevicePort(false, fox.nav);
    expect(await port.durable(false)).toBe(false);
    expect(fox.persist).not.toHaveBeenCalled();
    expect(await port.durable(true)).toBe(true);
    expect(await port.free()).toBe(6e9);
    expect(await browserDevicePort(true, fox.nav).durable(false)).toBe(true);
  });

  it("counts mobile data, data saver and a phone that will not say as costing money", () => {
    const unmetered = (agent: string, connection?: object): boolean => browserDevicePort(false, nav(agent, connection).nav).unmetered();
    expect([
      unmetered("Android", { type: "cellular" }), unmetered("Android", { type: "wifi" }), unmetered("Android", { type: "wifi", saveData: true }),
      unmetered("iPhone"), unmetered("Macintosh; Mac OS X"),
    ]).toEqual([false, true, false, false, true]);
  });
});
