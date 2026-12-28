// The two stores of the storage pool against fakes: the S3 one against an S3-shaped server in memory that checks each
// signature, the Beacon one against the same answers the reference Home gives (its own tests cover the Home).
import { describe, expect, it } from "vitest";
import { HomeError, encodeHomeError } from "@om/home-wire";
import { createBeaconPoolStore, createS3PoolStore, parseS3Location, signS3 } from "./index";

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
