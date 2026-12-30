// Someone who already uses OM makes an invitation link, for ios-home-screen.spec.ts.
import type { Browser } from "@playwright/test";
import { newDevice } from "./invite-flow.ts";
import { qrInviteLink, walkSetup } from "./helpers.ts";

export async function inviteTheFirstTime(browser: Browser, base: string): Promise<string> {
  const alice = await newDevice(browser, base);
  await alice.goto("/");
  await alice.getByRole("button", { name: "Say hi" }).first().click();
  await walkSetup(alice, { stopAt: "invite", name: "Alice" });
  return qrInviteLink(alice);
}
