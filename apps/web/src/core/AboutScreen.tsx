// Settings > Help and about, the "About this app" part (ADR-UIUX-0019 job 2): version and short build with a Copy button, the site
// that serves the app (CLIENTHOST_UPDATE_LIFECYCLE rule 4), Install OM while OM is not installed, What's new and the open-source
// licenses. The licenses are generated at build time (build/licenses.ts) and fetched only when asked for.
import { useState } from "react";
import { Button, Icon, Sheet, Text } from "@om/ui";
import { appStrings as t } from "../copy/en";
import type { InstallState } from "../install/useInstall";
import { notesFor } from "../update/whatsNew";
import { appBuild, appVersion } from "./HelpScreen";
import { Tiered } from "./settingsTiers";

const c = t.settingsAbout;

export function AboutApp({ install, copyText, version = appVersion(), build = appBuild(), host = typeof location === "undefined" ? "" : location.host }: {
  readonly install: InstallState;
  readonly copyText?: (text: string) => Promise<boolean>;
  readonly version?: string; readonly build?: string; readonly host?: string;
}) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const line = c.version(version, build);
  const copy = async (): Promise<void> => {
    let ok: boolean;
    try { ok = copyText !== undefined ? await copyText(line) : (await navigator.clipboard.writeText(line), true); } catch { ok = false; }
    setCopied(ok ? "yes" : "failed");
  };
  return (
    <section className="om-lock" aria-labelledby="om-about-h">
      <Tiered setting="help.version">
        <Text as="h2" size="lg" weight="bold" id="om-about-h">{c.heading}</Text>
        <Text as="p">{line}</Text>
        {host === "" ? null : <Text as="p" size="sm" tone="secondary">{c.servedBy(host)}</Text>}
        <div className="om-onb__actions"><Button onClick={() => { void copy(); }}>{c.copyVersion}</Button></div>
        {copied === "no" ? null : <p role="status">{copied === "yes" ? c.copied : c.copyFailed}</p>}
      </Tiered>
      {install.kind === "promptable" || install.kind === "ios-manual" ? (
        <Tiered setting="help.install">
          <ul className="om-menu__list">
            <li>
              {install.kind === "promptable" ? (
                <button type="button" className="om-menu__row" onClick={install.install}>
                  <span className="om-menu__icon" aria-hidden="true"><Icon name="download" size={22} /></span>
                  <span className="om-menu__text"><span className="om-menu__title">{c.install.title}</span><span className="om-menu__hint">{c.install.hint}</span></span>
                </button>
              ) : (
                <div className="om-menu__row">
                  <span className="om-menu__icon" aria-hidden="true"><Icon name="download" size={22} /></span>
                  <span className="om-menu__text"><span className="om-menu__title">{c.install.iosTitle}</span><span className="om-menu__hint">{c.install.iosHint}</span></span>
                </div>
              )}
            </li>
          </ul>
        </Tiered>
      ) : null}
      <Tiered setting="help.whatsNew"><WhatsNew version={version} /></Tiered>
      {/* The page the welcome screen links, so it stays reachable after setup (a store requires it in the app). Android shows it in
          OM's own window (multiple windows are off), where Back returns. */}
      <Tiered setting="help.privacy">
        <ul className="om-menu__list">
          <li>
            <a className="om-menu__row" href="/privacy.html" target="_blank" rel="noopener noreferrer">
              <span className="om-menu__text"><span className="om-menu__title">{c.privacy.title}</span><span className="om-menu__hint">{c.privacy.hint}</span></span>
              <Icon name="chevron" size={20} />
            </a>
          </li>
        </ul>
      </Tiered>
      <Tiered setting="help.licenses"><Licenses /></Tiered>
    </section>
  );
}

/** One line that opens (operator, 2026-12-27): the notes are there for whoever wants them. */
function WhatsNew({ version }: { readonly version: string }) {
  const notes = notesFor(version);
  return (
    <details className="om-settings-more">
      <summary className="om-settings-more__summary"><span>{c.whatsNew.heading(version)}</span><Icon name="chevron" size={20} /></summary>
      {notes.length === 0 ? <Text as="p" size="sm" tone="secondary">{c.whatsNew.none}</Text> : <ul className="om-whatsnew">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </details>
  );
}

type Loaded = { readonly k: "closed" } | { readonly k: "loading" } | { readonly k: "failed" } | { readonly k: "open"; readonly text: string };

/**
 * One row that opens the licences on a sheet of their own, closed with its button (operator, 2026-12-27). Fetched from this site
 * only when asked (`licenses.txt`, built from the real dependency tree), shown as plain text.
 */
export function Licenses({ fetchText = async () => { const r = await fetch("/licenses.txt"); if (!r.ok) throw new Error(String(r.status)); return r.text(); } }: { readonly fetchText?: () => Promise<string> }) {
  const [state, setState] = useState<Loaded>({ k: "closed" });
  const load = (): void => {
    setState({ k: "loading" });
    fetchText().then((text) => { setState((now) => (now.k === "closed" ? now : { k: "open", text })); }, () => { setState((now) => (now.k === "closed" ? now : { k: "failed" })); });
  };
  return (
    <>
      <ul className="om-menu__list">
        <li>
          <button type="button" className="om-menu__row" aria-haspopup="dialog" onClick={load}>
            <span className="om-menu__text"><span className="om-menu__title">{c.licenses.title}</span><span className="om-menu__hint">{c.licenses.hint}</span></span>
            <Icon name="chevron" size={20} />
          </button>
        </li>
      </ul>
      {state.k === "closed" ? null : (
        <Sheet title={c.licenses.title} closeLabel={c.licenses.close} onClose={() => { setState({ k: "closed" }); }}>
          {state.k === "open" ? <pre className="om-diag om-licenses" tabIndex={0} aria-label={c.licenses.label}>{state.text}</pre> : null}
          {state.k === "loading" ? <p role="status">{c.licenses.loading}</p> : null}
          {state.k === "failed" ? <><p role="alert">{c.licenses.failed}</p><Button onClick={load}>{c.licenses.retry}</Button></> : null}
        </Sheet>
      )}
    </>
  );
}
