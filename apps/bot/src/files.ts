// SPDX-License-Identifier: MPL-2.0
// The bot's files, readable by its owner alone and replaced whole, so a crash leaves the old one or the new one.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SecretStore } from "@om/provider-http";

export async function readJson<T>(dir: string, name: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(join(dir, name), "utf8")) as T;
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return undefined;
    throw e;
  }
}

export async function writeJson(dir: string, name: string, value: unknown): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `${name}.tmp`);
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, join(dir, name));
}

/** The provider's install secret, kept beside the bot's state. */
export function fileSecretStore(dir: string): SecretStore {
  let writing: Promise<void> = Promise.resolve();
  const all = async (): Promise<Record<string, string>> => (await readJson<Record<string, string>>(dir, "secrets.json")) ?? {};
  return {
    async get(name) {
      await writing;
      const hex = (await all())[name];
      return hex === undefined ? undefined : new Uint8Array(Buffer.from(hex, "hex"));
    },
    put(name, value) {
      writing = writing.then(async () => writeJson(dir, "secrets.json", { ...(await all()), [name]: Buffer.from(value).toString("hex") }));
      return writing;
    },
  };
}
