// ADR-0293 rules 5 and 6: one sending key for this device and one receiving key chain per other joined device.
import { SFrameReceiver, SFrameSender } from "./sframe";

type Bytes = Uint8Array<ArrayBuffer>;

/** A receiver keeps the previous key of a sender for 2 seconds after a new one arrives (ADR-0293 rule 5, receiving only). */
export const GROUP_RECEIVE_OVERLAP_MS = 2000;
/** The most senders one call holds keys for: the forwarding roster's 64 seats (ADR-0305) less this device. */
export const GROUP_MAX_SENDERS = 63;
const DEVICE = /^[0-9a-f]{32}$/;

/**
 * The SFrame keys of one group call, held where the media frames are. Every `base` is consumed (imported, then cleared).
 * A frame from a peer opens only under that peer's own keys, so one peer's connection cannot replay another's frames.
 */
export class GroupSFrameKeys {
  readonly #sender = new SFrameSender();
  readonly #receivers = new Map<string, SFrameReceiver>();
  #sending = false;
  #closed = false;

  get sending(): boolean { return this.#sending; }

  async send(kid: bigint, base: Bytes): Promise<void> {
    if (this.#closed) {
      base.fill(0);
      throw new Error("Group call keys closed");
    }
    await this.#sender.install(kid, base);
    this.#sending = true;
  }

  async receive(sender: string, kid: bigint, base: Bytes): Promise<void> {
    let receiver = this.#receivers.get(sender);
    if (this.#closed || !DEVICE.test(sender) || (!receiver && this.#receivers.size >= GROUP_MAX_SENDERS)) {
      base.fill(0);
      throw new Error("Invalid group call sender");
    }
    if (!receiver) {
      receiver = new SFrameReceiver();
      this.#receivers.set(sender, receiver);
    }
    await receiver.install(kid, base, GROUP_RECEIVE_OVERLAP_MS);
  }

  /** The device left or lost membership: its keys are dropped at once, with no overlap. */
  forget(sender: string): void {
    this.#receivers.get(sender)?.close();
    this.#receivers.delete(sender);
  }

  knows(sender: string): boolean { return this.#receivers.has(sender); }

  seal(frame: Bytes): Promise<Bytes | undefined> {
    return this.#sender.seal(frame);
  }

  open(sender: string, frame: Bytes): Promise<ArrayBuffer | undefined> {
    const receiver = this.#receivers.get(sender);
    return receiver ? receiver.open(frame) : Promise.resolve(undefined);
  }

  close(): void {
    this.#closed = true;
    this.#sending = false;
    this.#sender.close();
    for (const receiver of this.#receivers.values()) receiver.close();
    this.#receivers.clear();
  }
}
