import { describe, expect, it } from "vitest";
import { bucketName, prepareStorage, readStorageProfile } from "./cloudflareStorage";

const ACCOUNT = "a".repeat(32);
const answer = (status: number, result: unknown, errors: unknown[] = []) => ({ status, body: { success: status < 300, result, errors } });
function account(bindings: unknown[], create = answer(200, {})) {
  const asked: string[] = [];
  return { asked, call: (method: string, path: string, body?: BodyInit) => {
    asked.push(`${method} ${path}${typeof body === "string" ? ` ${body}` : ""}`);
    return Promise.resolve(method === "GET" ? answer(200, { bindings }) : create);
  } };
}

describe("files on the Beacon (ADR-0425)", () => {
  it("is offered only where the build names a scope", () => {
    expect(readStorageProfile({})).toBeUndefined();
    expect(readStorageProfile({ VITE_OM_CF_OAUTH_STORAGE_SCOPES: "  " })).toBeUndefined();
    expect(readStorageProfile({ VITE_OM_CF_OAUTH_STORAGE_SCOPES: "a b" })).toEqual({ scopes: ["a", "b"] });
  });

  it("makes the person's own bucket and binds it, or finds the one already theirs", async () => {
    const binding = { type: "r2_bucket", name: "OM_STORE", bucket_name: bucketName("om-relay") };
    const fresh = account([]);
    expect(await prepareStorage(fresh.call, ACCOUNT, "om-relay", true)).toEqual({ ok: true, bindings: [binding] });
    expect(fresh.asked[1]).toBe(`POST /accounts/${ACCOUNT}/r2/buckets {"name":"om-files-om-relay"}`);
    const again = account([], answer(409, null, [{ code: 10004 }]));
    expect(await prepareStorage(again.call, ACCOUNT, "om-relay", true)).toEqual({ ok: true, bindings: [binding] });
  });

  it("reads nothing from a Beacon that is not there yet", async () => {
    const made = account([]);
    expect(await prepareStorage(made.call, ACCOUNT, "om-relay", false)).toMatchObject({ ok: true });
    expect(made.asked).toEqual([`POST /accounts/${ACCOUNT}/r2/buckets {"name":"om-files-om-relay"}`]);
  });

  it("leaves a bucket the owner bound, and changes nothing where the account gives none", async () => {
    const bound = account([{ type: "r2_bucket", name: "OM_STORE" }]);
    expect(await prepareStorage(bound.call, ACCOUNT, "om-relay", true)).toEqual({ ok: true, bindings: [] });
    expect(bound.asked).toHaveLength(1);
    expect(await prepareStorage(account([], answer(403, null, [{ code: 10042 }])).call, ACCOUNT, "om-relay", true)).toEqual({ ok: false });
    expect(bucketName(`om-relay-${"a".repeat(60)}`)).toHaveLength(63);
  });
});
