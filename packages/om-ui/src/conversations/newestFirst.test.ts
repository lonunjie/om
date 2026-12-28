// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { asGroupId } from "@om/platform-api";
import { groupAddedAt } from "../groups/hooks";
import { newestFirst } from "./newestFirst";

describe("the order of the chat list", () => {
  it("puts someone just added, or a group just made, on top although nothing was written there yet", () => {
    const rows = [
      { id: "ana", lastMessageAt: 200 },
      { id: "new contact", lastMessageAt: null, addedAt: 400 },
      { id: "family", lastMessageAt: 300 },
      { id: "unknown", lastMessageAt: null },
      { id: "quiet for long", lastMessageAt: null, addedAt: 100 },
    ];
    expect(newestFirst(rows).map((r) => r.id)).toEqual(["new contact", "family", "ana", "quiet for long", "unknown"]);
  });
  it("takes a group's time from its own invitations and changes", () => {
    const [mine, other] = [asGroupId("g1"), asGroupId("g2")];
    const invites = [{ conversationId: mine, createdMs: 50 }, { conversationId: other, createdMs: 900 }];
    expect(groupAddedAt(mine, invites, [{ atMs: 70 }])).toBe(70);
    expect(groupAddedAt(mine, invites, [])).toBe(50);
    expect(groupAddedAt(asGroupId("g3"), invites, [])).toBeUndefined();
  });
});
