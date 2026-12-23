// @vitest-environment jsdom
// SPDX-License-Identifier: MPL-2.0
import { afterEach, describe, expect, it } from "vitest";
import { clearPendingInvite, getPendingInvite, watchInviteAddress } from "./pendingInvite";

afterEach(() => { clearPendingInvite(); window.history.replaceState(null, "", "/"); });

describe("an invitation link pasted into the open tab", () => {
  it("is taken on popstate, before the router rewrites the address and hashchange follows", () => {
    watchInviteAddress();
    // The router starts after main.tsx, so it hears each event after the watcher and then writes the place's own address.
    const router = (): void => { window.history.replaceState(null, "", "/"); };
    window.addEventListener("popstate", router);
    const token = "A".repeat(64);
    window.history.pushState(null, "", `/#invite/${token}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    window.removeEventListener("popstate", router);
    expect(getPendingInvite()).toBe(token);
    expect(window.location.hash).toBe("");
  });
});
