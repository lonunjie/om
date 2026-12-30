// SPDX-License-Identifier: MPL-2.0
// The two screens a tester acts on (ADR-0461). A link alone does nothing: whoever wrote it chose the Beacon it names, so nothing is
// contacted or saved until the person presses "Start test".
import { useCallback, useState } from "react";
import { browserVaultEnv, createWebDeviceVault } from "@om/web-platform";
import { testerCopy } from "../copy/en";
import { createProfileRegistry } from "../core/registry";
import type { ProviderEnv } from "../core/providerConfig";
import { startTestCopy } from "./copy";
import { setPendingTestLink, type TestLink } from "./link";
import { TesterFrame, TesterWait } from "./screens";
import { forgetTester, joinAsTester } from "./tester";

/** A test link on a device that has not used OM: on "Start test" make the account, with no setup screen. Anywhere else it changes nothing. */
export function TesterStart({ env, link, fragment, chosen, onJoined }: { readonly env: ProviderEnv; readonly link: TestLink; readonly fragment: string; readonly chosen: boolean; readonly onJoined: () => void }) {
  const [state, setState] = useState<"ask" | "working" | "gone" | "not_fresh">("ask");
  const work = useCallback(async (): Promise<void> => {
    if (chosen || (await createProfileRegistry(env.indexedDB).list()).length > 0) { setState("not_fresh"); return; }
    const r = await joinAsTester(env, link, fragment);
    if (r === "unavailable") throw new Error("unavailable");
    if (r === "gone") setState("gone");
    else onJoined();
  }, [env, link, fragment, chosen, onJoined]);
  const leave = (): void => { setPendingTestLink(null); };
  if (state === "ask") return <TesterFrame {...startTestCopy} onAction={() => { setState("working"); }} onOther={leave} />;
  if (state === "gone") return <TesterFrame {...testerCopy.gone} />;
  if (state === "not_fresh") return <TesterFrame {...testerCopy.notFresh} onAction={leave} />;
  return <TesterWait work={work} />;
}

/** The test account is over. A new one from the same link starts at "Start test" again. */
export function TesterEnded({ env, link }: { readonly env: ProviderEnv; readonly link: string }) {
  return <TesterFrame {...testerCopy.ended} onAction={() => {
    const vault = browserVaultEnv("OM");
    if (vault === undefined) return;
    void forgetTester(env, createWebDeviceVault(vault), createProfileRegistry(env.indexedDB)).then((done) => {
      if (!done) return;
      setPendingTestLink(link);
      globalThis.location.reload();
    });
  }} />;
}
