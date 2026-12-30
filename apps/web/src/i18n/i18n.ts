// The language of OM's words (ADR-0462). English stays written in the copy files; every string there goes through `t(key, english)`,
// and another language is a flat JSON file of the same keys that Hosted Weblate edits. An empty or missing entry shows the English.
// The language follows the device unless one is chosen in Settings. It is loaded before the copy is built (top-level await below), so
// choosing another one starts OM again.

export const LANGUAGES = ["en", "es", "zh-Hans"] as const;
export type Language = (typeof LANGUAGES)[number];
/** Each language's own name, never translated: a person must be able to find theirs from any other. */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = { en: "English", es: "Español", "zh-Hans": "简体中文" };

export type Catalogue = Readonly<Record<string, string>>;

const LOADERS: Readonly<Record<Exclude<Language, "en">, () => Promise<{ default: Catalogue }>>> = {
  es: () => import("./locales/es.json", { with: { type: "json" } }),
  "zh-Hans": () => import("./locales/zh-Hans.json", { with: { type: "json" } }),
};

const STORE_KEY = "om.language";

const isLanguage = (value: unknown): value is Language => (LANGUAGES as readonly unknown[]).includes(value);

/** The language chosen on this device, or undefined to follow the device. */
export function chosenLanguage(): Language | undefined {
  try {
    const value = globalThis.localStorage.getItem(STORE_KEY);
    return isLanguage(value) ? value : undefined;
  } catch { return undefined; }
}

export function chooseLanguage(value: Language | undefined): void {
  try {
    if (value === undefined) globalThis.localStorage.removeItem(STORE_KEY);
    else globalThis.localStorage.setItem(STORE_KEY, value);
  } catch { /* storage is refused: the device's language stays */ }
}

/** The first of the device's languages OM has. Traditional Chinese is not offered Simplified text. */
export function deviceLanguage(preferred: readonly string[]): Language {
  for (const tag of preferred) {
    const lower = tag.toLowerCase();
    const base = lower.split("-")[0];
    if (base === "en" || base === "es") return base;
    if (base === "zh" && !/-(hant|tw|hk|mo)\b/.test(lower)) return "zh-Hans";
  }
  return "en";
}

let language: Language = "en";
let messages: Catalogue = {};

export function setCatalogue(next: Language, catalogue: Catalogue): void {
  language = next;
  messages = catalogue;
}

export const currentLanguage = (): Language => language;
/** The locale for dates and numbers: the language of the words around them. */
export const intlLocale = (): string => language;
/** For times that in English follow the device's own format, as they always have. */
export const timeLocale = (): string | string[] => (language === "en" ? [] : language);

/** The words for `key` in the current language, else `english`. `{name}` is filled from `values`. */
export function t(key: string, english: string, values?: Readonly<Record<string, unknown>>): string {
  const text = messages[key] || english;
  return values === undefined ? text : text.replace(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : all));
}

// Only in a page: the build also loads the copy under Node (the prerendered landing page) and must not follow its machine's locale.
const wanted = typeof window === "undefined" ? "en" : chosenLanguage() ?? deviceLanguage(navigator.languages);
if (wanted !== "en") {
  try {
    setCatalogue(wanted, (await LOADERS[wanted]()).default);
  } catch { /* the file could not be loaded: English */ }
}
if (typeof document !== "undefined") document.documentElement.lang = language;
