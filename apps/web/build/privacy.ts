// SPDX-License-Identifier: MPL-2.0
// The privacy policy as a page of the web app (/privacy.html), made at build time from deploy/play-listing/PRIVACY_POLICY.md,
// the one text there is. Google asks for the policy on the app's own domain, linked from the home page. No script, and only
// what that file uses of Markdown: anything else stops the build rather than reaching the page half rendered.
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

const POLICY = new URL("../../../deploy/play-listing/PRIVACY_POLICY.md", import.meta.url);

const escape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Bold, code and links. A mail link is marked so that Cloudflare leaves it alone: rewriting it would add a script and break
 *  the signed digest of the page. */
const inline = (text: string): string =>
  escape(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\(((?:https:\/\/|mailto:)[^)\s]+)\)/g, (_, label: string, url: string) => {
      const a = `<a href="${url}" rel="noopener noreferrer">${label}</a>`;
      return url.startsWith("mailto:") ? `<!--email_off-->${a}<!--/email_off-->` : a;
    });

const cells = (row: string): string[] => row.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => inline(c.trim()));

export function renderPolicyBody(markdown: string): string {
  const out: string[] = [];
  for (const block of markdown.trim().split(/\n{2,}/)) {
    const lines = block.split("\n");
    const first = lines[0] ?? "";
    const heading = /^(#{1,3}) (.+)$/.exec(first);
    if (heading && lines.length === 1) {
      const level = String(heading[1]?.length ?? 1);
      out.push(`<h${level}>${inline(heading[2] ?? "")}</h${level}>`);
    } else if (first.startsWith("- ")) {
      const items = lines.reduce<string[]>((all, line) => {
        if (line.startsWith("- ")) all.push(line.slice(2));
        else if (line.startsWith("  ")) all.push(`${all.pop() ?? ""} ${line.trim()}`);
        else throw new Error(`privacy policy: not a list line: ${line}`);
        return all;
      }, []);
      out.push(`<ul>${items.map((i) => `<li>${inline(i)}</li>`).join("")}</ul>`);
    } else if (first.startsWith("|")) {
      const [head, rule, ...rows] = lines;
      if (head === undefined || rule === undefined || !/^\|[-| :]+\|$/.test(rule)) throw new Error("privacy policy: a table needs a header and a rule");
      out.push(`<table><thead><tr>${cells(head).map((c) => `<th scope="col">${c}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
    } else if (/^(#|>|\d+\. |\* |```)/.test(first)) {
      throw new Error(`privacy policy: this Markdown is not supported: ${first}`);
    } else {
      out.push(`<p>${inline(lines.join(" "))}</p>`);
    }
  }
  return out.join("\n");
}

export const renderPolicyPage = (markdown: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OM privacy policy</title>
<link rel="icon" href="/icons/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/privacy.css">
</head>
<body>
<nav><a href="/">OM</a></nav>
<main>
${renderPolicyBody(markdown)}
</main>
</body>
</html>
`;

const STYLE = `:root { color-scheme: light dark; }
body { margin: 0 auto; max-width: 42rem; padding: 1rem 1.25rem 3rem; font: 1rem/1.6 system-ui, sans-serif; overflow-wrap: break-word; }
nav a { font-weight: 700; text-decoration: none; }
h1, h2, h3 { line-height: 1.25; }
h2 { margin-top: 2rem; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid GrayText; padding: 0.35rem 0.6rem; text-align: left; vertical-align: top; }
`;

export const privacyPlugin = (): Plugin => ({
  name: "om-privacy-page",
  apply: "build",
  generateBundle() {
    this.addWatchFile(POLICY.pathname);
    this.emitFile({ type: "asset", fileName: "privacy.html", source: renderPolicyPage(readFileSync(POLICY, "utf8")) });
    this.emitFile({ type: "asset", fileName: "privacy.css", source: STYLE });
  },
});
