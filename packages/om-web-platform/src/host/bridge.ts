// The web side of the Android host bridge (ADR-0364). The host injects `omHost` into OM's own main frame only; where it is absent
// (every browser) `hostBridge()` answers `undefined` and the web app behaves exactly as before. Messages are JSON strings:
//   page -> host  {v, id, op, args}          host -> page  {v, id, ok, result} | {v, id, ok: false, error}
//   host -> page  {v, event}                 (something is waiting; the page asks for it with a request)
export const HOST_PROTOCOL = 1;

export interface HostPort {
  postMessage(message: string): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
}

export interface HostBridge {
  /** Rejects with an Error whose message is the host's machine code (`busy`, `failed`, `unknown_op`, ...). */
  request(op: string, args?: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>>>;
  /** Returns the function that stops listening. */
  on(event: string, listener: () => void): () => void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function createHostBridge(port: HostPort): HostBridge {
  let next = 0;
  const waiting = new Map<number, { resolve: (r: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  const listeners = new Map<string, Set<() => void>>();
  port.addEventListener("message", (e) => {
    let m: unknown;
    try { m = typeof e.data === "string" ? JSON.parse(e.data) : null; } catch { return; }
    if (!isRecord(m) || m.v !== HOST_PROTOCOL) return;
    if (typeof m.event === "string") { for (const l of listeners.get(m.event) ?? []) l(); return; }
    const pending = typeof m.id === "number" ? waiting.get(m.id) : undefined;
    if (pending === undefined) return;
    waiting.delete(m.id as number);
    if (m.ok === true) pending.resolve(isRecord(m.result) ? m.result : {});
    else pending.reject(new Error(typeof m.error === "string" ? m.error : "failed"));
  });
  const request: HostBridge["request"] = (op, args = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    try { port.postMessage(JSON.stringify({ v: HOST_PROTOCOL, id, op, args })); } catch { waiting.delete(id); reject(new Error("failed")); }
  });
  // The host can only send events to a page that has spoken first.
  void request("hello").catch(() => undefined);
  return {
    request,
    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set.add(listener));
      return () => { set.delete(listener); };
    },
  };
}

// One bridge per port: the port has one set of request ids.
const bridges = new WeakMap<object, HostBridge>();
/** The host of this page, or `undefined` in a browser. */
export function hostBridge(scope: { readonly omHost?: unknown } = globalThis as { omHost?: unknown }): HostBridge | undefined {
  const port = scope.omHost as Partial<HostPort> | undefined;
  if (typeof port?.postMessage !== "function" || typeof port.addEventListener !== "function") return undefined;
  const made = bridges.get(port) ?? createHostBridge(port as HostPort);
  bridges.set(port, made);
  return made;
}
