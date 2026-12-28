// The two stores of the storage pool against fakes: the S3 one against an S3-shaped server in memory that checks each
// signature, the Beacon one against the same answers the reference Home gives (its own tests cover the Home).
import { describe, expect, it } from "vitest";
import { HomeError, encodeHomeError } from "@om/home-wire";
import { createBeaconPoolStore, createDrivePoolStore, createS3PoolStore, driveAccount, parseS3Location, signS3 } from "./index";

const pool = "ab".repeat(32);
const piece = `pool/${pool}/piece/${"cd".repeat(32)}`;
const list = `pool/${pool}/list/${"0e".repeat(16)}`;
const bytes = new Uint8Array([1, 2, 3, 4]);

describe("S3-compatible store", () => {
  const credentials = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };

  it("signs as the published Signature Version 4 example does (get-vanilla)", async () => {
    const got = await signS3(
      { method: "GET", path: "/", query: {}, headers: { host: "example.amazonaws.com", "x-amz-date": "20150830T123600Z" }, payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
      { ...credentials, region: "us-east-1" },
      "20150830T123600Z",
      "service",
    );
    expect(got).toBe("AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
  });

  /** An S3-shaped server in memory: path-style objects, ListObjectsV2 with prefix, delimiter and two keys a page. */
  function fakeS3(): { fetch: typeof fetch; objects: Map<string, Uint8Array> } {
    const objects = new Map<string, Uint8Array>();
    const fake = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
      const url = new URL(input as string);
      const headers = init?.headers as Record<string, string>;
      const method = init?.method ?? "GET";
      const q = Object.fromEntries(url.searchParams);
      const want = await signS3({ method, path: decodeURIComponent(url.pathname), query: q, headers: { host: url.host, "x-amz-content-sha256": headers["x-amz-content-sha256"] ?? "", "x-amz-date": headers["x-amz-date"] ?? "" }, payloadHash: headers["x-amz-content-sha256"] ?? "" }, credentials, headers["x-amz-date"] ?? "");
      if (headers["authorization"] !== want) return new Response("", { status: 403 });
      const [, bucket, ...rest] = url.pathname.split("/");
      if (bucket !== "om") return new Response("", { status: 404 });
      const key = decodeURIComponent(rest.join("/"));
      if (key !== "") {
        if (method === "PUT") { objects.set(key, new Uint8Array(init?.body as Uint8Array)); return new Response("", { status: 200 }); }
        if (method === "DELETE") { objects.delete(key); return new Response(null, { status: 204 }); }
        const got = objects.get(key);
        return got ? new Response(got as Uint8Array<ArrayBuffer>) : new Response("", { status: 404 });
      }
      const prefix = q["prefix"] ?? "";
      const under = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      if (q["delimiter"]) {
        const common = [...new Set(under.map((k) => k.slice(0, k.indexOf("/", prefix.length) + 1)))];
        return new Response(`<ListBucketResult><Prefix>${prefix}</Prefix>${common.map((p) => `<CommonPrefixes><Prefix>${p}</Prefix></CommonPrefixes>`).join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`);
      }
      const from = Number(q["continuation-token"] ?? "0");
      const page = under.slice(from, from + 2);
      const more = from + 2 < under.length;
      return new Response(`<ListBucketResult>${page.map((k) => `<Contents><Key>${k}</Key></Contents>`).join("")}<IsTruncated>${String(more)}</IsTruncated>${more ? `<NextContinuationToken>${String(from + 2)}</NextContinuationToken>` : ""}</ListBucketResult>`);
    };
    return { fetch: fake, objects };
  }

  it("puts, lists page by page, reads, deletes and finds the pools, inside its own folder", async () => {
    const server = fakeS3();
    const store = createS3PoolStore({ location: "https://nas.example:9000/om/backup", credentials, fetch: server.fetch });
    await store.put(list, bytes);
    await store.put(piece, bytes);
    const more = [1, 2].map((n) => `pool/${pool}/piece/${String(n).repeat(64)}`);
    for (const name of more) await store.put(name, bytes);
    expect([...server.objects.keys()].every((k) => k.startsWith("backup/pool/"))).toBe(true);
    expect([...(await store.list(`pool/${pool}/piece/`))].sort()).toEqual([piece, ...more].sort());
    expect(await store.pools()).toEqual([pool]);
    expect(await store.get(piece)).toEqual(bytes);
    await store.delete(piece);
    await store.delete(piece);
    expect(await store.get(piece)).toBeNull();
  });

  it("says when the keys are wrong, and takes only an https bucket address", async () => {
    const server = fakeS3();
    const wrong = createS3PoolStore({ location: "https://nas.example/om", credentials: { ...credentials, secretAccessKey: "no" }, fetch: server.fetch });
    await expect(wrong.put(piece, bytes)).rejects.toMatchObject({ failure: "unauthorized" });
    for (const bad of ["http://nas.example/om", "https://user:pw@nas.example/om", "https://nas.example/", "https://nas.example/om?x=1", "nas"]) {
      expect(parseS3Location(bad), bad).toBeNull();
    }
  });
});

describe("the Beacon as a store", () => {
  it("speaks home-api section 11 with the owner's admission on every call", async () => {
    const objects = new Map<string, Uint8Array>();
    const seen: string[] = [];
    const fake = (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
      const url = new URL(input as string);
      const method = init?.method ?? "GET";
      if (!(init?.headers as Record<string, string>)["om-admission"]) return Promise.resolve(new Response("", { status: 401 }));
      seen.push(`${method} ${url.pathname}`);
      const path = url.pathname.slice("/v1/".length);
      if (path === "pool") return Promise.resolve(Response.json({ pools: [pool] }));
      if (/\/(list|piece)$/.test(path)) return Promise.resolve(Response.json({ objects: [...objects].filter(([k]) => k.startsWith(`${path}/`)).map(([k, v]) => ({ id: k.slice(path.length + 1), size: v.length })) }));
      if (method === "PUT") { objects.set(path, new Uint8Array(init?.body as Uint8Array)); return Promise.resolve(new Response(null, { status: 204 })); }
      if (method === "DELETE") { objects.delete(path); return Promise.resolve(new Response(null, { status: 204 })); }
      const got = objects.get(path);
      return Promise.resolve(got ? new Response(got as Uint8Array<ArrayBuffer>) : new Response(encodeHomeError(new HomeError("not_found")) as Uint8Array<ArrayBuffer>, { status: 404, headers: { "content-type": "application/cbor" } }));
    };
    const store = createBeaconPoolStore({ baseUrl: "https://home.example", admission: new Uint8Array(32).fill(7), fetch: fake });
    await store.put(piece, bytes);
    expect(await store.list(`pool/${pool}/piece/`)).toEqual([piece]);
    expect(await store.pools()).toEqual([pool]);
    expect(await store.get(piece)).toEqual(bytes);
    await store.delete(piece);
    expect(seen).toContain(`DELETE /v1/${piece}`);
    expect(await store.get(piece)).toBeNull();
    await expect(store.put("pool/../x", bytes)).rejects.toMatchObject({ failure: "unavailable" });
  });
});

describe("Google Drive as a store", () => {
  /** Drive's v3 REST in memory: search by exact name or all files, resumable upload, media download, delete, about. */
  function fakeDrive(): { fetch: typeof fetch; files: Map<string, { name: string; folder: boolean; bytes: Uint8Array }>; full: { on: boolean } } {
    const files = new Map<string, { name: string; folder: boolean; bytes: Uint8Array }>();
    const full = { on: false };
    let n = 0;
    const sessions = new Map<string, string>();
    const fake = (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
      const url = new URL(input as string);
      const method = init?.method ?? "GET";
      const answer = (r: Response): Promise<Response> => Promise.resolve(r);
      if ((init?.headers as Record<string, string>)["authorization"] !== "Bearer good") return answer(new Response("", { status: 401 }));
      if (url.pathname === "/drive/v3/about") return answer(Response.json({ user: { permissionId: "1234" } }));
      if (url.pathname === "/drive/v3/files" && method === "GET") {
        const q = url.searchParams.get("q") ?? "";
        const named = /name = '([^']*)'/.exec(q)?.[1];
        const folders = q.includes("mimeType = 'application/vnd.google-apps.folder'");
        const found = [...files].filter(([, f]) => f.folder === folders && (named === undefined || f.name === named));
        return answer(Response.json({ files: found.map(([id, f]) => ({ id, name: f.name })) }));
      }
      if (url.pathname === "/drive/v3/files" && method === "POST") {
        const id = `d${String(++n)}`;
        files.set(id, { name: (JSON.parse(init?.body as string) as { name: string }).name, folder: true, bytes: new Uint8Array() });
        return answer(Response.json({ id }));
      }
      const upload = /^\/upload\/drive\/v3\/files(?:\/(\w+))?$/.exec(url.pathname);
      if (upload && url.searchParams.get("uploadType") === "resumable" && method !== "PUT") {
        if (full.on) return answer(Response.json({ error: { errors: [{ reason: "storageQuotaExceeded" }] } }, { status: 403 }));
        const id = upload[1] ?? `d${String(++n)}`;
        if (!upload[1]) files.set(id, { name: (JSON.parse(init?.body as string) as { name: string }).name, folder: false, bytes: new Uint8Array() });
        sessions.set(`s${String(++n)}`, id);
        return answer(new Response("", { status: 200, headers: { location: `${url.origin}/upload/session/s${String(n)}` } }));
      }
      const session = /^\/upload\/session\/(\w+)$/.exec(url.pathname)?.[1];
      if (session !== undefined) {
        const id = sessions.get(session) ?? "";
        const file = files.get(id);
        if (!file) return answer(new Response("", { status: 404 }));
        file.bytes = new Uint8Array(init?.body as Uint8Array);
        return answer(Response.json({ id }));
      }
      const id = /^\/drive\/v3\/files\/(\w+)$/.exec(url.pathname)?.[1] ?? "";
      const file = files.get(id);
      if (!file) return answer(new Response("", { status: 404 }));
      if (method === "DELETE") { files.delete(id); return answer(new Response(null, { status: 204 })); }
      return answer(new Response(new Uint8Array(file.bytes)));
    };
    return { fetch: fake, files, full };
  }

  const api = "https://drive.example";

  it("keeps objects as files in one folder, replaces, lists, finds the pools and deletes", async () => {
    const drive = fakeDrive();
    const store = createDrivePoolStore({ token: "good", api, fetch: drive.fetch });
    expect(await driveAccount({ token: "good", api, fetch: drive.fetch })).toBe("1234");
    await store.put(list, bytes);
    await store.put(piece, bytes);
    await store.put(list, new Uint8Array([9]));
    expect([...drive.files.values()].map((f) => f.name).sort()).toEqual(["OM storage", list, piece].sort());
    // Another device, with nothing remembered.
    const other = createDrivePoolStore({ token: "good", api, fetch: drive.fetch });
    expect(await other.pools()).toEqual([pool]);
    expect(await other.list(`pool/${pool}/piece/`)).toEqual([piece]);
    expect(await other.get(list)).toEqual(new Uint8Array([9]));
    await other.delete(piece);
    await other.delete(piece);
    expect(await other.get(piece)).toBeNull();
    await expect(store.put("x' or name != '", bytes)).rejects.toMatchObject({ failure: "unavailable" });
  });

  it("says when the sign-in ran out and when the Drive is full", async () => {
    const drive = fakeDrive();
    await expect(createDrivePoolStore({ token: "old", api, fetch: drive.fetch }).pools()).rejects.toMatchObject({ failure: "unauthorized" });
    drive.full.on = true;
    await expect(createDrivePoolStore({ token: "good", api, fetch: drive.fetch }).put(piece, bytes)).rejects.toMatchObject({ failure: "full" });
  });
});
