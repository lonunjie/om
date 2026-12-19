// SPDX-License-Identifier: MPL-2.0
// History export and import in the shipped modules (ADR-0342). Both release modules carry the portability command, so this runs over each
// one that is built (om_wasm.wasm, om_wasm_groups.wasm): a plain export round trip, a protected export at the product cost, and the floor
// that refuses the committed vectors' insecure test cost. Build them with `pnpm --filter @om/core-wasm build:wasm` and `build:wasm:groups`.
import { argon2Sync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPortabilityEngine, type PortabilityAnswer, type PortabilityExportInput, type PortabilityKdf } from "./portability";
import { instantiateCore } from "./wasm";

const MODULES = ["om_wasm.wasm", "om_wasm_groups.wasm"].map((name) => ({ name, path: join(import.meta.dirname, "../dist", name) }));
const { vectors } = JSON.parse(readFileSync(new URL(
  "../../../verification/prototypes/v014-archive/vectors/om-archive-v1-vectors.json", import.meta.url,
), "utf8")) as { vectors: { name: string; archive_hex: string; keys: string }[] };

function accepted<T>(result: PortabilityAnswer<T>): T {
  if ("refused" in (result as object)) throw new Error(JSON.stringify(result));
  return result as T;
}

function passphraseKey(passphrase: string, saltHex: string, kdf: PortabilityKdf): string {
  return argon2Sync("argon2id", {
    message: Buffer.from(passphrase.normalize("NFKC"), "utf8"), nonce: Buffer.from(saltHex, "hex"),
    parallelism: kdf.p, tagLength: 32, memory: kdf.mKib, passes: kdf.t,
  }).toString("hex");
}

const input = {
  candidates: [
    { item: { kind: "object", objectType: "test.event", bytesHex: "0102" }, conversation: "a", time: 1, disappearing: false, viewOnce: false },
    { item: { kind: "object", objectType: "test.event", bytesHex: "0304" }, conversation: "a", time: 2, disappearing: false, viewOnce: true },
  ],
  selection: { includeBlobs: false, conversations: ["a"] },
  meta: { archiveId: "ab".repeat(16), exportScopeHex: "a0", generatedAtHint: 0, provenanceProfiles: [] },
} satisfies PortabilityExportInput;

for (const module of MODULES) {
  describe.skipIf(!existsSync(module.path))(`portability in the release module ${module.name}`, () => {
    async function engine() {
      return createPortabilityEngine(await instantiateCore(readFileSync(module.path), {
        randomFill: (buf) => { globalThis.crypto.getRandomValues(buf as Uint8Array<ArrayBuffer>); },
        nowMs: () => { throw new Error("portability read the clock"); },
      }));
    }

    it("exports a plain archive, drops view-once items and opens it read-only", async () => {
      const e = await engine();
      const out = accepted(e.export(input));
      expect(out.report).toMatchObject({ objects: 1, excluded: { view_once: 1 } });
      expect(accepted(e.inspect(out.archiveHex)).manifest).toMatchObject({ objects: 1, encryptionProfile: null });
      expect(accepted(e.importReadonly(out.archiveHex, [], [])).objects).toHaveLength(1);
      expect(accepted(e.inspect(vectors.find((v) => v.name === "plain")?.archive_hex ?? "")).manifest).toMatchObject({ objects: 3 });
    });

    it("protects an export at the product cost and opens it only with the passphrase", async () => {
      const e = await engine();
      const plan = accepted(e.protectPlan());
      // A release module never offers the token test cost: 64 MiB and 3 passes, the backup file's and the app lock's.
      expect(plan.kdf).toEqual({ mKib: 65_536, t: 3, p: 1 });
      const out = accepted(e.export(input, { ...plan, kekHex: passphraseKey("a long passphrase here", plan.saltHex, plan.kdf) }));
      expect(e.inspect(out.archiveHex)).toMatchObject({ refused: "key_required" });
      const kekHex = passphraseKey("a long passphrase here", plan.saltHex, plan.kdf);
      expect(accepted(e.importReadonly(out.archiveHex, [], [], [{ passphraseKek: { saltHex: plan.saltHex, kdf: plan.kdf, kekHex } }])).objects)
        .toHaveLength(1);
      const wrong = passphraseKey("another passphrase", plan.saltHex, plan.kdf);
      expect(e.inspect(out.archiveHex, [{ passphraseKek: { saltHex: plan.saltHex, kdf: plan.kdf, kekHex: wrong } }]))
        .toMatchObject({ refused: "wrong_key" });
    });

    it("refuses the committed vector's insecure test cost", async () => {
      const e = await engine();
      const v = vectors.find((x) => x.name === "encrypted-passphrase");
      if (v === undefined) throw new Error("missing vector");
      // The header names Argon2id at 8 KiB and 1 pass; a release reader refuses it before any key derivation (ADR-0310 item 5).
      expect(e.protection(v.archive_hex)).toMatchObject({ refused: "invalid_archive", reason: "KdfParams" });
      const kdf = { mKib: 8, t: 1, p: 1 };
      const saltHex = "426f191fd28654fbf9562ca90e8049ec";
      const kekHex = passphraseKey("insecure test passphrase", saltHex, kdf);
      expect(e.inspect(v.archive_hex, [{ passphraseKek: { saltHex, kdf, kekHex } }])).toMatchObject({ refused: "invalid_archive" });
    });

    it("repacks an archive into the newest format at the product cost and never removes protection (ADR-0348)", async () => {
      const e = await engine();
      const plainHex = vectors.find((v) => v.name === "plain")?.archive_hex ?? "";
      const before = accepted(e.inspect(plainHex)).manifest;
      const plan = accepted(e.protectPlan());
      const kekHex = passphraseKey("a long passphrase here", plan.saltHex, plan.kdf);
      const first = accepted(e.repack(plainHex, [], { ...plan, kekHex }));
      expect(first.from.encryptionProfile).toBeNull();
      expect(first.to).toMatchObject({ formatVersion: "om-archive-v1", encryptionProfile: "OMA-ENC-1" });
      expect(e.inspect(first.archiveHex)).toMatchObject({ refused: "key_required" });
      const key = { passphraseKek: { saltHex: plan.saltHex, kdf: plan.kdf, kekHex } };
      expect(accepted(e.inspect(first.archiveHex, [key])).manifest).toMatchObject({ objects: before.objects, records: before.records });
      // Repack again under a new passphrase and a recovery key; the old passphrase no longer opens the new copy.
      const next = accepted(e.protectPlan());
      const nextKek = passphraseKey("a different long passphrase", next.saltHex, next.kdf);
      const second = accepted(e.repack(first.archiveHex, [key], { ...next, kekHex: nextKek, recoveryKey: true }));
      expect(second.recoveryKeyHex).toMatch(/^[0-9a-f]{64}$/);
      expect(accepted(e.inspect(second.archiveHex, [{ rawKey: { keyHex: second.recoveryKeyHex ?? "" } }])).manifest)
        .toMatchObject({ objects: before.objects });
      expect(e.inspect(second.archiveHex, [key])).toMatchObject({ refused: "wrong_key" });
      expect(e.repack(first.archiveHex, [key])).toMatchObject({ refused: "weak_protection" });
      const tampered = first.archiveHex.slice(0, 400) + (first.archiveHex[400] === "0" ? "1" : "0") + first.archiveHex.slice(401);
      const fresh = accepted(e.protectPlan());
      const refused = e.repack(tampered, [key], { ...fresh, kekHex: passphraseKey("x long passphrase", fresh.saltHex, fresh.kdf) });
      expect(refused).toHaveProperty("refused");
    });
  });
}
