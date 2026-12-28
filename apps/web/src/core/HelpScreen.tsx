// Settings > Help and about, the "Get help" part: report a problem, suggest an idea, see what others reported, report a security
// problem privately. All go to GitHub, which is public, so the page says what never to paste (behind its info button). A problem
// report opens GitHub's form already filled in with the version, the build and a coarse device (browser and system family, and
// whether OM is installed); the person can edit or delete any of it. Nothing is sent by OM itself: the browser opens the form
// (ADR-0340). The diagnostic log is shown here first and copied only when the person asks (diagLog.ts, CONSTITUTION C-31).
import { useState } from "react";
import { Button, Icon, InfoMore, Text, type IconName } from "@om/ui";
import { agentCopy, helpCopy as c } from "../copy/en";
import { diagLines, diagLog as defaultLog, type DiagLog } from "./diagLog";
import { Tiered } from "./settingsTiers";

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

/** Whether OM runs from its own icon (installed) rather than a browser tab; undefined where the browser cannot say. */
export const runsInstalled = (): boolean | undefined => {
  try { return globalThis.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true; } catch { return undefined; }
};

/** What the problem form is filled in with: version, build and device. Each is a visible, editable field on GitHub's form. */
export interface ReportFacts { readonly version: string; readonly build?: string; readonly platform?: string; readonly installed?: boolean }

/** A report link that opens the form already filled in. Other links (ideas, the list, the private security form) stay as they are. */
export const withVersion = (url: string, version: string, platform?: string, more: Omit<ReportFacts, "version" | "platform"> = {}): string => {
  const u = new URL(url);
  if (u.searchParams.has("template")) {
    u.searchParams.set("version", version);
    if (more.build !== undefined) u.searchParams.set("build", more.build);
    if (platform !== undefined) u.searchParams.set("device", more.installed === true ? `${platform}, installed app` : platform);
  }
  return u.toString();
};

/** Each row's glyph: its own, never repeated elsewhere in Settings; the security report is tinted as a warning. */
export const HELP_ICONS: Readonly<Record<keyof typeof c.actions, IconName>> = { problem: "bug", idea: "lightbulb", browse: "eye", security: "shieldX" };

export function HelpScreen({ version = appVersion(), build = appBuild(), platform = platformLabel(), installed = runsInstalled(), log = defaultLog, copyText }: {
  readonly version?: string; readonly build?: string; readonly platform?: string; readonly installed?: boolean | undefined;
  readonly log?: DiagLog; readonly copyText?: (text: string) => Promise<boolean>;
}) {
  const keys = Object.keys(c.actions) as (keyof typeof c.actions)[];
  return (
    <section className="om-lock" aria-labelledby="om-help-h">
      <Tiered setting="help.report">
        <Text as="h1" size="xl" weight="bold" id="om-help-h">{c.heading}</Text>
        <InfoMore label={c.infoLabel} line={c.intro} more={[c.public, c.privacy]} />
        <ul className="om-menu__list om-help__list">
          {keys.map((k) => {
            const row = c.actions[k];
            return (
              <li key={k}>
                <a className="om-menu__row" data-tint={k === "security" ? "warning" : undefined} href={withVersion(row.url, version, platform, { build, ...(installed === undefined ? {} : { installed }) })} target="_blank" rel="noopener noreferrer">
                  <span className="om-menu__icon" aria-hidden="true"><Icon name={HELP_ICONS[k]} size={22} /></span>
                  <span className="om-menu__text"><span className="om-menu__title">{row.title}</span><span className="om-menu__hint">{row.hint}</span></span>
                  <span className="om-visually-hidden">{c.newTab}</span>
                  <Icon name="external" size={18} />
                </a>
              </li>
            );
          })}
        </ul>
        <Text as="p" size="sm" tone="secondary">{agentCopy.help}</Text>
      </Tiered>
      <Tiered setting="help.diagnosticLog"><DiagnosticLog log={log} version={version} build={build} platform={platform} installed={installed} {...(copyText === undefined ? {} : { copyText })} /></Tiered>
    </section>
  );
}

/**
 * "Add a diagnostic log": the recent events this browser kept (cleaned as they were kept), with the version, build and device on
 * top. Shown in full before anything is copied; Copy puts it on the clipboard for the person to paste into their report; Clear
 * empties it. Nothing is sent by OM.
 */
export function DiagnosticLog({ log, version, build, platform, installed, copyText }: {
  readonly log: DiagLog; readonly version: string; readonly build: string; readonly platform: string; readonly installed: boolean | undefined;
  readonly copyText?: (text: string) => Promise<boolean>;
}) {
  const d = c.log;
  const [open, setOpen] = useState(false);
  const [said, setSaid] = useState<"no" | "copied" | "failed" | "cleared">("no");
  const [tick, setTick] = useState(0);
  const events = open ? log.events() : [];
  const text = [d.header(version, build, platform, installed), "", ...(events.length === 0 ? [d.empty] : diagLines(events))].join("\n");
  const copy = async (): Promise<void> => {
    let ok: boolean;
    try { ok = copyText !== undefined ? await copyText(text) : (await navigator.clipboard.writeText(text), true); } catch { ok = false; }
    setSaid(ok ? "copied" : "failed");
  };
  return (
    <div className="om-settings__group" data-tick={tick}>
      <ul className="om-menu__list">
        <li>
          <button type="button" className="om-menu__row" aria-expanded={open} onClick={() => { setOpen((v) => !v); setSaid("no"); }}>
            <span className="om-menu__icon" aria-hidden="true"><Icon name="log" size={22} /></span>
            <span className="om-menu__text"><span className="om-menu__title">{d.title}</span><span className="om-menu__hint">{d.hint}</span></span>
            <Icon name="chevron" size={20} />
          </button>
        </li>
      </ul>
      {open ? (
        <div className="om-stack">
          <Text as="p" size="sm" tone="secondary">{d.intro}</Text>
          <pre className="om-diag" tabIndex={0} aria-label={d.title}>{text}</pre>
          <div className="om-onb__actions">
            <Button variant="primary" onClick={() => { void copy(); }}>{d.copy}</Button>
            <Button variant="quiet" onClick={() => { log.clear(); setSaid("cleared"); setTick((n) => n + 1); }}>{d.clear}</Button>
          </div>
          {said === "no" ? null : <p role="status">{said === "copied" ? d.copied : said === "failed" ? d.copyFailed : d.cleared}</p>}
        </div>
      ) : null}
    </div>
  );
}
