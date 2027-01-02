// SPDX-License-Identifier: MPL-2.0
// "Get it on Google Play" for someone in an Android browser on the official site. Only an offer: nothing redirects and the web
// app carries on (ADR-0178: no store listing is ever required). The store opens in a new tab, so this tab keeps the link it was
// opened with. That link does not go to the store or the app by itself (it is the invitation's secret); the person taps it again
// after installing, which opens the app, or copies it here and uses the app's "I have an invite".
import { useState } from "react";
import { Button, Text } from "@om/ui";
import { hostBridge } from "@om/web-platform";
import { playOfferCopy as c } from "../copy/en";
import { currentLanguage } from "../i18n/i18n";
import { isCopyOrigin } from "../official";
import badgeEn from "./badges/en.png";
import badgeEs from "./badges/es-419.png";
import badgeZh from "./badges/zh-cn.png";
import { openedLink } from "./openedLink";
import { isAndroidBrowserTab } from "./useInstall";
import "./playOffer.css";

// A navigation link, never fetched; built from its parts like the project links (core/supportShare.ts).
export const PLAY_URL = ["https", "play.google.com/store/apps/details?id=app.omchat"].join("://");

/** An Android browser tab: not the Home Screen app, not a WebView (which the OM app is), and not a copy of the site. */
export const offersPlay = (): boolean =>
  isAndroidBrowserTab() && hostBridge() === undefined && !/; wv\)/.test(navigator.userAgent) && !isCopyOrigin(window.location.origin);

export function PlayOffer() {
  const [copied, setCopied] = useState<boolean | null>(null);
  if (!offersPlay()) return null;
  const link = openedLink();
  const badge = { en: badgeEn, es: badgeEs, "zh-Hans": badgeZh }[currentLanguage()];
  const copy = (words: string): void => {
    void Promise.resolve().then(() => navigator.clipboard.writeText(words)).then(() => { setCopied(true); }, () => { setCopied(false); });
  };
  return (
    <div className="om-play">
      <a className="om-play__badge" href={PLAY_URL} target="_blank" rel="noopener noreferrer">
        <img src={badge} alt={c.badge} width="155" height="60" />
      </a>
      {link === null ? null : (
        <>
          <Text as="p" size="sm" tone="secondary">{c.keepLink}</Text>
          <Button variant="quiet" onClick={() => { copy(link); }}>{c.copy}</Button>
          {copied === null ? null : <p className="om-play__said" role="status">{copied ? c.copied : c.failed}</p>}
        </>
      )}
      <p className="om-play__mark">{c.trademark}</p>
    </div>
  );
}
