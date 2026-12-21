// The diagnostic log (ADR-UIUX-0019 amendment, 2026-12-21; CONSTITUTION C-31: diagnostics stay local, redacted and exported only by
// the person). A small ring of recent app events kept in this browser: which part of the app was opened, start-up, going on or off
// line, notification results and errors. Nothing is ever sent. The person sees the whole log first (Settings > Help and about) and
// copies it into a report only if they want to.
//
// Safe by construction: an event is one of a fixed set of kinds, and its fields are short words, numbers or yes/no. Free text exists
// only in an error's message, and it is cleaned first: quoted text, web addresses, email and OM addresses, long numbers and anything
// that looks like a key or token are replaced, and it is cut short. A chat id or a name never reaches it, because no event carries one.

export type DiagKind = "start" | "open" | "online" | "offline" | "notifications" | "update" | "error";
export type DiagValue = string | number | boolean;
export interface DiagEvent { readonly at: string; readonly kind: DiagKind; readonly fields: Readonly<Record<string, DiagValue>> }

const KEY = "om.diag-log-v1";
/** How many events are kept: enough for the minutes before a problem, small enough to read. */
export const DIAG_MAX = 150;
const FIELD_MAX = 8;

/** A field value as it may be kept: a short plain word, a number or yes/no. Anything else becomes "…". */
const safeValue = (v: DiagValue): DiagValue => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
  return /^[A-Za-z0-9_.:/-]{1,40}$/.test(v) && !looksSecret(v) ? v : "…";
};
const looksSecret = (v: string): boolean => /[A-Za-z0-9+/_-]{20,}/.test(v) || /\d{6,}/.test(v);

/** Cleans free text (an error message): what is left names what went wrong, never who, what was said, or where. */
export function scrub(text: string): string {
  return text
    .replace(/[\r\n\t]+/g, " ")
    .replace(/(["'`\u201C\u2018]).*?(["'`\u201D\u2019])/g, "\u2026")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link]")
    .replace(/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, "[address]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
    .replace(/[A-Za-z0-9+/=_-]{20,}/g, "[key]")
    .replace(/\d{5,}/g, "[number]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

export interface DiagStore { get(): string | null; set(v: string): void; remove(): void }

/** This browser's own storage; every call may throw (blocked storage), and the log's callers catch it. */
const browserStore = (): DiagStore => {
  const s = (): Storage => globalThis.localStorage;
  return { get: () => { try { return s().getItem(KEY); } catch { return null; } }, set: (v) => { s().setItem(KEY, v); }, remove: () => { s().removeItem(KEY); } };
};

const parse = (raw: string | null): DiagEvent[] => {
  if (raw === null) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((e): e is DiagEvent => typeof e === "object" && e !== null && typeof (e as DiagEvent).at === "string" && typeof (e as DiagEvent).kind === "string" && typeof (e as DiagEvent).fields === "object").slice(-DIAG_MAX);
  } catch { return []; }
};

export function createDiagLog(store: DiagStore = browserStore(), now: () => Date = () => new Date()) {
  let memory: DiagEvent[] | null = null;
  const all = (): DiagEvent[] => { memory ??= parse(store.get()); return memory; };
  return {
    /** Adds one event. Fields beyond the first few, and values that are not short plain words, numbers or yes/no, are dropped or blanked. */
    add(kind: DiagKind, fields: Readonly<Record<string, DiagValue>> = {}): void {
      const clean: Record<string, DiagValue> = {};
      for (const [k, v] of Object.entries(fields).slice(0, FIELD_MAX)) if (/^[a-zA-Z]{1,20}$/.test(k)) clean[k] = kind === "error" && k === "message" && typeof v === "string" ? scrub(v) : safeValue(v);
      const next = [...all(), { at: now().toISOString().slice(0, 19) + "Z", kind, fields: clean }].slice(-DIAG_MAX);
      memory = next;
      try { store.set(JSON.stringify(next)); } catch { /* full or blocked: kept for this page only */ }
    },
    events(): readonly DiagEvent[] { return all(); },
    clear(): void { memory = []; try { store.remove(); } catch { /* nothing kept */ } },
  };
}
export type DiagLog = ReturnType<typeof createDiagLog>;

/** One line per event, oldest first: "2026-12-21T13:20:56Z open page=settings/help". */
export const diagLines = (events: readonly DiagEvent[]): string[] =>
  events.map((e) => [e.at, e.kind, ...Object.entries(e.fields).map(([k, v]) => (k === "message" ? `${k}: ${String(v)}` : `${k}=${String(v)}`))].join(" "));

/** The app's one log. */
export const diagLog = createDiagLog();

/** The first frame of an error's stack, as a file name and line only (no folders, no site). */
export const whereFrom = (stack: string | undefined): string | undefined => {
  const m = stack?.split("\n").map((l) => /([\w.-]+\.(?:js|ts|tsx|mjs)):(\d+)/.exec(l)).find((x) => x !== null);
  return m ? `${m[1] ?? ""}:${m[2] ?? ""}` : undefined;
};

/** Records start-up, going on and off line, and uncaught errors. Called once by the app's entry. */
export function startDiagLog(log: DiagLog = diagLog, version = "dev"): void {
  const g = globalThis as typeof globalThis & { addEventListener?: (t: string, f: (e: unknown) => void) => void };
  log.add("start", { version, online: typeof navigator === "undefined" ? true : navigator.onLine });
  if (typeof g.addEventListener !== "function") return;
  g.addEventListener("online", () => { log.add("online"); });
  g.addEventListener("offline", () => { log.add("offline"); });
  const error = (name: string, message: string, stack: string | undefined): void => {
    const where = whereFrom(stack);
    log.add("error", { name: /^[A-Za-z]{1,40}$/.test(name) ? name : "Error", message, ...(where === undefined ? {} : { where }) });
  };
  g.addEventListener("error", (e) => {
    const ev = e as { readonly error?: unknown; readonly message?: string };
    const err = ev.error instanceof Error ? ev.error : undefined;
    error(err?.name ?? "Error", err?.message ?? ev.message ?? "", err?.stack);
  });
  g.addEventListener("unhandledrejection", (e) => {
    const r = (e as { readonly reason?: unknown }).reason;
    if (r instanceof Error) error(r.name, r.message, r.stack); else error("Rejection", typeof r === "string" ? r : "", undefined);
  });
}
