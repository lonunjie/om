// The receipts are real ones from Sigstore's public log; nothing here talks to it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_LOG, verifyLog } from "./digest-log.mjs";
import { checkReceipt, LOGS, publish, RECEIPTS, signedLines, verifyReceipts, type Receipt } from "./public-log.mjs";

const tmp = mkdtempSync(join(tmpdir(), "om-public-log-"));
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); vi.useRealTimers(); });
const receipts = readFileSync(RECEIPTS, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Receipt);
const relay = signedLines(LOGS[1] ?? "");
const [first, second] = relay;
const receipt = receipts.find((r) => r.log === "relay-digests.jsonl" && r.version === first?.entry.version);
if (first === undefined || second === undefined || receipt === undefined) throw new Error("fixture");

describe("releases on the public log", () => {
  it("every kept receipt is the public log's own proof for exactly that signed line", () => {
    const v = verifyReceipts();
    expect(v.errors).toEqual([]);
    expect(v.total - v.missing.length).toBe(receipts.length);
  });

  it("refuses a receipt for another release, with another signature, from another log, or with an altered proof", () => {
    const refuse = (r: Receipt, line = first): string => { try { checkReceipt(r, line.entry, line.pub); return "accepted"; } catch (e) { return (e as Error).message; } };
    const p = receipt.inclusionProof;
    expect(refuse(receipt)).toBe("accepted");
    expect(refuse(receipt, second)).toMatch(/something else/);
    expect(refuse(receipt, { ...first, entry: { ...first.entry, signature: { ...first.entry.signature, sig: second.entry.signature.sig } } })).toMatch(/another signature/);
    expect(refuse({ ...receipt, logID: "00".repeat(32) })).toMatch(/another log/);
    expect(refuse({ ...receipt, integratedTime: receipt.integratedTime - 1 })).toMatch(/signature on the entry/);
    expect(refuse({ ...receipt, inclusionProof: { ...p, hashes: ["00".repeat(32), ...p.hashes.slice(1)] } })).toMatch(/not in the tree/);
    expect(refuse({ ...receipt, inclusionProof: { ...p, hashes: p.hashes.slice(1) } })).toMatch(/too short/);
    const at = p.checkpoint.lastIndexOf(" ") + 1;
    expect(refuse({ ...receipt, inclusionProof: { ...p, checkpoint: p.checkpoint.slice(0, at) + receipt.signedEntryTimestamp + "\n" } })).toMatch(/signature on its tree/);
  });

  it("publishes only what is missing, reads back a line that is already there, and keeps no receipt it cannot check", async () => {
    const file = join(tmp, "receipts.jsonl");
    writeFileSync(file, receipts.filter((r) => r.log === "relay-digests.jsonl" && r !== receipt).map((r) => JSON.stringify(r) + "\n").join(""));
    const answer = (r: Receipt): Response => Response.json({ [r.uuid]: { ...r, verification: { signedEntryTimestamp: r.signedEntryTimestamp, inclusionProof: r.inclusionProof } } });
    const calls: string[] = [];
    const send = (final: Receipt) => (url: string, init?: RequestInit): Promise<Response> => {
      calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return Promise.resolve(init?.method === "POST" ? new Response("{}", { status: 409, headers: { location: `/api/v1/log/entries/${receipt.uuid}` } }) : answer(final));
    };
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const before = readFileSync(file, "utf8");
    await expect(publish(LOGS.slice(1), file, send({ ...receipt, integratedTime: 1 }))).rejects.toThrow(/signature on the entry/);
    expect(readFileSync(file, "utf8")).toBe(before);
    calls.length = 0;
    await publish(LOGS.slice(1), file, send(receipt));
    expect(calls).toEqual(["POST /api/v1/log/entries", `GET /api/v1/log/entries/${receipt.uuid}`]);
    expect(verifyReceipts(LOGS.slice(1), file)).toMatchObject({ ok: true, missing: [] });
    calls.length = 0;
    await publish(LOGS.slice(1), file, send(receipt));
    expect(calls).toEqual([]);
  });

  it("the digest log still verifies after the delegation that signed it has ended", () => {
    vi.useFakeTimers({ now: Date.parse("2028-01-01T00:00:00Z"), toFake: ["Date"] });
    expect(verifyLog(DEFAULT_LOG)).toMatchObject({ ok: true });
    expect(verifyLog(DEFAULT_LOG, { now: Date.now() }).ok).toBe(false);
  });
});
