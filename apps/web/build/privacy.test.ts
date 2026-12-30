// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPolicyBody, renderPolicyPage } from "./privacy.ts";

const policy = readFileSync(new URL("../../../deploy/play-listing/PRIVACY_POLICY.md", import.meta.url), "utf8");

describe("the privacy policy page", () => {
  const page = renderPolicyPage(policy);

  it("is made from the one policy text, with no script and nothing inline", () => {
    expect(page).toContain("<h1>OM privacy policy</h1>");
    expect(page).toContain("<h2>Files in your own storage</h2>");
    expect(page).toContain("<h3>Google Drive</h3>");
    expect(page).toContain("<code>drive.file</code>");
    expect(page).toContain('<th scope="col">Age</th>');
    expect(page).not.toMatch(/<script|style=|\son[a-z]+=|\*\*|\]\(/);
  });

  it("keeps every address out of Cloudflare's rewriting, which would break the signed digest", () => {
    expect(page).toContain("<!--email_off--><a href=\"mailto:");
    expect(page.replace(/<!--email_off-->.*?<!--\/email_off-->/g, "")).not.toContain("@");
  });

  it("refuses Markdown it cannot render and escapes what looks like HTML", () => {
    expect(() => renderPolicyBody("1. one")).toThrow();
    expect(() => renderPolicyBody("#### deep")).toThrow();
    expect(renderPolicyBody("a <b> & [x](javascript:alert)")).toBe("<p>a &lt;b&gt; &amp; [x](javascript:alert)</p>");
  });
});
