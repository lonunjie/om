import { describe, expect, it } from "vitest";
import type { GroupCallView } from "@om/platform-api";
import type { SfuOwnerClient } from "@om/provider-http";
import { ForwardHost, HOST_STAGGER_MS, hostOrder, type HostSeat } from "./groupCallHost";

const dev = (n: number): string => n.toString(16).padStart(32, "0");
const ME = dev(1);
const room = new Uint8Array(16).fill(4);

function owner() {
  const log: string[] = [];
  let next = 0;
  const caps = (n: number) => Array.from({ length: n }, () => new Uint8Array(32).fill(++next));
  const client: SfuOwnerClient = {
    home: "https://home.example",
    create: (seats) => { log.push(`create ${String(seats)}`); return Promise.resolve({ roomId: room, capabilities: caps(seats), expiresAt: Math.floor(Date.now() / 1000) + 12 * 3600 }); },
    add: (_r, count) => { log.push(`add ${String(count)}`); return Promise.resolve({ firstIndex: 99, capabilities: caps(count) }); },
    revoke: (_r, indexes) => { log.push(`revoke ${indexes.join(",")}`); return Promise.resolve(); },
    renew: () => { log.push("renew"); return Promise.resolve(Math.floor(Date.now() / 1000) + 12 * 3600); },
    remove: () => { log.push("remove"); return Promise.resolve(); },
  };
  return { client, log };
}

function link() {
  const sent: { to: string; seat: HostSeat; capability: number[] }[] = [];
  return {
    sent,
    link: {
      grant: (to: string, seat: HostSeat) => { sent.push({ to, seat, capability: [...seat.capability] }); return Promise.resolve(); },
      self: (seat: HostSeat) => { sent.push({ to: ME, seat, capability: [...seat.capability] }); return Promise.resolve(); },
    },
  };
}

/** A joined view: `others` with their contact flags; every join number 1. */
function view(others: readonly number[], contacts: readonly boolean[], starter: number | null = 1, joins?: readonly number[]): GroupCallView {
  return {
    callId: "c", joined: true, others: others.map(dev), accounts: others.map(() => null), contacts,
    joins: joins ?? others.map(() => 1), join: 1, starter: starter === null ? null : dev(starter),
  };
}

describe("forwarding host (ADR-0305 rules 1, 4, 5 and \"Whose forwarder\")", () => {
  it("orders the starter first, then by DeviceID", () => {
    expect(hostOrder([dev(3), dev(1), dev(2)], dev(3))).toEqual([dev(3), dev(1), dev(2)]);
    expect(hostOrder([dev(3), dev(1), dev(2)], null)).toEqual([dev(1), dev(2), dev(3)]);
  });

  it("hosts only past the direct cap, and seats only accepted contacts", async () => {
    const { client, log } = owner();
    const { sent, link: l } = link();
    const host = new ForwardHost(ME, client, l, 3);
    await host.sync(view([2, 3, 4], [true, true, true]), 0);
    expect(host.hosting()).toBe(false);
    // Five devices: device 5 is a stranger to this host and is never seated or sent a grant.
    await host.sync(view([2, 3, 4, 5], [true, true, true, false]), 0);
    expect(host.hosting()).toBe(true);
    expect(log).toEqual(["create 4"]);
    expect(sent.map((s) => s.to)).toEqual([ME, dev(2), dev(3), dev(4)]);
    expect(sent[0]?.seat.index).toBe(0);
    expect(sent[1]?.seat.roster.map((r) => r.device)).toEqual([ME, dev(2), dev(3), dev(4)]);
    expect(sent.some((s) => s.to === dev(5))).toBe(false);
    // Each recipient gets its own seat's capability, never another's.
    expect(new Set(sent.map((s) => s.capability[0])).size).toBe(4);
    expect(sent.every((s) => s.seat.capability.every((b) => b === 0))).toBe(true);
  });

  it("revokes a departed or rejoined seat at once, seats newcomers and sends everyone the new roster", async () => {
    const { client, log } = owner();
    const { sent, link: l } = link();
    const host = new ForwardHost(ME, client, l, 3);
    await host.sync(view([2, 3, 4, 5], [true, true, true, true]), 0);
    sent.length = 0;
    // Device 3 left; device 4 rejoined under join number 2; device 6 joined.
    await host.sync(view([2, 4, 5, 6], [true, true, true, true], 1, [1, 2, 1, 1]), 1000);
    expect(log).toEqual(["create 5", "revoke 2,3", "add 2"]);
    const roster = sent[0]?.seat.roster ?? [];
    expect(roster.find((r) => r.device === dev(4))?.join).toBe(2);
    expect(roster.some((r) => r.device === dev(3))).toBe(false);
    expect(sent.map((s) => s.to).sort()).toEqual([ME, dev(2), dev(4), dev(5), dev(6)].sort());
    // Nothing changed: nothing is sent again.
    sent.length = 0;
    await host.sync(view([2, 4, 5, 6], [true, true, true, true], 1, [1, 2, 1, 1]), 2000);
    expect(sent).toEqual([]);
  });

  it("a device later in the order waits its turn, and yields to an earlier host's grant", async () => {
    const { client, log } = owner();
    const { link: l } = link();
    const host = new ForwardHost(ME, client, l, 3);
    // Device 9 started the call, so this device is second in the order.
    const v = view([2, 3, 4, 9], [true, true, true, true], 9);
    await host.sync(v, 0);
    expect(host.hosting()).toBe(false);
    await host.sync(v, HOST_STAGGER_MS);
    expect(host.hosting()).toBe(true);
    expect(host.yieldsTo(dev(9), v)).toBe(true);
    expect(host.yieldsTo(dev(2), v)).toBe(false);
    await host.stop();
    expect(log).toEqual(["create 5", "remove"]);
    expect(host.hosting()).toBe(false);
  });

  it("never hosts without its own Home's forwarding, and gives up when the Home refuses", async () => {
    const { link: l, sent } = link();
    const none = new ForwardHost(ME, undefined, l, 3);
    await none.sync(view([2, 3, 4, 5], [true, true, true, true]), 0);
    expect(none.hosting()).toBe(false);
    const { client } = owner();
    const refusing = new ForwardHost(ME, { ...client, create: () => Promise.reject(new Error("quota")) }, l, 3);
    await refusing.sync(view([2, 3, 4, 5], [true, true, true, true]), 0);
    await refusing.sync(view([2, 3, 4, 5], [true, true, true, true]), 1000);
    expect(refusing.hosting()).toBe(false);
    expect(sent).toEqual([]);
  });

  it("deletes the room when this device leaves the call", async () => {
    const { client, log } = owner();
    const { link: l } = link();
    const host = new ForwardHost(ME, client, l, 3);
    await host.sync(view([2, 3, 4, 5], [true, true, true, true]), 0);
    await host.sync({ ...view([2, 3, 4, 5], [true, true, true, true]), joined: false, join: null }, 1000);
    expect(log).toEqual(["create 5", "remove"]);
  });
});
