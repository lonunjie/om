// The host's side of a forwarded Room call (ADR-0305 rules 1, 4 and 5, and "Whose forwarder"): past the direct cap, the device
// first in the host order that can (its own Home offers om.media.sfu.v1 and this device holds the admission secret) creates a
// forwarding room, seats only its own devices and accepted contacts' devices, seals each its seat through Core, revokes the seats of
// those who leave, and deletes the room when it stops. Engineering builds only; group calls stay off in every release.
import type { GroupCallForwardSeat, GroupCallView } from "@om/platform-api";
import type { SfuOwnerClient } from "@om/provider-http";

/** A device later in the host order waits this long per place before it hosts, so the first device that can host does. */
export const HOST_STAGGER_MS = 3000;
/** Places at or past this one never host: participants stop waiting for a grant after 20 seconds (FORWARD_WAIT_MS). */
export const HOST_MAX_RANK = 6;
/** The room is renewed once it has less than this long left (rooms last at most 12 hours, ADR-0305 rule 1). */
export const HOST_RENEW_MS = 30 * 60_000;
/** The Home holds at most 64 seats (ADR-0305 rule 1). */
const MAX_SEATS = 64;

/** One seat this device hands over: through Core's `forward_call` to another device, or to its own media layer for seat 0. */
export interface HostSeat {
  readonly home: string;
  readonly roomId: string;
  readonly capability: Uint8Array;
  readonly index: number;
  readonly roster: readonly GroupCallForwardSeat[];
}

export interface HostLink {
  /** Seal `seat` to the joined device `to` (Core refuses a device that is not this device's own or an accepted contact's). */
  grant(to: string, seat: HostSeat): Promise<void>;
  /** Hand this device's own seat 0 to its media layer, as if a grant had arrived. */
  self(seat: HostSeat): Promise<void>;
}

interface Seat { readonly device: string; readonly join: number; readonly capability: Uint8Array }

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** ADR-0305 rule 5: the starter first, then the lowest DeviceID. */
export function hostOrder(devices: readonly string[], starter: string | null | undefined): string[] {
  return [...devices].sort((a, b) => (a === starter ? -1 : b === starter ? 1 : a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Each tick the call's latest view goes to `sync`. The controller never throws; a failed step gives up hosting for this call, and
 * the next device in the host order may host instead.
 */
export class ForwardHost {
  readonly #me: string;
  readonly #owner: SfuOwnerClient | undefined;
  readonly #link: HostLink;
  readonly #cap: number;
  #pastCapSince: number | undefined;
  #room: { readonly id: Uint8Array; expiresAt: number } | undefined;
  /** Seats by index; index 0 is this device. */
  #seats = new Map<number, Seat>();
  #busy = false;
  #done = false;

  /** `cap` is the most other devices a direct call connects to (MESH_MAX_PEERS). */
  constructor(me: string, owner: SfuOwnerClient | undefined, link: HostLink, cap: number) {
    this.#me = me;
    this.#owner = owner;
    this.#link = link;
    this.#cap = cap;
  }

  /** Whether this device hosts the call now. */
  hosting(): boolean { return this.#room !== undefined; }

  /** Whether a grant from `sender` comes from a host earlier in the order than this device, which this device then follows. */
  yieldsTo(sender: string, view: GroupCallView | undefined): boolean {
    const order = hostOrder([this.#me, ...(view?.others ?? [])], view?.starter);
    const mine = order.indexOf(this.#me);
    const theirs = order.indexOf(sender);
    return theirs >= 0 && theirs < mine;
  }

  async sync(view: GroupCallView | undefined, now: number): Promise<void> {
    if (this.#busy || this.#done || this.#owner === undefined) return;
    this.#busy = true;
    try {
      if (!view?.joined || typeof view.join !== "number") { await this.stop(); return; }
      if (this.#room === undefined) {
        if (view.others.length <= this.#cap) { this.#pastCapSince = undefined; return; }
        this.#pastCapSince ??= now;
        const rank = hostOrder([this.#me, ...view.others], view.starter).indexOf(this.#me);
        if (rank < 0 || rank >= HOST_MAX_RANK || now - this.#pastCapSince < rank * HOST_STAGGER_MS) return;
      }
      await this.#seat(view, now);
    } catch {
      await this.stop(); // the Home refused or failed: give up hosting this call
      this.#done = true;
    } finally {
      this.#busy = false;
    }
  }

  /** Another host earlier in the order is followed now, or the call ended here: delete the room and forget every seat. */
  async stop(): Promise<void> {
    const room = this.#room;
    this.#room = undefined;
    this.#pastCapSince = undefined;
    for (const seat of this.#seats.values()) seat.capability.fill(0);
    this.#seats = new Map();
    if (room !== undefined) await this.#owner?.remove(room.id).catch(() => undefined);
  }

  /** Stop and never host this call again (a host earlier in the order carries it). */
  async yieldHost(): Promise<void> {
    this.#done = true;
    await this.stop();
  }

  async #seat(view: GroupCallView, now: number): Promise<void> {
    const owner = this.#owner;
    if (owner === undefined || typeof view.join !== "number") return;
    // Only this device's own devices and accepted contacts' (Core's flag): a stranger would refuse the grant and would learn this
    // Home from it (ADR-0305 "Whose forwarder"). Seats go in the host order, up to the Home's 64.
    const wanted = new Map<string, number>([[this.#me, view.join]]);
    const order = hostOrder(view.others, view.starter);
    for (const device of order) {
      const i = view.others.indexOf(device);
      const join = view.joins?.[i];
      if (view.contacts?.[i] === true && typeof join === "number" && join > 0 && wanted.size < MAX_SEATS) wanted.set(device, join);
    }
    let changed = false;
    if (this.#room === undefined) {
      const room = await owner.create(wanted.size);
      this.#room = { id: room.roomId, expiresAt: room.expiresAt * 1000 };
      const devices = [...wanted.keys()];
      room.capabilities.forEach((capability, index) => {
        const device = devices[index];
        if (device !== undefined) this.#seats.set(index, { device, join: wanted.get(device) ?? 0, capability });
        else capability.fill(0);
      });
      changed = true;
    } else {
      // A leave, or a rejoin under a new join number, frees the seat at once (ADR-0305 rule 4).
      const departed = [...this.#seats].filter(([index, s]) => index !== 0 && wanted.get(s.device) !== s.join).map(([index]) => index);
      if (departed.length > 0) {
        await owner.revoke(this.#room.id, departed);
        for (const index of departed) { this.#seats.get(index)?.capability.fill(0); this.#seats.delete(index); }
        changed = true;
      }
      const seated = new Set([...this.#seats.values()].map((s) => s.device));
      const fresh = [...wanted].filter(([device]) => !seated.has(device));
      const room = this.#room;
      if (fresh.length > 0) {
        const added = await owner.add(room.id, fresh.length);
        added.capabilities.forEach((capability, k) => {
          const entry = fresh[k];
          if (entry !== undefined) this.#seats.set(added.firstIndex + k, { device: entry[0], join: entry[1], capability });
          else capability.fill(0);
        });
        changed = true;
      }
      if (room.expiresAt - now < HOST_RENEW_MS) room.expiresAt = (await owner.renew(room.id)) * 1000;
    }
    if (changed) await this.#send(owner.home);
  }

  /** A fresh grant with the whole roster to every seat (ADR-0305 rule 4), and this device's own seat to its media layer. */
  async #send(home: string): Promise<void> {
    const room = this.#room;
    if (room === undefined) return;
    const roster = [...this.#seats].map(([index, s]) => ({ index, device: s.device, join: s.join }));
    const roomId = hex(room.id);
    for (const [index, s] of this.#seats) {
      const seat: HostSeat = { home, roomId, capability: s.capability.slice(), index, roster };
      await (index === 0 ? this.#link.self(seat) : this.#link.grant(s.device, seat)).finally(() => { seat.capability.fill(0); });
    }
  }
}
