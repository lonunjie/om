// Settings > Advanced (ADR-UIUX-0019): Diagnostics and "Edit all settings". Diagnostics are facts about this copy of OM, shown on
// the screen and copied only when the person asks; nothing is sent. "Edit all settings" lists every registered setting by its key,
// including Tier 4, with a one-line warning. It edits only plain per-device choices (how OM looks); every other key shows its value
// where the host can read it and opens its own page, so a lock, a protection level or a delivery change keeps its own explanation
// and confirmation and is never changed silently from a raw list.
import { useEffect, useState } from "react";
import { Icon, Button, Text } from "@om/ui";
import { appStrings as t } from "../copy/en";
import { SETTINGS_REGISTRY, settingEntry, type SettingKey } from "./settingsRegistry";
import { appBuild, appVersion, platformLabel } from "./HelpScreen";

const a = t.settingsAdvanced;

/** A value a raw row can show, and (for plain per-device choices only) change. */
export interface RawValue {
  readonly value: string;
  /** With both: the row offers a choice and a reset to default. */
  readonly choices?: readonly string[];
  readonly set?: (value: string) => void;
}
export type RawValues = Readonly<Partial<Record<SettingKey, RawValue>>>;

export const rawDefault = (key: SettingKey): string => {
  const e = settingEntry(key);
  return e !== undefined && "default" in e ? String(e.default) : "";
};

export function EditAllSettings({ isOn, values, onOpen }: {
  /** Whether this app offers the setting (a page or section the host does not supply is left out). */
  readonly isOn: (key: SettingKey) => boolean;
  readonly values: RawValues;
  readonly onOpen: (key: SettingKey) => void;
}) {
  const [query, setQuery] = useState("");
  // Asked each time the list is opened: one wrong value here can change how OM protects or notifies.
  const [accepted, setAccepted] = useState(false);
  const terms = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
  const rows = SETTINGS_REGISTRY.filter((e) => isOn(e.key)).filter((e) => {
    const text = `${e.key} ${t.settingsNames[e.key]} ${t.settingsWords[e.key]} ${t.settingsPages[e.page].title}`.toLowerCase();
    return terms.every((w) => text.includes(w));
  });
  if (!accepted) {
    return (
      <section className="om-lock om-raw" aria-labelledby="om-raw-h">
        <div className="om-raw__warning">
          <span className="om-lock__icon" aria-hidden="true"><Icon name="info" size={22} /></span>
          <div className="om-lock__text">
            <Text as="h2" size="lg" weight="bold" id="om-raw-h">{a.editAll.heading}</Text>
            <Text as="p" size="sm">{a.editAll.warning}</Text>
          </div>
        </div>
        <div className="om-onb__actions"><Button onClick={() => { setAccepted(true); }}>{a.editAll.accept}</Button></div>
      </section>
    );
  }
  return (
    <section className="om-lock om-raw" aria-labelledby="om-raw-h">
      <Text as="h2" size="lg" weight="bold" id="om-raw-h">{a.editAll.heading}</Text>
      <Text as="p" size="sm" role="note">{a.editAll.warning}</Text>
      <label className="om-search">
        <span className="om-visually-hidden">{a.editAll.search}</span>
        <input
          type="search" className="om-search__input" value={query} placeholder={a.editAll.search}
          autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onChange={(e) => { setQuery(e.target.value); }} onKeyDown={(e) => { if (e.key === "Escape") setQuery(""); }}
        />
      </label>
      {rows.length === 0 ? <p role="status">{a.editAll.none(query.trim())}</p> : (
        <ul className="om-raw__list">
          {rows.map((e) => {
            const raw = values[e.key];
            const def = rawDefault(e.key);
            const editable = raw?.set !== undefined && raw.choices !== undefined;
            const id = `om-raw-${e.key.replace(/\W/g, "-")}`;
            return (
              <li key={e.key} className="om-raw__row" data-raw-key={e.key}>
                <div className="om-raw__head">
                  <code className="om-raw__key" id={id}>{e.key}</code>
                  <span className="om-raw__where">{t.settingsNames[e.key]} · {a.editAll.onPage(t.settingsPages[e.page].title)} · {a.editAll.tier(e.tier)}</span>
                </div>
                {e.kind === "action" ? <span className="om-raw__value">{a.editAll.actionKind}</span> : (
                  <dl className="om-raw__values">
                    <div><dt>{a.editAll.current}</dt><dd>{editable ? (
                      <select className="om-raw__select" aria-labelledby={id} value={raw.value} onChange={(ev) => { raw.set?.(ev.target.value); }}>
                        {raw.choices.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    ) : <code>{raw?.value ?? a.editAll.noValue}</code>}</dd></div>
                    <div><dt>{a.editAll.default}</dt><dd><code>{def}</code></dd></div>
                  </dl>
                )}
                <div className="om-raw__actions">
                  {editable ? (
                    raw.value === def ? <span className="om-raw__value">{a.editAll.isDefault}</span>
                      : <Button onClick={() => { raw.set?.(def); }} aria-describedby={id}>{a.editAll.reset}</Button>
                  ) : null}
                  {e.page === "advanced" ? null : <Button variant="quiet" onClick={() => { onOpen(e.key); }} aria-describedby={id}>{a.editAll.open}</Button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const yesNo = (v: boolean | undefined): string => (v === undefined ? a.diagnostics.unknown : v ? a.diagnostics.yes : a.diagnostics.no);
const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** The lines of the diagnostics block: coarse facts only, no names, addresses, keys or chat data. */
export function diagnosticsLines(facts: { readonly version: string; readonly build: string; readonly platform: string; readonly installed: boolean | undefined; readonly online: boolean | undefined; readonly offlineReady: boolean | undefined; readonly storageBytes: number | undefined; readonly theme: string | undefined }): string[] {
  const l = a.diagnostics.lines;
  return [
    `${l.version}: ${facts.version}`,
    `${l.build}: ${facts.build}`,
    `${l.platform}: ${facts.platform}`,
    `${l.installed}: ${yesNo(facts.installed)}`,
    `${l.online}: ${yesNo(facts.online)}`,
    `${l.offlineReady}: ${yesNo(facts.offlineReady)}`,
    `${l.storage}: ${facts.storageBytes === undefined ? a.diagnostics.unknown : megabytes(facts.storageBytes)}`,
    `${l.theme}: ${facts.theme ?? a.diagnostics.unknown}`,
  ];
}

const standalone = (): boolean | undefined => {
  try { return globalThis.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true; } catch { return undefined; }
};

export function Diagnostics({ theme, copyText }: { readonly theme?: string; readonly copyText?: (text: string) => Promise<boolean> }) {
  const [storageBytes, setStorageBytes] = useState<number | undefined>(undefined);
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  useEffect(() => {
    let live = true;
    try { navigator.storage.estimate().then((e) => { if (live && typeof e.usage === "number") setStorageBytes(e.usage); }, () => undefined); } catch { /* no storage estimate in this browser */ }
    return () => { live = false; };
  }, []);
  const lines = diagnosticsLines({
    version: appVersion(), build: appBuild(), platform: platformLabel(), installed: standalone(),
    online: typeof navigator === "undefined" ? undefined : navigator.onLine,
    offlineReady: typeof navigator === "undefined" || !("serviceWorker" in navigator) ? undefined : navigator.serviceWorker.controller !== null,
    storageBytes, theme,
  });
  const text = lines.join("\n");
  const copy = async (): Promise<void> => {
    let ok: boolean;
    try { ok = copyText !== undefined ? await copyText(text) : (await navigator.clipboard.writeText(text), true); } catch { ok = false; }
    setCopied(ok ? "yes" : "failed");
  };
  return (
    <section className="om-lock" aria-labelledby="om-diag-h">
      <Text as="h2" size="lg" weight="bold" id="om-diag-h">{a.diagnostics.heading}</Text>
      <Text as="p" size="sm" tone="secondary">{a.diagnostics.intro}</Text>
      <pre className="om-diag" tabIndex={0} aria-label={a.diagnostics.heading}>{text}</pre>
      <div className="om-onb__actions"><Button onClick={() => { void copy(); }}>{a.diagnostics.copy}</Button></div>
      {copied === "no" ? null : <p role="status">{copied === "yes" ? a.diagnostics.copied : a.diagnostics.copyFailed}</p>}
    </section>
  );
}
