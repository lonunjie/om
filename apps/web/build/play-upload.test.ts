// deploy/play-upload.mjs against a local stand-in for Google's two servers: what it sends, what it refuses and that a failed run
// leaves no edit behind. The script is run as the operator runs it, as its own process.
import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../../deploy/play-upload.mjs", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "om-play-test-"));
const keys = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const keyFile = join(tmp, "account.json");
const aab = join(tmp, "app.aab");
const bytes = Buffer.from("a bundle");

let server: Server;
let base = "";
let calls: string[] = [];
let claims: Record<string, unknown> = {};
let releases: unknown[] = [];
let commitErrors: string[] = [];
let existing: number[] = [];

/** What the stand-in answers: a status and a JSON body. */
const route = (method: string, url: string, authorization: string | undefined, body: Buffer): readonly [number, unknown] => {
  const path = url.replace("/androidpublisher/v3/applications/org.lonunjie.om", "");
  calls.push(`${method} ${path}`);
  if (url === "/token") {
    const jwt = new URLSearchParams(body.toString()).get("assertion") ?? "";
    const [head = "", payload = "", sig = ""] = jwt.split(".");
    if (!verify("RSA-SHA256", Buffer.from(`${head}.${payload}`), keys.publicKey, Buffer.from(sig, "base64url"))) return [401, { error_description: "bad signature" }];
    claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
    return [200, { access_token: "t0ken" }];
  }
  if (authorization !== "Bearer t0ken") return [401, { error: { message: "no token" } }];
  if (method === "POST" && path === "/edits") return [200, { id: "e1" }];
  if (method === "GET" && path === "/edits/e1/tracks") return [200, { tracks: [{ track: "production" }, { track: "qa" }] }];
  if (method === "GET" && path === "/edits/e1/bundles") return [200, { bundles: existing.map((versionCode) => ({ versionCode })) }];
  if (path.startsWith("/upload/")) return [200, { versionCode: 40100, sha256: createHash("sha256").update(body).digest("hex") }];
  if (method === "PUT") {
    releases.push(JSON.parse(body.toString()));
    return [200, {}];
  }
  if (path.startsWith("/edits/e1:commit")) {
    const error = commitErrors.shift();
    return error === undefined ? [200, { id: "e1" }] : [400, { error: { message: error } }];
  }
  if (method === "DELETE") return [200, {}];
  return [404, { error: { message: "unknown" } }];
};

beforeAll(async () => {
  writeFileSync(keyFile, JSON.stringify({ type: "service_account", client_email: "uploader@example.iam.gserviceaccount.com", private_key: keys.privateKey }));
  writeFileSync(aab, bytes);
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const [status, data] = route(req.method ?? "", req.url ?? "", req.headers.authorization, Buffer.concat(chunks));
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    });
  });
  await new Promise<void>((done) => {
    server.listen(0, "127.0.0.1", done);
  });
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => {
  server.close();
  rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  calls = [];
  releases = [];
  commitErrors = [];
  existing = [];
});

const play = (args: string[], to = base) =>
  new Promise<{ code: number; out: string }>((done) => {
    execFile(process.execPath, [script, ...args], { env: { ...process.env, OM_PLAY_TEST_SERVER: to, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } }, (error, stdout, stderr) => {
      done({ code: error === null ? 0 : 1, out: stdout + stderr });
    });
  });
const common = ["--key", keyFile, "--version-code", "40100"];

describe("play-upload", () => {
  it("checks access and leaves nothing behind", async () => {
    const r = await play(["check", ...common]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Nothing was changed");
    expect(calls).toContain("DELETE /edits/e1");
    expect(calls.some((c) => c.includes("upload") || c.includes("commit"))).toBe(false);
    expect(claims).toMatchObject({ iss: "uploader@example.iam.gserviceaccount.com", scope: "https://www.googleapis.com/auth/androidpublisher", aud: `${base}/token` });
  });

  it("uploads to the internal track, commits, and never prints the key or the token", async () => {
    const r = await play(["upload", ...common, "--aab", aab, "--notes", "first"]);
    expect(r.code).toBe(0);
    expect(releases).toEqual([{ track: "qa", releases: [{ versionCodes: ["40100"], status: "completed", releaseNotes: [{ language: "en-US", text: "first" }] }] }]);
    expect(calls).toContain("POST /edits/e1:commit");
    expect(calls).not.toContain("DELETE /edits/e1");
    expect(r.out).not.toContain("PRIVATE KEY");
    expect(r.out).not.toContain("t0ken");
  });

  it("falls back to a draft release for an app that was never published", async () => {
    commitErrors = ["Only releases with status draft may be created on draft app."];
    const r = await play(["upload", ...common, "--aab", aab]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("DRAFT");
    expect(releases).toHaveLength(2);
    expect(releases[1]).toMatchObject({ releases: [{ status: "draft" }] });
  });

  it("refuses a version code Play already has, before uploading", async () => {
    existing = [40100];
    const r = await play(["upload", ...common, "--aab", aab]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("raise --build");
    expect(calls.some((c) => c.includes("upload"))).toBe(false);
    expect(calls).toContain("DELETE /edits/e1");
  });

  it("deletes the edit when the commit is refused", async () => {
    commitErrors = ["something else"];
    const r = await play(["upload", ...common, "--aab", aab]);
    expect(r.code).toBe(1);
    expect(calls).toContain("DELETE /edits/e1");
  });

  it("sends the key's token request nowhere but Google or a loopback test server", async () => {
    const r = await play(["check", ...common], "https://example.com");
    expect(r.code).toBe(1);
    expect(calls).toEqual([]);
  });
});
