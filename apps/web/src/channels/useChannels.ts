// SPDX-License-Identifier: MPL-2.0
import { useSyncExternalStore } from "react";
import type { ChannelStore, ChannelsSnapshot } from "./types";

export function useChannels(store: ChannelStore): ChannelsSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
