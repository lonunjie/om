// SPDX-License-Identifier: MPL-2.0
/** Runs the app only while this window has its turn (`windowTurn.ts`), and says where OM is while another window has it. */
import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button, Text, ThemeProvider } from "@om/ui";
import { appStrings as t } from "../copy/en";
import { sessionBusy } from "../sw/busy";
import { appStopped } from "./appStopped";
import { readDisplay } from "./displayPrefs";
import { createWindowTurn, type ChannelLike, type WindowTurn } from "./windowTurn";

/** The turn of this page, for its whole life. */
export function browserWindowTurn(): WindowTurn {
  const nav = globalThis.navigator as { readonly locks?: LockManager };
  return createWindowTurn({
    locks: nav.locks,
    channel: () => (typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("om-window") as ChannelLike),
    page: document, win: window, busy: sessionBusy,
    settled: appStopped,
  });
}

export function OneWindow({ turn, children }: { readonly turn: WindowTurn; readonly children: ReactNode }) {
  // At once: when the turn ends, the app is taken away before anything else happens, so that what it still writes is waited for.
  const subscribe = useCallback((l: () => void) => turn.subscribe(() => { flushSync(l); }), [turn]);
  const state = useSyncExternalStore(subscribe, turn.state);
  if (state === "here") return children;
  if (state === "asking") return <Text>{t.coreLoading}</Text>;
  const d = readDisplay();
  return (
    <ThemeProvider appearance={d.appearance} textSize={d.textSize} density={d.density} motion={d.motion} wallpaper={d.wallpaper} feel={d.feel}>
      <main className="om-dev-fail">
        <Text as="h1">{t.otherWindow.heading}</Text>
        <Button onClick={turn.take}>{t.otherWindow.here}</Button>
      </main>
    </ThemeProvider>
  );
}
