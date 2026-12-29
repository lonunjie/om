// The report a person builds from messages they pick (ADR-0436). Core reads and scopes it; this screen shows exactly what
// goes in, adds the person's own words, and saves or shares the file. OM sends nothing.
import { useEffect, useMemo, useRef, useState } from "react";
import type { ConversationId, EvidenceFile, EvidenceMessage, EvidencePackage, EvidenceView, MessageId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Sheet } from "../shell/layout/Sheet";
import { safeFileName, saveBytes } from "./Attachments";
import type { ConversationCopy } from "./copy";
import type { ConversationServices } from "./services";

type ReportCopy = ConversationCopy["report"];

/** One line of a name or a label: nothing in it may start a new line of the report. */
const oneLine = (s: string): string => s.replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu, " ").trim();

const joined = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** The names the files are saved under, unique and in the order of the report. */
const fileNames = (files: readonly EvidenceFile[], fallback: string): readonly string[] =>
  files.map((f, i) => `om-report-${String(i + 1)}-${safeFileName(f.name ?? undefined, fallback)}`);

/** What a message holds besides its text, one line each. */
function extras(m: EvidenceMessage, c: ReportCopy["file"]): string[] {
  return [
    ...(m.voice_note === true ? [c.voice] : []),
    ...(m.video_note === true ? [c.video] : []),
    ...(m.location === undefined ? [] : [c.location(oneLine([m.location.geo, m.location.label ?? ""].join(" ")))]),
    ...(m.shared_contact === undefined ? [] : [c.contact(oneLine(m.shared_contact))]),
    ...(m.link === undefined ? [] : [c.link(oneLine(m.link.url))]),
    ...(m.poll_options === undefined ? [] : [c.poll(m.poll_options.map(oneLine).join(", "))]),
    ...(m.attachments ?? []).map((a) => c.attached(oneLine(a.name ?? a.media_type), a.size)),
    ...(m.edited === true ? [c.edited] : []),
    ...(m.sent_by_agent === true ? [c.agent] : []),
    ...(m.not_sent === true ? [c.notSent] : []),
  ];
}

/** The saved file: readable first, then the same package for software. A message's words are indented, so none can pass for a header. */
export function reportText(pack: EvidencePackage, statement: string, saved: readonly string[], copy: ReportCopy): string {
  const c = copy.file;
  const out: string[] = [c.title, c.made(pack.created_at), ""];
  for (const item of pack.items) {
    if (item.kind === "conversation") {
      out.push(item.payload.type === "group" ? c.group(oneLine(item.payload.name)) : c.chat(oneLine(item.payload.name)));
      if (item.payload.other_account !== undefined) out.push(c.account(item.payload.other_account));
      if (statement !== "") out.push("", c.happened, ...statement.split(/\r?\n/).map((l) => `    ${l}`));
      out.push("", c.messages);
      continue;
    }
    const m = item.payload;
    const who = m.from_me ? c.me : oneLine(m.from_name ?? c.someone);
    out.push("", `${m.sent_at}  ${m.from_account === undefined || m.from_me ? who : c.writer(who, m.from_account)}`);
    if (m.text !== "") out.push(...m.text.split(/\r\n|\r|\n|\u2028|\u2029/).map((l) => `    ${l}`));
    out.push(...extras(m, c).map((l) => `  [${l}]`));
  }
  if (saved.length > 0) out.push("", c.savedWith(saved.map(oneLine).join(", ")));
  out.push("", c.privacy, "", c.software, JSON.stringify({ ...pack, ...(statement === "" ? {} : { reporter_statement: statement }), privacy_note: c.privacy }, null, 2), "");
  return out.join("\n");
}

type Got = { readonly bytes: Uint8Array; readonly type: string } | null;

/** Whether this device's share sheet takes these files. */
function canShareFiles(files: () => File[]): boolean {
  try { return typeof navigator.canShare === "function" && navigator.canShare({ files: files() }); } catch { return false; }
}

export function ReportSheet({ services, conversationId, messageIds, when, copy, onClose }: {
  readonly services: ConversationServices;
  readonly conversationId: ConversationId;
  readonly messageIds: readonly MessageId[];
  readonly when: (ms: number) => string;
  readonly copy: ReportCopy;
  /** `said` is the line to announce, or null when the person backed out. */
  readonly onClose: (said: string | null) => void;
}) {
  const [view, setView] = useState<EvidenceView | null>(null);
  const [failed, setFailed] = useState(false);
  const [temporary, setTemporary] = useState(false);
  const [statement, setStatement] = useState("");
  const [files, setFiles] = useState(false);
  // What was fetched, by message and attachment; `null` is one that could not be fetched.
  const [got, setGot] = useState<ReadonlyMap<string, Got>>(new Map());
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // The selection does not change while the sheet is open; a new array each render must not read again.
  const picked = useRef(messageIds);
  useEffect(() => {
    let current = true;
    setView(null);
    setFailed(false);
    services.client.query({ kind: "GetEvidencePackage", ctx: services.ctx, conversationId, messageIds: picked.current, includeDisappearing: temporary }).then(
      (v) => { if (current) setView(v); },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [services, conversationId, temporary]);

  const key = (f: EvidenceFile): string => `${f.messageId}/${String(f.index)}`;
  const wanted = useMemo(() => (files && view !== null ? view.files : []), [files, view]);
  const missing = wanted.filter((f) => !got.has(key(f)));
  const fetching = missing.length > 0;
  // Only after the person asks: fetching a file can show its sender when it was fetched.
  const next = missing[0];
  useEffect(() => {
    if (next === undefined) return;
    let current = true;
    const api = services.client.attachments;
    const run = async (): Promise<Got> => {
      if (api === undefined) return null;
      const parts: Uint8Array[] = [];
      for (let at = 0; at < next.count; at += 1) {
        const r = await api.open(services.ctx, next.messageId, next.index + at);
        if (!r.ok) return null;
        parts.push(r.bytes);
      }
      return { bytes: parts.length === 1 && parts[0] !== undefined ? parts[0] : joined(parts), type: next.mediaType };
    };
    void run().catch(() => null).then((result) => { if (current && alive.current) setGot((now) => new Map(now).set(key(next), result)); });
    return () => { current = false; };
  }, [services, next?.messageId, next?.index]);

  const messages = view === null ? [] : view.package.items.flatMap((i) => (i.kind === "message" ? [i.payload] : []));
  const conversation = view?.package.items.find((i) => i.kind === "conversation")?.payload;
  const names = fileNames(wanted, copy.file.fallback);
  const have = wanted.flatMap((f, i) => {
    const file = got.get(key(f));
    const name = names[i];
    return file === null || file === undefined || name === undefined ? [] : [{ name, bytes: file.bytes, type: file.type }];
  });
  const unfetched = wanted.filter((f) => got.get(key(f)) === null).length;
  const ready = view !== null && messages.length > 0 && !fetching && !busy;

  const parts = (): readonly { readonly name: string; readonly bytes: Uint8Array; readonly type: string }[] => {
    if (view === null) return [];
    const text = reportText(view.package, statement.trim(), have.map((f) => f.name), copy);
    return [{ name: "om-report.txt", bytes: new TextEncoder().encode(text), type: "text/plain" }, ...have];
  };
  const save = async (): Promise<void> => {
    setFailed(false);
    setBusy(true);
    for (const part of parts()) {
      const out = await saveBytes(part.bytes, part.name);
      if (!alive.current) return;
      if (out === false || out === "failed") { setBusy(false); setFailed(true); return; }
      if (out === "cancelled") { setBusy(false); return; }
    }
    onClose(copy.saved);
  };
  const asFiles = (): File[] => parts().map((p) => new File([p.bytes as Uint8Array<ArrayBuffer>], p.name, { type: p.type }));
  const shareable = ready && canShareFiles(asFiles);
  const share = (): void => {
    setFailed(false);
    // Called straight from the press: a share sheet opens only then.
    navigator.share({ files: asFiles() }).then(
      () => { if (alive.current) onClose(null); },
      (e: unknown) => { if (alive.current && !(e instanceof Error && e.name === "AbortError")) setFailed(true); },
    );
  };

  return (
    <Sheet title={copy.title} closeLabel={copy.cancel} onClose={() => { onClose(null); }}>
      <div className="om-report">
        <p data-sheet-initial="" tabIndex={-1}>{copy.sends}</p>
        <p className="om-report__note">{copy.proof}</p>
        {failed ? <p role="alert">{copy.failed}</p> : null}
        {view === null ? null : (
          <>
            {messages.length === 0 ? <p role="status">{copy.nothing}</p> : (
              <ul className="om-report__list">
                {messages.map((m) => (
                  <li key={m.id}>
                    <strong>{m.from_me ? copy.you : m.from_name ?? copy.someone}</strong> <time dateTime={m.sent_at}>{when(Date.parse(m.sent_at))}</time>
                    {m.text === "" ? null : <p dir="auto">{m.text}</p>}
                    {extras(m, copy.file).map((line, i) => <p key={i} className="om-report__note">{line}</p>)}
                  </li>
                ))}
              </ul>
            )}
            {messages.length === 0 ? null : <p className="om-report__note">{conversation?.type === "group" ? copy.idsGroup : copy.idsDirect}</p>}
            {view.leftOut.viewOnce > 0 ? <p className="om-report__note">{copy.viewOnce}</p> : null}
            {view.leftOut.unclassified > 0 ? <p className="om-report__note">{copy.unclassified(view.leftOut.unclassified)}</p> : null}
            {view.leftOut.unavailable > 0 ? <p className="om-report__note">{copy.unavailable(view.leftOut.unavailable)}</p> : null}
          </>
        )}
        {(view?.disappearing ?? 0) > 0 || temporary ? (
          <label className="om-report__choice">
            <input type="checkbox" checked={temporary} onChange={(e) => { setTemporary(e.target.checked); }} />
            <span>{copy.disappearing(view?.disappearing ?? 1)}<small>{copy.disappearingHint}</small></span>
          </label>
        ) : null}
        {view !== null && view.files.length > 0 ? (
          <label className="om-report__choice">
            <input type="checkbox" checked={files} onChange={(e) => { setFiles(e.target.checked); }} />
            <span>{copy.files(view.files.length)}<small>{copy.filesHint}</small></span>
          </label>
        ) : null}
        {fetching ? <p role="status">{copy.getting}</p> : null}
        {unfetched > 0 && !fetching ? <p role="status">{copy.filesFailed(unfetched)}</p> : null}
        <label className="om-report__statement">
          <span>{copy.statement}</span>
          <textarea rows={3} maxLength={2000} value={statement} onChange={(e) => { setStatement(e.target.value); }} />
        </label>
        <div className="om-edit__actions">
          <Button variant="primary" disabled={!ready} onClick={() => { void save(); }}>{copy.save}</Button>
          {shareable ? <Button onClick={share}>{copy.share}</Button> : null}
          <Button variant="quiet" onClick={() => { onClose(null); }}>{copy.cancel}</Button>
        </div>
      </div>
    </Sheet>
  );
}
