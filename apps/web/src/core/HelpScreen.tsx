// Settings > Help and feedback: where to report a problem or suggest an idea. Both go to GitHub issues, which are public, so the page
// says so and says what never to paste. The only things added to a report are the version number and a coarse platform (browser and
// system family, no versions), as visible parts of the link. Nothing is sent by OM itself: the person's browser opens the form (ADR-0340).
import { Icon, Text, type IconName } from "@om/ui";
import { helpCopy as c } from "../copy/en";

declare const __OM_VERSION__: string | undefined;
export const appVersion = (): string => (typeof __OM_VERSION__ === "string" ? __OM_VERSION__ : "dev");
declare const __OM_BUILD__: string | undefined;
/** The short git commit the build was made from ("unknown" outside a git checkout, "dev" in a unit test). */
export const appBuild = (): string => (typeof __OM_BUILD__ === "string" && __OM_BUILD__ !== "" ? __OM_BUILD__ : "dev");

/** The browser and system family only, never a version or anything finer: "Chrome on macOS". */
export const platformLabel = (ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string => {
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "another browser";
  const system = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "macOS"
    : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "another system";
  return `${browser} on ${system}`;
};

/** A report link that opens the form with the version (and, when given, the platform) already filled in. Other links stay as they are. */
export const withVersion = (url: string, version: string, platform?: string): string => {
  const u = new URL(url);
  if (u.searchParams.has("template")) {
    u.searchParams.set("version", version);
    if (platform !== undefined) u.searchParams.set("device", platform);
  }
  return u.toString();
};

export function HelpScreen({ version = appVersion(), platform = platformLabel() }: { readonly version?: string; readonly platform?: string }) {
  const rows: readonly { readonly icon: IconName; readonly row: { readonly title: string; readonly hint: string; readonly url: string } }[] = [
    { icon: "settings", row: c.actions.problem },
    { icon: "plus", row: c.actions.idea },
    { icon: "search", row: c.actions.browse },
    { icon: "shield", row: c.actions.security },
  ];
  return (
    <section className="om-lock" aria-labelledby="om-help-h">
      <Text as="h1" size="xl" weight="bold" id="om-help-h">{c.heading}</Text>
      <Text as="p">{c.intro}</Text>
      <ul className="om-menu__list om-help__list">
        {rows.map(({ icon, row }) => (
          <li key={row.url}>
            <a className="om-menu__row" href={withVersion(row.url, version, platform)} target="_blank" rel="noopener noreferrer">
              <span className="om-menu__icon" aria-hidden="true"><Icon name={icon} size={22} /></span>
              <span className="om-menu__text"><span className="om-menu__title">{row.title}</span><span className="om-menu__hint">{row.hint} {c.newTab}</span></span>
              <Icon name="chevron" size={20} />
            </a>
          </li>
        ))}
      </ul>
      <Text as="p" size="sm" role="note">{c.privacy}</Text>
      <Text as="p" size="sm" tone="secondary">{c.version(version)}</Text>
    </section>
  );
}
