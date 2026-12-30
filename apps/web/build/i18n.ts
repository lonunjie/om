// The translation files (ADR-0462). The English lives in the copy files, in `t("key", "English")` calls; `en.json` is made from them
// and is the template Hosted Weblate reads. Every other language file holds the same keys, with "" for words not translated yet.
//
//   node apps/web/build/i18n.ts           check that the files match the copy
//   node apps/web/build/i18n.ts --write   bring the files up to date (new keys start empty, removed keys go)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
export const LOCALES_DIR = join(SRC, "i18n/locales");
export const TRANSLATIONS = ["es", "zh-Hans"] as const;

export type Strings = Record<string, string>;

/** Every `t("key", "English")` in one source file. */
export function collect(file: string, source: string, into: Strings, problems: string[]): void {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t") {
      const [key, english] = node.arguments;
      if (key !== undefined && ts.isStringLiteralLike(key) && english !== undefined && ts.isStringLiteralLike(english)) {
        if (key.text in into && into[key.text] !== english.text) problems.push(`${file}: the key ${key.text} has two different English texts`);
        into[key.text] = english.text;
      } else problems.push(`${file}: t() needs a written key and written English: ${node.getText(tree)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
}

export function english(): { strings: Strings; problems: string[] } {
  const strings: Strings = {};
  const problems: string[] = [];
  const dir = join(SRC, "copy");
  for (const name of readdirSync(dir).filter((n) => /\.ts$/.test(n) && !/\.test\.ts$/.test(n)).sort()) collect(`copy/${name}`, readFileSync(join(dir, name), "utf8"), strings, problems);
  return { strings, problems };
}

const names = (text: string): string => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join(" ");

/** What is wrong with one language file against the English. */
export function compare(language: string, template: Strings, translated: Strings): string[] {
  const out: string[] = [];
  for (const [key, text] of Object.entries(template)) {
    const value = translated[key];
    if (value === undefined) out.push(`${language}: missing key ${key}`);
    else if (value !== "" && names(value) !== names(text)) out.push(`${language}: ${key} must keep the placeholders "${names(text)}"`);
  }
  for (const key of Object.keys(translated)) if (!(key in template)) out.push(`${language}: unknown key ${key}`);
  return out;
}

export const readLocale = (language: string): Strings => JSON.parse(readFileSync(join(LOCALES_DIR, `${language}.json`), "utf8")) as Strings;
const writeLocale = (language: string, strings: Strings): void => { writeFileSync(join(LOCALES_DIR, `${language}.json`), `${JSON.stringify(strings, null, 2)}\n`); };

export function check(): string[] {
  const { strings, problems } = english();
  const template = readLocale("en");
  if (JSON.stringify(template) !== JSON.stringify(strings)) problems.push("en.json does not match the copy: run node apps/web/build/i18n.ts --write");
  for (const language of TRANSLATIONS) problems.push(...compare(language, strings, readLocale(language)));
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--write")) {
    const { strings, problems } = english();
    if (problems.length > 0) { console.error(problems.join("\n")); process.exit(1); }
    writeLocale("en", strings);
    for (const language of TRANSLATIONS) {
      const old = readLocale(language);
      writeLocale(language, Object.fromEntries(Object.keys(strings).map((key) => [key, old[key] ?? ""])));
    }
  }
  const problems = check();
  if (problems.length > 0) { console.error(problems.join("\n")); process.exit(1); }
  const total = Object.keys(readLocale("en")).length;
  for (const language of TRANSLATIONS) console.log(`i18n: ${language} ${String(Object.values(readLocale(language)).filter((v) => v !== "").length)} of ${String(total)} translated`);
}
