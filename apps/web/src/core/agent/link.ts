// The app's side of the link to the person's agent program (ADR-0421, ADR-0427). Keep it in step with
// apps/agent/src/protocol.mjs and bridge.mjs. Both sides prove the connect code before anything moves, and every request
// is checked against its MAC, so another program that takes the port can ask for nothing.

// The person's own program on this computer, never a remote service.
// eslint-disable-next-line no-restricted-syntax
export const AGENT_BASE = "http://127.0.0.1:8737";

export type LinkState = "connecting" | "connected" | "not_running" | "wrong_code";
export interface AgentRequest { readonly tool: string; readonly args: Readonly<Record<string, unknown>> }
export type AgentAnswer = { readonly result: unknown } | { readonly error: string };

/** The connect code the program prints: 32 random bytes in base64url. */
export const isConnectCode = (text: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(text.trim());

const encoder = new TextEncoder();
const toB64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (text: string): Uint8Array<ArrayBuffer> => {
  const raw = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

async function mac(key: Uint8Array<ArrayBuffer>, ...parts: readonly string[]): Promise<string> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toB64(new Uint8Array(await crypto.subtle.sign("HMAC", k, encoder.encode(parts.join("|")))));
}

export interface AgentLinkOptions {
  readonly code: string;
  /** Answers one request. It may take minutes (the person approving a send); the link keeps polling meanwhile. */
  readonly handle: (request: AgentRequest) => Promise<AgentAnswer>;
  readonly onState: (state: LinkState) => void;
  readonly fetch?: typeof fetch;
  readonly base?: string;
  readonly retryMs?: number;
}

/** Keeps the link up until the returned function is called. One link per browser: a second tab waits its turn. */
export function startAgentLink({ code, handle, onState, fetch: send = (...a) => globalThis.fetch(...a), base = AGENT_BASE, retryMs = 3000 }: AgentLinkOptions): () => void {
  const stop = new AbortController();
  let token: string | null = null;
  const stopped = (): boolean => stop.signal.aborted;
  const post = (path: string, body: unknown, signal: AbortSignal | null = stop.signal): Promise<Response> =>
    send(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token === null ? {} : { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
      credentials: "omit",
      cache: "no-store",
      ...(signal === null ? {} : { signal }),
    });
  const pause = (): Promise<void> => new Promise((resolve) => {
    const done = (): void => { clearTimeout(timer); stop.signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, retryMs);
    stop.signal.addEventListener("abort", done);
  });

  /** One session, from the handshake until it breaks. */
  async function session(): Promise<void> {
    const secret = fromB64(code.trim());
    token = null;
    const appNonce = toB64(crypto.getRandomValues(new Uint8Array(24)));
    const hello = (await (await post("/app/hello", { appNonce })).json()) as { agentNonce?: unknown; proof?: unknown };
    const agentNonce = hello.agentNonce;
    if (typeof agentNonce !== "string" || hello.proof !== (await mac(secret, "program", appNonce, agentNonce))) { onState("wrong_code"); return; }
    const open = await post("/app/open", { agentNonce, proof: await mac(secret, "app", appNonce, agentNonce) });
    if (!open.ok) { onState("wrong_code"); return; }
    const opened = (await open.json()) as { session?: unknown };
    if (typeof opened.session !== "string") return;
    token = opened.session;
    const key = fromB64(await mac(secret, "session", appNonce, agentNonce));
    onState("connected");
    while (!stopped()) {
      const res = await post("/app/next", {});
      if (res.status === 204) continue;
      if (!res.ok) return;
      const next = (await res.json()) as { id?: unknown; body?: unknown; mac?: unknown };
      const { id, body } = next;
      if (typeof id !== "string" || typeof body !== "string" || next.mac !== (await mac(key, id, body))) return;
      void answer(id, body);
    }
  }

  async function answer(id: string, body: string): Promise<void> {
    let reply: AgentAnswer;
    try {
      const request = JSON.parse(body) as { tool?: unknown; args?: unknown };
      const args = typeof request.args === "object" && request.args !== null ? (request.args as Record<string, unknown>) : {};
      reply = typeof request.tool === "string" ? await handle({ tool: request.tool, args }) : { error: "bad request" };
    } catch {
      reply = { error: "OM could not do that." };
    }
    if (stopped()) return;
    await post("/app/reply", { id, ...reply }).catch(() => undefined);
  }

  async function run(): Promise<void> {
    while (!stopped()) {
      onState("connecting");
      try { await session(); } catch { if (!stopped()) onState("not_running"); }
      if (!stopped()) await pause();
    }
  }

  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks === undefined) void run();
  else void locks.request("om-agent-link", { signal: stop.signal }, run).catch(() => undefined);

  return () => {
    if (stopped()) return;
    stop.abort();
    if (token !== null) void post("/app/close", {}, null).catch(() => undefined);
  };
}
