import { useEffect } from "react";
import { HomeScreenFirst } from "@om/ui";
import { androidHomeScreenCopy, onboardingCopy } from "../copy/en";
import { PlayOffer } from "./PlayOffer";
import { useInstall } from "./useInstall";

/** The Home Screen offer for an Android browser tab (ADR-UIUX-0022): one button when the browser can do it, else the three taps. */
export function AndroidHomeScreenFirst({ onDone }: { readonly onDone: () => void }) {
  const state = useInstall();
  const installed = state.kind === "installed";
  useEffect(() => { if (installed) onDone(); }, [installed, onDone]);
  return (
    <HomeScreenFirst
      copy={androidHomeScreenCopy} frame={onboardingCopy.frame} onContinueAnyway={onDone} stepIcons={["more", "plus", "chat"]}
      onInstall={state.kind === "promptable" ? state.install : undefined} footer={<PlayOffer />}
    />
  );
}
