import type { ReactNode } from "react";
import { CopyNotice } from "../CopyNotice.tsx";
import { landingCopy as c } from "../copy/en.ts";

export interface LandingProps {
  /** Wired in the running app. In the prerendered page nothing is wired: the button waits for the app to load. */
  readonly onGetStarted?: () => void;
  /** Dynamic install control (the prerendered page has none, only the static instructions). */
  readonly installSlot?: ReactNode;
  /** A second, quieter way in under the main button (the iPhone app's "I have an invite", ADR-UIUX-0029). */
  readonly underStart?: ReactNode;
  /** Shown above the page when this visit came from an invitation link (the running app only). */
  readonly inviteNotice?: { readonly heading: string; readonly body: string };
}

/** Marks emphasis in copy: **bold**, and [[blue]] for the words the page leans on. They can nest, as in **we are [[one]]**. */
const em = (text: string): ReactNode[] => text.split(/(\[\[.+?\]\])/).map((part, i) => (part.startsWith("[[") ? <strong key={i} className="om-landing__em">{part.slice(2, -2)}</strong> : part));
const rich = (text: string): ReactNode[] => text.split("**").map((part, i) => (i % 2 === 1 ? <strong key={i}>{em(part)}</strong> : em(part)));

/**
 * The OM mark, drawn here (not imported from om-ui) because the build renders this page to static HTML before any stylesheet or app code
 * exists. Same geometry as `OmMark` (identity spec sections 10 and 11); landing.css gives it the slow press-and-ripple.
 */
function LandingMark() {
  const ring = "M100 600a500 500 0 1 0 1000 0a500 500 0 1 0-1000 0ZM191.75 600a408.25 408.25 0 1 1 816.50 0a408.25 408.25 0 1 1-816.50 0Z";
  return (
    <svg className="om-landing__mark" viewBox="0 0 1200 1200" focusable="false" aria-hidden="true">
      <path className="om-landing__ripple om-landing__ripple--a" fillRule="evenodd" d={ring} />
      <path className="om-landing__ripple om-landing__ripple--b" fillRule="evenodd" d={ring} />
      <path className="om-landing__ring" fillRule="evenodd" d={ring} />
      <circle className="om-landing__dot" cx="600" cy="600" r="288.68" />
    </svg>
  );
}

/**
 * The landing page. It uses plain elements and no imports with side effects, because the build renders it to static
 * HTML inside index.html (see build/landing.ts); styling is landing.css, loaded by the entry point.
 */
export function Landing({ onGetStarted, installSlot, inviteNotice, underStart }: LandingProps) {
  return (
    <main className="om-landing" id="om-landing">
      <section className="om-landing__screen" aria-labelledby="om-landing-tagline">
        <div className="om-landing__center">
          <LandingMark />
          <h1 id="om-landing-tagline" className="om-landing__tagline">
            <span className="om-landing__sr">{c.taglines[0]}</span>
            <span className="om-landing__rotator" aria-hidden="true">{c.taglines.map((line) => <span key={line} className="om-landing__line">{line}</span>)}</span>
          </h1>
          {inviteNotice ? <p className="om-landing__invited-line"><strong>{inviteNotice.heading}</strong> {inviteNotice.body}</p> : null}
        </div>
        <div className="om-landing__bottom">
          <button type="button" className="om-landing__button" data-primary="true" onClick={onGetStarted}>{c.buttons[0]}</button>
          {underStart}
          <a className="om-landing__about-link" href="#om-about">{c.aboutLink}</a>
        </div>
      </section>

      <div className="om-landing__wrap om-landing__about" id="om-about">
        <header className="om-landing__topbar">
          <p className="om-landing__brand"><img className="om-landing__logo" src="/icons/icon.svg" alt="" width="32" height="32" />{c.brand} <span className="om-landing__beta">{c.beta}</span></p>
          <p className="om-landing__by"><a href={c.byline.url} rel="noopener noreferrer">{c.byline.label}</a></p>
        </header>

        <div className="om-landing__hero">
          <div>
            <h2 className="om-landing__headline">{c.headline}</h2>
            <p className="om-landing__lead">{c.lead}</p>
          </div>
          <div className="om-landing__chat" role="img" aria-label={c.chat.label}>
            {c.chat.incoming.map((m) => <p key={m} className="om-landing__bubble om-landing__bubble--other">{m}</p>)}
            <p className="om-landing__bubble om-landing__bubble--mine">{c.chat.reply}</p>
          </div>
        </div>

        <section aria-labelledby="om-landing-why-h">
          <h2 id="om-landing-why-h">{c.why.heading}</h2>
          <p className="om-landing__intro">{rich(c.why.intro)}</p>
          <ul className="om-landing__cards">
            {c.why.points.map((pt) => <li key={pt.title}><h3>{pt.title}</h3><p>{pt.body}</p></li>)}
          </ul>
          <p className="om-landing__intro om-landing__closing">{rich(c.why.closing)}</p>
        </section>

        <section aria-labelledby="om-landing-names-h">
          <h2 id="om-landing-names-h">{c.names.heading}</h2>
          <p className="om-landing__intro">{c.names.intro}</p>
          <ul className="om-landing__cards om-landing__cards--meanings">
            {c.names.items.map((it) => (
              <li key={it.title}>
                <h3>{it.title.split("*").map((part, i) => (i % 2 === 1 ? <b key={part}>{part}</b> : part))}</h3>
                <p>{it.body}{it.link ? <>{" "}<a href={it.link.url} rel="noopener noreferrer">{it.link.label}</a></> : null}</p>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="om-landing-install-h" id="install">
          <h2 id="om-landing-install-h">{c.install.heading}</h2>
          <p>{c.install.intro}</p>
          <ul>
            <li>{c.install.ios}</li>
            <li>{c.install.android}</li>
            <li>{c.install.desktop}</li>
          </ul>
          {installSlot}
          <div className="om-landing__cta">
            <button type="button" className="om-landing__button" onClick={onGetStarted}>
              {c.startUsing}
            </button>
          </div>
          <div className="om-landing__own" id="run-your-own">
            <h3 id="om-landing-self-h">{c.selfHost.heading}</h3>
            <p>{c.selfHost.body}</p>
            <p><a href={c.selfHost.link} rel="noopener noreferrer">{c.selfHost.linkLabel}</a></p>
          </div>
        </section>

        <section aria-labelledby="om-landing-security-h" id="security">
          <h2 id="om-landing-security-h">{c.security.heading}</h2>
          <p>{c.security.intro}</p>
          <ul>{c.security.points.map((p) => <li key={p}>{p}</li>)}</ul>
          <ul className="om-landing__links">{c.security.links.map((l) => <li key={l.url}><a href={l.url} rel="noopener noreferrer">{l.label}</a></li>)}</ul>
        </section>

        <section aria-labelledby="om-landing-follow-h">
          <h2 id="om-landing-follow-h">{c.follow.heading}</h2>
          <ul className="om-landing__follow">
            {c.follow.links.map((l) => (
              <li key={l.url}>
                <a href={l.url} rel="noopener noreferrer">
                  <svg aria-hidden="true" focusable="false"><use href={`/icons/social.svg#${l.icon}`} /></svg>{l.label}
                </a>
              </li>
            ))}
          </ul>
        </section>

        <footer className="om-landing__footer">
          <p>{c.footer.prefix}<a href={c.footer.seedlifeUrl} rel="noopener noreferrer">{c.footer.seedlife}</a>{c.footer.suffix}</p>
          {/* The file's own name, so the Android app serves the page too (ADR-0355); the web host shortens it to /privacy. */}
          <p><a href="/privacy.html">{c.footer.privacy}</a></p>
          <CopyNotice />
        </footer>
      </div>
    </main>
  );
}
