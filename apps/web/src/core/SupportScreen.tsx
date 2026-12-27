// Settings > Help and about: "What OM is made of" (ROADMAP, operator 2026-12-21) and "Support OM" (operator brief, 2026-12-21;
// docs/handoff/2026-12-21-support-om-section.md). Both are registered in settingsRegistry.ts (ADR-UIUX-0019). Support OM puts
// spreading the word first and money last; nothing is posted, sent or shared until the person presses a button, and every word
// of a post can be changed first.
import { useId, useState } from "react";
import { Button, Icon, Text, type IconName } from "@om/ui";
import { madeOfCopy as m, supportCopy as c } from "../copy/en";
import { Tiered } from "./settingsTiers";
import { PLACES, PROJECT_PAGE, PUBLIC_SITE, composePost, placeUrl, supportUrl, type Place } from "./supportShare";

/** Each row's own glyph; none repeats elsewhere in Settings (settingsIcons.test.ts). */
export const SUPPORT_ICONS = { madeOf: "layers", support: "heart", invite: "share", post: "megaphone", otherWays: "users", money: "sparkle" } as const satisfies Readonly<Record<string, IconName>>;

function DisclosureRow({ icon, title, hint, open, onToggle, tint }: { readonly icon: IconName; readonly title: string; readonly hint: string; readonly open: boolean; readonly onToggle: () => void; readonly tint?: "rose" }) {
  return (
    <ul className="om-menu__list">
      <li>
        <button type="button" className="om-menu__row" data-tint={tint} aria-expanded={open} onClick={onToggle}>
          <span className="om-menu__icon" aria-hidden="true"><Icon name={icon} size={22} /></span>
          <span className="om-menu__text"><span className="om-menu__title">{title}</span><span className="om-menu__hint">{hint}</span></span>
          <Icon name="chevron" size={20} />
        </button>
      </li>
    </ul>
  );
}

/** "What OM is made of": the app, your Beacon, your keys, in a few plain sentences each, and the beta line. */
export function MadeOf({ initiallyOpen = false }: { readonly initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const id = useId();
  return (
    <div className="om-settings__group">
      <DisclosureRow icon={SUPPORT_ICONS.madeOf} title={m.title} hint={m.hint} open={open} onToggle={() => { setOpen((v) => !v); }} />
      {open ? (
        <div className="om-stack om-madeof" role="region" aria-labelledby={`${id}-h`}>
          <Text as="h2" size="lg" weight="bold" id={`${id}-h`}>{m.title}</Text>
          <Text as="p">{m.intro}</Text>
          {m.parts.map((part) => (
            <section key={part.heading} className="om-stack">
              <Text as="h3" size="md" weight="bold">{part.heading}</Text>
              {part.body.map((line) => <Text as="p" key={line}>{line}</Text>)}
            </section>
          ))}
          <Text as="p" size="sm" tone="secondary">{m.beta}</Text>
        </div>
      ) : null}
    </div>
  );
}

type Said = { readonly kind: "none" } | { readonly kind: "status" | "alert"; readonly text: string };

/**
 * Support OM: one row with its heart, among the other rows of Help and about (operator, 2026-12-27), opening in place. `onInvite` opens the person's own invite (the usual invite sheet, with its link, copy and share); `share` is the
 * device's share sheet where there is one; `copyText` puts text on the clipboard. Each is left out where the host has none.
 */
export function SupportOm({ onInvite, share, copyText, random, open: initiallyOpen = null, money = supportUrl() }: {
  readonly onInvite?: () => void;
  readonly share?: (content: { readonly title: string; readonly text: string; readonly url: string }) => Promise<"shared" | "cancelled" | "failed">;
  readonly copyText?: (text: string) => Promise<boolean>;
  readonly random?: () => number;
  readonly open?: "post" | "otherWays" | null;
  readonly money?: string | null;
}) {
  const [shown, setShown] = useState(initiallyOpen !== null);
  const [open, setOpen] = useState<"post" | "otherWays" | null>(initiallyOpen);
  const [text, setText] = useState(() => composePost(random));
  const [said, setSaid] = useState<Said>({ kind: "none" });
  const fieldId = useId();
  const toggle = (which: "post" | "otherWays"): void => { setOpen((v) => (v === which ? null : which)); setSaid({ kind: "none" }); };
  const copy = async (done: string): Promise<void> => {
    let ok: boolean;
    try { ok = copyText !== undefined ? await copyText(text) : (await navigator.clipboard.writeText(text), true); } catch { ok = false; }
    setSaid(ok ? { kind: "status", text: done } : { kind: "alert", text: c.post.copyFailed });
  };
  const shareNow = async (): Promise<void> => {
    if (share === undefined) return;
    try {
      const res = await share({ title: c.post.title, text, url: PUBLIC_SITE });
      setSaid(res === "failed" ? { kind: "alert", text: c.post.shareFailed } : { kind: "none" });
    } catch { setSaid({ kind: "alert", text: c.post.shareFailed }); }
  };
  const empty = text.trim() === "";
  const placeButton = (place: Place) => {
    const url = placeUrl(place, text);
    if (url === null) {
      return <Button key={place.id} disabled={empty} onClick={() => { void copy(c.post.pasteIn(place.name)); }}>{place.name}</Button>;
    }
    return (
      <a key={place.id} className="om-button om-support__place" data-variant="secondary" href={empty ? undefined : url} aria-disabled={empty || undefined} target="_blank" rel="noopener noreferrer"
        onClick={(e) => { if (empty) { e.preventDefault(); return; } setSaid(place.kind === "link" ? { kind: "status", text: c.post.linkOnly(place.name) } : { kind: "none" }); }}>
        {place.name}<span className="om-visually-hidden"> {c.post.newTab}</span>
      </a>
    );
  };
  return (
    <Tiered setting="help.support">
      <div className="om-settings__group">
      <DisclosureRow icon={SUPPORT_ICONS.support} tint="rose" title={c.heading} hint={c.line} open={shown} onToggle={() => { setShown((v) => !v); }} />
      {!shown ? null : <div className="om-stack om-support">
      {c.more.map((line) => <Text as="p" size="sm" tone="secondary" key={line}>{line}</Text>)}
      {onInvite === undefined ? null : (
          <ul className="om-menu__list">
            <li>
              <button type="button" className="om-menu__row" onClick={onInvite}>
                <span className="om-menu__icon" aria-hidden="true"><Icon name={SUPPORT_ICONS.invite} size={22} /></span>
                <span className="om-menu__text"><span className="om-menu__title">{c.invite.title}</span><span className="om-menu__hint">{c.invite.hint}</span></span>
                <Icon name="chevron" size={20} />
              </button>
            </li>
          </ul>
      )}
      <div>
        <DisclosureRow icon={SUPPORT_ICONS.post} title={c.post.title} hint={c.post.hint} open={open === "post"} onToggle={() => { toggle("post"); }} />
        {open === "post" ? (
          <div className="om-stack om-support__post">
            <label htmlFor={fieldId}><Text as="span" weight="bold">{c.post.label}</Text></label>
            <textarea id={fieldId} className="om-support__text" rows={6} value={text} onChange={(e) => { setText(e.target.value); setSaid({ kind: "none" }); }} />
            <Text as="p" size="sm" tone="secondary">{c.post.noGuestPass}</Text>
            <div className="om-onb__actions">
              <Button onClick={() => { setText(composePost(random)); setSaid({ kind: "none" }); }}>{c.post.shuffle}</Button>
              {share === undefined ? null : <Button variant="primary" disabled={empty} onClick={() => { void shareNow(); }}><Icon name="share" size={20} />{c.post.share}</Button>}
              <Button disabled={empty} onClick={() => { void copy(c.post.copied); }}>{c.post.copy}</Button>
            </div>
            {empty ? <p role="status">{c.post.empty}</p> : null}
            <Text as="h3" size="md" weight="bold">{c.post.places}</Text>
            <div className="om-onb__actions om-support__places">{PLACES.filter((p) => p.main).map(placeButton)}</div>
            <details className="om-settings-more">
              <summary className="om-settings-more__summary"><span>{c.post.morePlaces}</span><Icon name="chevron" size={20} /></summary>
              <div className="om-onb__actions om-support__places">{PLACES.filter((p) => !p.main).map(placeButton)}</div>
            </details>
            {said.kind === "none" ? null : <p role={said.kind}>{said.text}</p>}
          </div>
        ) : null}
      </div>
      <div>
        <DisclosureRow icon={SUPPORT_ICONS.otherWays} title={c.otherWays.title} hint={c.otherWays.hint} open={open === "otherWays"} onToggle={() => { toggle("otherWays"); }} />
        {open === "otherWays" ? (
          <div className="om-stack">
            <ul className="om-support__ways">{c.otherWays.items.map((item) => <li key={item}>{item}</li>)}</ul>
            <a href={PROJECT_PAGE} target="_blank" rel="noopener noreferrer">{c.otherWays.project}<span className="om-visually-hidden"> {c.post.newTab}</span></a>
          </div>
        ) : null}
      </div>
      {money === null ? null : (
          <ul className="om-menu__list">
            <li>
              <a className="om-menu__row" href={money} target="_blank" rel="noopener noreferrer">
                <span className="om-menu__icon" aria-hidden="true"><Icon name={SUPPORT_ICONS.money} size={22} /></span>
                <span className="om-menu__text"><span className="om-menu__title">{c.money.title}</span><span className="om-menu__hint">{c.money.hint}</span></span>
                <span className="om-visually-hidden">{c.post.newTab}</span>
                <Icon name="external" size={18} />
              </a>
            </li>
          </ul>
      )}
      </div>}
      </div>
    </Tiered>
  );
}
