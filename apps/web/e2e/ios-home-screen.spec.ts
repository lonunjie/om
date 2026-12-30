// iPhone and iPad in a browser (ADR-UIUX-0029): no setup there, only the walk to the Home Screen; and an invitation opened in the
// browser is carried into the Home Screen app, which shares nothing with it, by Copy there and "I have an invite" here.
// The Home Screen app is stood in for by a new, empty context that says it is standalone: emulation, not a test on an iPhone.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { inviteTheFirstTime } from "./ios-home-screen-steps.ts";

const APP = "http://localhost:4177";
const empty = { cookies: [], origins: [] };

/** An iPhone with a clipboard of its own, which the browser and the Home Screen app share, as on the phone. */
async function iphone(browser: Browser, clipboard: { text: string }, standalone: boolean): Promise<Page> {
  const context = await browser.newContext({ baseURL: APP, storageState: empty });
  await context.exposeFunction("omTestCopy", (text: string) => { clipboard.text = text; });
  await context.exposeFunction("omTestPaste", () => clipboard.text);
  await context.addInitScript((app) => {
    const w = window as unknown as { omTestCopy: (t: string) => Promise<void>; omTestPaste: () => Promise<string> };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (t: string) => w.omTestCopy(t), readText: () => w.omTestPaste() } });
    if (app) Object.defineProperty(navigator, "standalone", { configurable: true, value: true });
  }, standalone);
  return context.newPage();
}

test("an iPhone browser cannot set up, and its invitation reaches the Home Screen app", async ({ browser, userAgent }) => {
  test.skip(!/iPhone|iPad/.test(userAgent ?? ""), "only an iPhone or iPad browser is asked");
  test.setTimeout(240_000);
  const link = await inviteTheFirstTime(browser, APP);
  const clipboard = { text: "" };

  const tab = await iphone(browser, clipboard, false);
  await tab.goto("/");
  await tab.getByRole("button", { name: "Say hi" }).first().click();
  const step = tab.getByRole("heading", { name: "Put OM on your Home Screen" });
  await expect(step).toBeVisible({ timeout: 30_000 });
  await expect(tab.getByRole("button", { name: /Continue in the browser|Start new|Let's chat|Copy my invite/ })).toHaveCount(0);

  await tab.goto(link);
  await tab.reload(); // the link is held for the tab, so a reload keeps it
  await expect(step).toBeVisible({ timeout: 30_000 });
  await expect(tab.getByLabel("Your name")).toHaveCount(0);
  await tab.getByRole("button", { name: "Copy my invite" }).click();
  await expect(tab.getByRole("button", { name: "Got it, now add OM" })).toBeVisible();
  expect(clipboard.text).toBe(link);

  const app = await iphone(browser, clipboard, true);
  await app.goto("/");
  await app.getByRole("button", { name: "I have an invite" }).click();
  await app.getByLabel("Your name").fill("Bob", { timeout: 60_000 });
  expect(new URL(app.url()).hash).toBe("");
});
