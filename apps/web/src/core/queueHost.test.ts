// SPDX-License-Identifier: MPL-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { SEND_ANYWAY_MS, createQueueHost, sendAnyway } from "./queueHost";
import type { ProviderEnv } from "./providerConfig";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("send anyway (ADR-0332 rule 5)", () => {
  it("lets mobile data through for a minute after the tap", () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { connection: { type: "cellular" } });
    const host = createQueueHost({} as ProviderEnv);
    expect(host.metered?.()).toBe(true);
    sendAnyway();
    expect(host.metered?.()).toBe(false);
    vi.advanceTimersByTime(SEND_ANYWAY_MS);
    expect(host.metered?.()).toBe(true);
  });
});
