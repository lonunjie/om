// @vitest-environment jsdom
import { IDBFactory } from "fake-indexeddb";
import { expect, it, vi } from "vitest";
import { createConfiguredProvider, saveRelayUrl } from "./providerConfig";

it("collects at once when the network comes back, until the provider is put away", async () => {
  const env = { indexedDB: new IDBFactory() };
  await saveRelayUrl(env, "https://relay.example.org");
  const provider = await createConfiguredProvider(env);
  const heard = vi.fn();
  provider?.onWake(heard);
  globalThis.dispatchEvent(new Event("online"));
  expect(heard).toHaveBeenCalledTimes(1);
  provider?.dispose();
  globalThis.dispatchEvent(new Event("online"));
  expect(heard).toHaveBeenCalledTimes(1);
});
