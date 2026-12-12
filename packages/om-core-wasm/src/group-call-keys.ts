// SPDX-License-Identifier: MPL-2.0
import type { GroupCallKeyChange } from "@om/platform-api";
import { asGroupId } from "@om/platform-api";
import { toHex } from "./types";

/**
 * Reads the records `om_group_call_keys` hands over (ADR-0293; layout in crates/om-wasm/src/abi.rs), without the 4-byte length.
 * Each `base` is a fresh writable copy the media layer imports and clears; the caller wipes `bytes` afterwards. A malformed buffer
 * throws: Core wrote it, so that is a bug, not input to tolerate.
 */
export function parseGroupCallKeys(bytes: Uint8Array): GroupCallKeyChange[] {
  const out: GroupCallKeyChange[] = [];
  let at = 0;
  const take = (n: number): Uint8Array => {
    if (at + n > bytes.length) throw new Error("truncated group call keys");
    const slice = bytes.subarray(at, at + n);
    at += n;
    return slice;
  };
  const byte = (): number => take(1)[0] ?? 0;
  const kid = (): bigint => new DataView(take(8).slice().buffer).getBigUint64(0);
  while (at < bytes.length) {
    const tag = byte();
    const conversationId = asGroupId(toHex(take(byte())));
    const callId = toHex(take(16));
    if (tag === 1) {
      const k = kid();
      out.push({ kind: "send", conversationId, callId, kid: k, base: take(32).slice() });
    } else if (tag === 2) {
      const sender = toHex(take(16));
      const k = kid();
      out.push({ kind: "receive", conversationId, callId, sender, kid: k, base: take(32).slice() });
    } else if (tag === 3) {
      out.push({ kind: "forget", conversationId, callId, sender: toHex(take(16)) });
    } else {
      throw new Error("unknown group call key record");
    }
  }
  return out;
}
