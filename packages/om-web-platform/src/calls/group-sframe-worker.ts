// The media worker of a group call (ADR-0293, ADR-0300 rule 3). Keys arrive from the page, which takes them from Core.
import { GroupSFrameKeys } from "./group-sframe";

type Bytes = Uint8Array<ArrayBuffer>;

export type GroupSFrameCommand =
  | { readonly send: { readonly kid: bigint; readonly base: Bytes } }
  | { readonly receive: { readonly sender: string; readonly kid: bigint; readonly base: Bytes } }
  | { readonly forget: string }
  /** Ask for one `media` fact per sender the next time a frame of theirs opens. */
  | { readonly watch: string };

export type GroupSFrameFact = "ready" | "keyed" | "failed" | { readonly media: string };

/** The options a page gives each RTCRtpScriptTransform: a receiving transform names the peer whose frames it carries. */
export type GroupSFrameTransformOptions = { readonly direction: "send" } | { readonly direction: "receive"; readonly sender: string };

interface EncodedFrame { data: ArrayBuffer }
interface TransformEvent extends Event {
  readonly transformer: {
    readonly options: GroupSFrameTransformOptions;
    readonly readable: ReadableStream<EncodedFrame>;
    readonly writable: WritableStream<EncodedFrame>;
  };
}

const keys = new GroupSFrameKeys();
const watching = new Set<string>();
let failed = false;

function fail(): void {
  if (failed) return;
  failed = true;
  keys.close();
  postMessage("failed" satisfies GroupSFrameFact);
}

addEventListener("message", (event: MessageEvent<GroupSFrameCommand>) => {
  const command = event.data;
  if ("watch" in command) {
    watching.add(command.watch);
  } else if ("forget" in command) {
    keys.forget(command.forget);
    watching.delete(command.forget);
  } else if ("send" in command) {
    if (failed) { command.send.base.fill(0); return; }
    void keys.send(command.send.kid, command.send.base).then(() => { postMessage("keyed" satisfies GroupSFrameFact); }).catch(fail);
  } else if ("receive" in command) {
    const { sender, kid, base } = command.receive;
    // A stale or malformed receiving key is dropped; it never ends the call for the other peers.
    if (failed) base.fill(0);
    else void keys.receive(sender, kid, base).catch(() => undefined);
  }
});

addEventListener("rtctransform", (event) => {
  const { options, readable, writable } = (event as TransformEvent).transformer;
  const transform = new TransformStream<EncodedFrame, EncodedFrame>({
    async transform(frame, controller) {
      const data = new Uint8Array(frame.data);
      const output = options.direction === "send" ? (await keys.seal(data))?.buffer : await keys.open(options.sender, data);
      if (output === undefined || failed) return;
      frame.data = output;
      controller.enqueue(frame);
      if (options.direction === "receive" && watching.delete(options.sender)) {
        postMessage({ media: options.sender } satisfies GroupSFrameFact);
      }
    },
  });
  // One connection's pipe ending (its peer left, its connection failed or was closed) ends only that pipe: the mesh or the
  // forwarded transport sees the connection's own state and retries or shows that peer as failed (call review C-6).
  // Only losing this device's sending key (`fail`) ends the call here.
  void readable.pipeThrough(transform).pipeTo(writable).catch(() => undefined);
});

postMessage("ready" satisfies GroupSFrameFact);
