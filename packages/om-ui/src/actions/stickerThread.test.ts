// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { asOperationId, asProfileGeneration, asProfileId, captureProfileContext } from "@om/platform-api";
import { createActionRegistry } from "./registry";

describe("a sticker sent into a reply thread", () => {
  const registry = createActionRegistry({ newOperationId: () => asOperationId("op-1") });
  const send = (params: Record<string, unknown>) => registry.resolve({ actionId: "send-sticker", params, ctx: captureProfileContext(asProfileId("me"), asProfileGeneration("g1")), origin: "direct" });

  it("carries the thread's first message to Core", () => {
    expect(JSON.stringify(send({ conversationId: "g1", blobId: "b1", threadRootId: "m1" }))).toContain('"threadRootId":"m1"');
    expect(JSON.stringify(send({ conversationId: "g1", blobId: "b1" }))).not.toContain("threadRootId");
    expect(JSON.stringify(send({ conversationId: "g1", blobId: "b1", threadRootId: 5 }))).not.toContain('"SendExpressive"');
  });
});
