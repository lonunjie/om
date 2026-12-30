// Channels (ADR-0365) through the real app and the local locked reference Home (port 8789), which hosts them only for its owner.
// The owner posts; a second browser context opens the link, follows and sees the post, then the edit, the removal and the deletion.
// Then several posters (ADR-0444): a second person on their own locked Home (port 8790) asks, is let in, posts and is removed.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_ADMISSION_SECRET, E2E_ADMISSION_SECRET_2, LOCKED_RELAY, LOCKED_RELAY_2 } from "./admission-fixture.ts";
import { noPasskeys, OWN_RELAY_CHOICE, pressPostAction, walkSetup } from "./helpers.ts";
import { SETUP_APP } from "./relay-setup-fixture.ts";

test.use({ baseURL: SETUP_APP, serviceWorkers: "block" });

/** A new install set up on the locked Home, as if this device had made the Home's owner secret (relay-setup.spec.ts walks the real steps). */
async function setUp(page: Page, relay = LOCKED_RELAY, secret = E2E_ADMISSION_SECRET): Promise<void> {
  await noPasskeys(page);
  await page.goto("/");
  await page.evaluate((hex) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("om-provider-secrets", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("secrets"); };
    open.onerror = () => { reject(new Error("seed failed")); };
    open.onsuccess = () => {
      const tx = open.result.transaction("secrets", "readwrite");
      tx.objectStore("secrets").put(Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16)), "admission-pending-v1");
      tx.oncomplete = () => { open.result.close(); resolve(); };
    };
  }), secret.toString("hex"));
  await page.getByRole("button", { name: "Say hi" }).click();
  await page.getByRole("button", { name: "Other ways" }).click();
  await page.getByRole("button", { name: OWN_RELAY_CHOICE }).click();
  await page.getByRole("region", { name: "1. A Cloudflare account" }).getByRole("button", { name: "I have it" }).click();
  await page.getByRole("region", { name: "2. A GitHub or GitLab account" }).getByRole("button", { name: "I have it" }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Address of your Beacon").fill(relay);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await walkSetup(page, { stopAt: "invite" });
}

async function follower(browser: Browser, relay = LOCKED_RELAY, secret = E2E_ADMISSION_SECRET): Promise<Page> {
  const page = await (await browser.newContext({ baseURL: SETUP_APP, serviceWorkers: "block" })).newPage();
  await setUp(page, relay, secret);
  return page;
}

/** Opens a link in an app already set up, unlocking it if the reload asks. */
async function openLink(page: Page, link: string, dialog: string): Promise<void> {
  await page.goto(link);
  const found = page.getByRole("dialog", { name: dialog });
  const unlock = page.getByRole("button", { name: "Open my chats", exact: true });
  await expect(found.or(unlock).first()).toBeVisible({ timeout: 60_000 });
  // The key may open by itself just then, taking the button away under the press.
  if (await unlock.isVisible()) await unlock.click({ timeout: 5_000 }).catch(() => undefined);
  await expect(found).toBeVisible({ timeout: 30_000 });
}

/** Opening the channel again asks its Beacons at once, however lately they were asked. */
async function reopenChannel(page: Page, name: RegExp): Promise<void> {
  const back = page.getByRole("button", { name: "Back to chats" });
  if (await back.isVisible()) await back.click();
  else await page.goto("/");
  await page.getByRole("option", { name }).click();
}

test("the owner posts; a follower from the link sees the post, an edit, a removal and the deletion", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await setUp(page);

  // New conversation, through search: a first-time chat list shows the invitation only.
  await page.keyboard.press("Control+k");
  await page.getByRole("option", { name: /Invite someone to chat/ }).click();
  await page.getByRole("dialog", { name: "New conversation" }).getByRole("button", { name: "New channel" }).click();
  await page.getByRole("dialog", { name: "New channel" }).getByLabel("Name").fill("Garden news");
  await page.getByRole("button", { name: "Create channel" }).click();
  await expect(page.getByRole("heading", { name: "Garden news", level: 2 })).toBeVisible({ timeout: 30_000 });
  const log = page.getByRole("log", { name: "Posts" });
  await page.getByRole("textbox", { name: "New post" }).fill("Seeds are in");
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(log.getByText("Seeds are in")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Not sent yet. OM sends it when it can")).toHaveCount(0);

  await page.getByRole("button", { name: "Share channel" }).click();
  const share = page.getByRole("dialog", { name: "Share channel" });
  const link = (await share.locator("[data-channel-link]").getAttribute("data-channel-link")) ?? "";
  expect(link).toMatch(/\/#channel\/[A-Za-z0-9_-]+~[A-Za-z0-9_-]+~[A-Za-z0-9_-]+$/);
  await share.getByRole("button", { name: "Close" }).click();

  const other = await follower(browser);
  await other.goto(link);
  const found = other.getByRole("dialog", { name: "Garden news" });
  // After the reload the identity opens again before the link is shown.
  const unlock = other.getByRole("button", { name: "Open my chats", exact: true });
  await expect(found.or(unlock).first()).toBeVisible({ timeout: 60_000 });
  if (await unlock.isVisible()) await unlock.click();
  await expect(found.getByText("Seeds are in")).toBeVisible({ timeout: 30_000 });
  await found.getByRole("button", { name: "Follow" }).click();
  const theirs = other.getByRole("log", { name: "Posts" });
  await expect(theirs.getByText("Seeds are in")).toBeVisible({ timeout: 30_000 });
  await expect(other.getByRole("textbox", { name: "New post" })).toHaveCount(0);

  /** Opening the channel again asks the Beacon at once, however lately it was asked. */
  const reopen = async (): Promise<void> => {
    const back = other.getByRole("button", { name: "Back to chats" });
    if (await back.isVisible()) await back.click();
    else await other.goto("/");
    await other.getByRole("option", { name: /Garden news/ }).click();
  };

  await pressPostAction(log, "Seeds are in", "Edit");
  await page.getByRole("textbox", { name: "New post" }).fill("Seeds are sown");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(log.getByText("Seeds are sown")).toBeVisible({ timeout: 30_000 });
  await reopen();
  await expect(theirs.getByText("Seeds are sown")).toBeVisible({ timeout: 30_000 });
  await expect(theirs.getByText("Edited")).toBeVisible();

  await pressPostAction(log, "Seeds are sown", "Take back");
  await page.getByRole("dialog", { name: "Take back this post?" }).getByRole("button", { name: "Take back post" }).click();
  await expect(log.getByText("Taken back by the channel")).toBeVisible({ timeout: 30_000 });
  await reopen();
  await expect(theirs.getByText("Taken back by the channel")).toBeVisible({ timeout: 30_000 });
  await expect(theirs.getByText("Seeds are sown")).toHaveCount(0);

  await page.getByRole("button", { name: "About this channel" }).click();
  await page.getByRole("button", { name: "Delete channel" }).click();
  await page.getByRole("dialog", { name: "Delete this channel?" }).getByRole("button", { name: "Delete channel" }).click();
  await expect(page.getByRole("option", { name: /Garden news/ })).toHaveCount(0, { timeout: 30_000 });
  await reopen();
  await expect(other.getByText("This channel was deleted")).toBeVisible({ timeout: 30_000 });
  await other.context().close();
});

test("a second person asks to post, posts from their own Beacon and is removed", async ({ page, browser }) => {
  test.setTimeout(300_000);
  await setUp(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("option", { name: /Invite someone to chat/ }).click();
  await page.getByRole("dialog", { name: "New conversation" }).getByRole("button", { name: "New channel" }).click();
  await page.getByRole("dialog", { name: "New channel" }).getByLabel("Name").fill("Team news");
  await page.getByRole("button", { name: "Create channel" }).click();
  const log = page.getByRole("log", { name: "Posts" });
  await page.getByRole("textbox", { name: "New post" }).fill("Owner here");
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(log.getByText("Owner here")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Share channel" }).click();
  const share = page.getByRole("dialog", { name: "Share channel" });
  const link = (await share.locator("[data-channel-link]").getAttribute("data-channel-link")) ?? "";
  await share.getByRole("button", { name: "Close" }).click();

  const ana = await follower(browser, LOCKED_RELAY_2, E2E_ADMISSION_SECRET_2);
  await openLink(ana, link, "Team news");
  await ana.getByRole("dialog", { name: "Team news" }).getByRole("button", { name: "Follow" }).click();
  const theirs = ana.getByRole("log", { name: "Posts" });
  await expect(theirs.getByText("Owner here")).toBeVisible({ timeout: 30_000 });
  await ana.getByRole("button", { name: "About this channel" }).click();
  await ana.getByRole("button", { name: "Ask to post" }).click();
  const ask = ana.getByRole("dialog", { name: "Ask to post here" });
  await ask.getByRole("button", { name: "Make my request link" }).click();
  const request = (await ask.locator("[data-channel-link]").getAttribute("data-channel-link", { timeout: 30_000 })) ?? "";
  expect(request).toMatch(/\/#channel-poster\/[A-Za-z0-9_-]+~[A-Za-z0-9_-]+~[A-Za-z0-9_-]+$/);
  await ask.getByRole("button", { name: "Close" }).click();

  await openLink(page, request, "Let someone post in Team news?");
  const confirm = page.getByRole("dialog", { name: "Let someone post in Team news?" });
  await confirm.getByLabel(/^Name/).fill("Ana");
  await confirm.getByRole("button", { name: "Let them post" }).click();
  await expect(confirm).toHaveCount(0, { timeout: 30_000 });

  await reopenChannel(ana, /Team news/);
  await ana.getByRole("textbox", { name: "New post" }).fill("Hello from Ana");
  await ana.getByRole("button", { name: "Post", exact: true }).click();
  await expect(theirs.getByText("Hello from Ana")).toBeVisible({ timeout: 30_000 });
  await expect(ana.getByText("Not sent yet. OM sends it when it can")).toHaveCount(0);

  await reopenChannel(page, /Team news/);
  await expect(log.getByText("Hello from Ana")).toBeVisible({ timeout: 30_000 });
  await expect(log.getByText("Posted by Ana")).toBeVisible();

  await page.getByRole("button", { name: "About this channel" }).click();
  await page.getByRole("button", { name: "Remove Ana" }).click();
  await page.getByRole("dialog", { name: "Remove Ana?" }).getByRole("button", { name: "Stop them posting" }).click();
  await expect(page.getByRole("dialog", { name: "Remove Ana?" })).toHaveCount(0, { timeout: 30_000 });
  await reopenChannel(ana, /Team news/);
  await expect(ana.getByText("The owner removed you from posting")).toBeVisible({ timeout: 30_000 });
  await expect(ana.getByRole("textbox", { name: "New post" })).toHaveCount(0);
  await expect(theirs.getByText("Hello from Ana")).toBeVisible();

  // Left as found: the channel and the poster's copy of their log are taken off both Beacons.
  await reopenChannel(page, /Team news/);
  await page.getByRole("button", { name: "About this channel" }).click();
  await page.getByRole("button", { name: "Delete channel" }).click();
  await page.getByRole("dialog", { name: "Delete this channel?" }).getByRole("button", { name: "Delete channel" }).click();
  await expect(page.getByRole("option", { name: /Team news/ })).toHaveCount(0, { timeout: 30_000 });
  await reopenChannel(ana, /Team news/);
  await expect(ana.getByText("This channel was deleted")).toBeVisible({ timeout: 30_000 });
  await ana.getByRole("button", { name: "About this channel" }).click();
  await ana.getByRole("button", { name: "Unfollow" }).click();
  await ana.context().close();
});
