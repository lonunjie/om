import { Fragment, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";
import { linked } from "./linkify";
import type { ConversationCopy } from "./copy";
import "./conversations.css";

/** RichTextV1 view model. Semantic nodes only: there is no HTML, style or script anywhere in the format. */
export type RichInline =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "emphasis" | "strong" | "underline" | "strikethrough" | "spoiler"; readonly children: readonly RichInline[] }
  | { readonly type: "code"; readonly text: string }
  | { readonly type: "link"; readonly destination: string; readonly children: readonly RichInline[] }
  | { readonly type: "mention"; readonly personId?: string; readonly label: string }
  | { readonly type: "custom_emoji"; readonly index: number; readonly fallbackText: string }
  | { readonly type: "attachment"; readonly name?: string };
export type RichBlock =
  | { readonly type: "paragraph" | "quote"; readonly children: readonly RichInline[] }
  | { readonly type: "code_block"; readonly text: string }
  | { readonly type: "list"; readonly ordered?: boolean; /** The typed number of each item of an ordered list. */ readonly values?: readonly number[]; readonly items: readonly (readonly (RichInline | RichBlock)[])[] };
export interface RichTextV1 { readonly version: 1; readonly blocks: readonly RichBlock[] }

export const plainTextToRichText = (text: string): RichTextV1 => ({
  version: 1,
  blocks: text.split(/\n{2,}/).map((p): RichBlock => ({ type: "paragraph", children: [{ type: "text", text: p }] })),
});

const MAX_DEPTH = 16;
const MAX_NODES = 2000;
const SAFE_PROTOCOLS: ReadonlySet<string> = new Set(["https:", "http:"]);

/** Only plain http(s) destinations without embedded credentials become anchors; anything else stays inert text. */
export function safeDestination(dest: unknown): string | null {
  if (typeof dest !== "string" || dest.length > 2048) return null;
  try {
    const u = new URL(dest);
    return SAFE_PROTOCOLS.has(u.protocol) && u.username === "" && u.password === "" ? u.href : null;
  } catch {
    return null;
  }
}

type Rec = Readonly<Record<string, unknown>>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

interface Budget { nodes: number; readonly emoji?: (index: number, fallback: string, interactive: boolean) => ReactNode }

/** Hidden words: covered, and unread by a screen reader, until the person asks. Nothing in them can be pressed until then. */
function Spoiler({ label, hidden, shown }: { readonly label: string; readonly hidden: ReactNode; readonly shown: ReactNode }): ReactNode {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  // The button goes away when pressed: focus stays with the words it uncovered.
  useEffect(() => { if (open) box.current?.focus({ preventScroll: true }); }, [open]);
  if (open) return <span ref={box} tabIndex={-1} className="om-richtext__spoiler" data-open="true">{shown}</span>;
  return (
    <button type="button" className="om-richtext__spoiler" aria-label={label} onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
      <span aria-hidden="true">{hidden}</span>
    </button>
  );
}

function renderNodes(v: unknown, depth: number, copy: ConversationCopy["richText"], b: Budget, interactive = true): ReactNode {
  if (!Array.isArray(v)) return null;
  return (v as readonly unknown[]).map((n, i) => <Fragment key={i}>{renderNode(n, depth, copy, b, interactive)}</Fragment>);
}

function renderNode(node: unknown, depth: number, copy: ConversationCopy["richText"], budget: Budget, interactive: boolean): ReactNode {
  if (depth > MAX_DEPTH || ++budget.nodes > MAX_NODES) return <span className="om-richtext__truncated">{copy.truncated}</span>;
  // Addresses in words are linked unless these words are already another link's label.
  if (typeof node === "string") return interactive ? linked(node, copy.opensExternally) : node;
  if (!isRec(node)) return null;
  const kids = (allowControls = interactive): ReactNode => renderNodes(node["children"], depth + 1, copy, budget, allowControls);
  switch (node["type"]) {
    case "text": return interactive ? linked(str(node["text"]), copy.opensExternally) : str(node["text"]);
    case "paragraph": return <p className="om-richtext__p">{kids()}</p>;
    case "emphasis": return <em>{kids()}</em>;
    case "strong": return <strong>{kids()}</strong>;
    case "underline": return <u>{kids()}</u>;
    case "strikethrough": return <s>{kids()}</s>;
    // Inside another link's words there is nothing to press: the words stay hidden.
    case "spoiler": return interactive ? <Spoiler label={copy.showHidden} hidden={kids(false)} shown={kids()} /> : <span>{"\u2022\u2022\u2022"}</span>;
    case "quote": return <blockquote className="om-richtext__quote"><p className="om-richtext__p">{kids()}</p></blockquote>;
    // Code is words only: nothing in it is linked or read as formatting. It scrolls sideways, so the keyboard can reach it.
    case "code_block": return <pre className="om-richtext__pre" tabIndex={0} dir="ltr"><code>{str(node["text"])}</code></pre>;
    case "code": return <code className="om-richtext__code">{str(node["text"])}</code>;
    case "mention": {
      const me = node["me"] === true;
      return <span className="om-richtext__mention" {...(me ? { "data-me": "true" } : {})}>@{str(node["label"])}{me ? <VisuallyHidden> {copy.mentionsYou}</VisuallyHidden> : null}</span>;
    }
    case "custom_emoji": {
      const index = node["index"];
      const fallback = str(node["fallbackText"]) || copy.unsupported;
      return typeof index === "number" && Number.isSafeInteger(index) && index >= 0 && budget.emoji !== undefined
        ? budget.emoji(index, fallback, interactive) : <bdi>{fallback}</bdi>;
    }
    case "attachment": return <span className="om-richtext__attachment" data-inert="true">{copy.attachment}{str(node["name"]) === "" ? "" : ` ${str(node["name"])}`}</span>;
    case "link": {
      const dest = safeDestination(node["destination"]);
      if (dest === null) return <span className="om-richtext__unsafe-link">{kids()} <span>{copy.unsafeLink}</span></span>;
      return (
        <span className="om-richtext__link">
          <a href={dest} rel="noopener noreferrer" target="_blank" referrerPolicy="no-referrer">{kids(false)}<VisuallyHidden> {copy.opensExternally}</VisuallyHidden></a>
          {" "}<span className="om-richtext__destination">({dest})</span>
        </span>
      );
    }
    case "list": {
      const items = Array.isArray(node["items"]) ? (node["items"] as readonly unknown[]) : [];
      const Tag = node["ordered"] === true ? "ol" : "ul";
      const values = node["ordered"] === true && Array.isArray(node["values"]) ? (node["values"] as readonly unknown[]) : [];
      const number = (i: number): { value?: number } => (Number.isSafeInteger(values[i]) ? { value: values[i] as number } : {});
      return <Tag className="om-richtext__list">{items.map((it, i) => <li key={i} {...number(i)}>{renderNodes(it, depth + 1, copy, budget, interactive)}</li>)}</Tag>;
    }
    default: {
      // Unknown node: show its text if it has any; never throw, never interpret.
      const t = str(node["text"]);
      return <span className="om-richtext__unknown">{t === "" ? copy.unsupported : t}</span>;
    }
  }
}

/** Renders untrusted RichTextV1 as React elements. Malformed or hostile input degrades to inert text. */
export function RichText({ doc, copy, emoji }: {
  readonly doc: unknown;
  readonly copy: ConversationCopy["richText"];
  readonly emoji?: Budget["emoji"];
}): ReactNode {
  const blocks = isRec(doc) && Array.isArray(doc["blocks"]) ? (doc["blocks"] as readonly unknown[]) : null;
  const budget: Budget = { nodes: 0, ...(emoji === undefined ? {} : { emoji }) };
  if (blocks === null) return <span className="om-richtext__unknown">{copy.unsupported}</span>;
  return <div className="om-richtext">{renderNodes(blocks, 0, copy, budget)}</div>;
}
