// After Core signed the end of a profile (ADR-0294, ADR-0377 decision 3): what the host still does before it wipes this device, while the
// keys and credentials exist. In order: the closing notices are handed over, the profile's own channels are deleted from the Beacon, the
// admissions of its other devices are ended (after the notices, which those devices also wait for), and its mailboxes are taken down.
// Every step can be repeated, and says what it could not do instead of passing over it.
import type { EndedDevices, Unfinished } from "./leaving";

export interface ClosePorts {
  /** One round of sending. */
  readonly flush: () => Promise<void>;
  /** How many requests are not handed over yet. */
  readonly unsent: () => number;
  /** How many chats have no finished connection: Core has no way to tell those people. */
  readonly unconnected: () => Promise<number>;
  /** The ids of this profile's own channels. */
  readonly channels: () => Promise<readonly string[]>;
  readonly removeChannel: (id: string) => Promise<boolean>;
  readonly endDevices: () => Promise<EndedDevices>;
  /** Takes down the profile's mailboxes; how many would not go. */
  readonly retireQueues: () => Promise<number>;
  readonly wait: (ms: number) => Promise<void>;
}

export type CloseStep = "telling" | "channels" | "devices" | "mailboxes";

const TELL_TRIES = 20;
const TELL_EVERY_MS = 1_000;

/** Sends the closing notices. `false`: some are still waiting after about twenty seconds, so somebody has to decide. */
export async function handOver(ports: Pick<ClosePorts, "flush" | "unsent" | "wait">): Promise<boolean> {
  for (let i = 0; i < TELL_TRIES; i++) {
    if (i > 0) await ports.wait(TELL_EVERY_MS);
    // One Beacon that hangs must not hold up the count.
    await Promise.race([ports.flush().catch(() => undefined), ports.wait(5_000)]);
    if (ports.unsent() === 0) return true;
  }
  return false;
}

export async function clearUp(ports: ClosePorts, step: (s: CloseStep) => void): Promise<Omit<Unfinished, "untold">> {
  step("channels");
  let channels: number | null = 0;
  try {
    for (const id of await ports.channels()) if (!(await ports.removeChannel(id).catch(() => false))) channels += 1;
  } catch { channels = null; }
  step("devices");
  const devices = await ports.endDevices().catch((): EndedDevices => ({ ended: 0, failed: 0, unread: true, unsure: 0 }));
  step("mailboxes");
  const mailboxes = await ports.retireQueues();
  return { channels, devices, mailboxes };
}

/** Trying again can still help, and once this device is wiped nobody can: the person is asked first. */
export const worthRetrying = (u: Omit<Unfinished, "untold">): boolean => u.channels !== 0 || u.devices.failed > 0 || u.devices.unread;
