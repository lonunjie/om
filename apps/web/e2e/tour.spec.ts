// A walk over the newest screens at phone size, light and dark. Each stop is checked for axe findings (colour contrast
// included), sideways overflow and small touch targets, its text tree is printed, and a picture is kept.
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { closeAll, createGroup, firstLink, joinGroup, openGroup, startLockedPerson, type Person } from "./groups-live-people.ts";
import { injectAxe, reopen, toList } from "./helpers.ts";

test.use({ baseURL: "http://localhost:4179", bypassCSP: true });
test.setTimeout(1_800_000);

const OUT = "../test-results/tour";
const failed: string[] = [];
let n = 0;

async function look(p: Person, stop: string): Promise<void> {
  const page = p.page;
  mkdirSync(OUT, { recursive: true });
  n += 1;
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${OUT}/${String(n).padStart(2, "0")}-${stop}-${scheme}.png` });
    await injectAxe(page);
    const found = await page.evaluate(async () => {
      const axe = (globalThis as unknown as { axe: { run: (c: Element, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; any: { message: string }[] }[] }[] }> } }).axe;
      const res = await axe.run(document.body, { rules: { region: { enabled: false } } });
      const axeOut = res.violations.map((v) => `axe ${v.id}: ${v.nodes.slice(0, 3).map((x) => `${x.target.join(" ")} [${(x.any[0]?.message ?? "").slice(0, 110)}]`).join(" | ")}`);
      const name = (e: Element): string => `${e.tagName.toLowerCase()}.${[...e.classList].join(".")} "${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 40)}"`;
      const vw = document.documentElement.clientWidth;
      const scrolls = (e: Element): boolean => { for (let a = e.parentElement; a; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o === "auto" || o === "scroll" || o === "hidden") return true; } return false; };
      const all = [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; });
      const wide = all.filter((e) => e.getBoundingClientRect().right > vw + 1 && !scrolls(e)).slice(0, 4).map((e) => `overflow ${name(e)} right=${String(Math.round(e.getBoundingClientRect().right))}/${String(vw)}`);
      const small = all.filter((e) => e.matches("button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=switch], [role=option]"))
        .filter((e) => { const t = e.matches("input[type=checkbox], input[type=radio]") ? e.closest("label") ?? e : e; const r = t.getBoundingClientRect(); return r.width < 39.5 || r.height < 39.5; })
        .filter((e) => !e.closest(".om-visually-hidden")).slice(0, 8).map((e) => { const r = e.getBoundingClientRect(); return `small ${name(e)} ${String(Math.round(r.width))}x${String(Math.round(r.height))}`; });
      return [...axeOut, ...wide, ...small];
    });
    for (const f of found) console.log(`AUDIT ${stop} ${scheme} :: ${f}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
  const dialog = page.getByRole("dialog").last();
  const tree = await ((await dialog.count()) > 0 ? dialog : page.locator("body")).ariaSnapshot();
  console.log(tree.split("\n").slice(0, 70).map((l) => `TREE ${stop} :: ${l}`).join("\n"));
}

async function part(p: Person, name: string, run: () => Promise<void>): Promise<void> {
  try { await run(); console.log(`PART ${name} ok`); } catch (e) {
    failed.push(name);
    console.log(`PART ${name} FAILED :: ${String((e as Error).message).split("\n").slice(0, 14).join(" / ")}`);
    mkdirSync(OUT, { recursive: true });
    await p.page.screenshot({ path: `${OUT}/zz-failed-${name}.png` }).catch(() => undefined);
    console.log((await p.page.locator("body").ariaSnapshot().catch(() => "")).split("\n").slice(0, 45).map((l) => `TREE failed-${name} :: ${l}`).join("\n"));
    await p.page.keyboard.press("Escape").catch(() => undefined);
    await toList(p.page).catch(() => undefined);
  }
}

const goto = (p: Person, path: string): Promise<void> => p.page.evaluate((to) => { history.pushState({ om: 1 }, "", to); dispatchEvent(new PopStateEvent("popstate")); }, path);
const settingsPage = async (p: Person, path: string): Promise<void> => {
  await toList(p.page);
  await goto(p, path);
  const more = p.page.getByText("More", { exact: true }).first();
  await more.click({ timeout: 4_000 }).catch(() => undefined);
};
const turnOn = async (p: Person, path: string, label: string): Promise<void> => {
  await settingsPage(p, path);
  const sw = p.page.getByRole("switch", { name: label });
  await sw.click({ timeout: 15_000 });
  await expect(sw).toBeChecked();
  await toList(p.page);
};
const openChat = async (p: Person, other: string): Promise<void> => {
  if (await p.page.getByRole("heading", { name: other, level: 2 }).isVisible()) return;
  await toList(p.page);
  await p.page.getByRole("option", { name: new RegExp(`^${other}`) }).first().click();
  await expect(p.page.getByRole("heading", { name: other, level: 2 })).toBeVisible();
};
const attach = async (p: Person, file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> => {
  await p.page.evaluate(() => { Object.defineProperty(window, "showOpenFilePicker", { value: undefined, configurable: true }); });
  await p.page.getByRole("button", { name: "More", exact: true }).click();
  const [chooser] = await Promise.all([p.page.waitForEvent("filechooser"), p.page.getByRole("button", { name: "Attach a file" }).click()]);
  await chooser.setFiles(file);
};

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const GIF = Buffer.from("R0lGODlhAQABAIAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAQABAAACAkQBACH5BAAKAAAALAAAAAABAAEAAAICTAEAOw==", "base64");
const LONG = "Buy rice, eggs and the good coffee https://example.com/a-very-long-address/that-goes-on-and-on-without-any-space-to-break-at-all";

const everyone: Person[] = [];
test.afterAll(async () => { await closeAll(everyone.splice(0)); });

test("tour of the newest screens", async ({ browser }) => {
  const make = async (name: string): Promise<Person> => { const p = await startLockedPerson(browser, name); everyone.push(p); return p; };
  const alice = await make("Alice");
  const link = await firstLink(alice);
  await part(alice, "notes-first", async () => {
    await alice.page.getByRole("button", { name: /Omnibar/ }).click();
    await alice.page.getByRole("combobox", { name: "Omnibar" }).fill("notes");
    await alice.page.getByRole("option", { name: /Notes to self/ }).click();
    await expect(alice.page.getByRole("heading", { name: "Notes to self" })).toBeVisible({ timeout: 10_000 });
    await alice.page.getByRole("button", { name: "Back to chats" }).click();
  });
  const befriend = async (p: Person, invite: string): Promise<void> => {
    await p.page.getByText("Have an invite?").click();
    await p.page.getByLabel("Invitation link").fill(invite);
    await p.page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(p.page.getByRole("button", { name: "Settings" })).toBeVisible({ timeout: 60_000 });
    await toList(alice.page);
    const request = alice.page.getByRole("region", { name: "Message request" }).filter({ hasText: p.name });
    await expect(request).toBeVisible({ timeout: 60_000 });
    await request.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(alice.page.getByRole("option", { name: new RegExp(p.name) })).toBeVisible({ timeout: 60_000 });
  };
  const bob = await make("Bob");
  await befriend(bob, link);
  const carol = await make("Carol");
  await toList(alice.page);
  await alice.page.getByRole("button", { name: "New conversation" }).click();
  const sheet = alice.page.getByRole("dialog", { name: "New conversation" });
  await sheet.getByRole("switch", { name: "Add them automatically" }).uncheck();
  await sheet.getByRole("button", { name: "Show my QR" }).click();
  const link2 = (await sheet.locator("code[translate=no]").first().textContent())?.trim() ?? "";
  await alice.page.keyboard.press("Escape");
  await befriend(carol, link2);

  await part(alice, "notes", async () => {
    await toList(alice.page);
    await look(alice, "chat-list");
    await alice.page.getByRole("button", { name: "Notes to self" }).click();
    await look(alice, "notes-empty");
    const box = alice.page.getByRole("textbox", { name: "Write a note" });
    await box.fill(LONG);
    await alice.page.getByRole("button", { name: "Add", exact: true }).click();
    await box.fill("Second note");
    await alice.page.getByRole("button", { name: "Add", exact: true }).click();
    await look(alice, "notes");
    await alice.page.getByRole("button", { name: "Delete note: Second note" }).click();
    await look(alice, "notes-delete");
    await alice.page.getByRole("button", { name: "Keep" }).click();
    await alice.page.getByRole("button", { name: "Back to chats" }).click();
  });

  await part(alice, "settings", async () => {
    for (const [path, stop] of [["/settings/notifications", "set-notifications"], ["/settings/privacy", "set-privacy"], ["/settings/appearance", "set-appearance"]] as const) {
      await settingsPage(alice, path);
      await look(alice, stop);
      await alice.page.screenshot({ path: `${OUT}/full-${stop}.png`, fullPage: true });
    }
    await alice.page.getByRole("radio", { name: "Dots" }).check();
    await toList(alice.page);
  });
  await part(alice, "presence-on", async () => { await turnOn(alice, "/settings/privacy", "Show when I'm online, and see others"); });
  await part(bob, "presence-on-bob", async () => { await turnOn(bob, "/settings/privacy", "Show when I'm online, and see others"); });
  await part(carol, "sharing-on", async () => { await turnOn(carol, "/settings/privacy", "Let contacts share my contact"); });

  await part(alice, "gif-paste", async () => {
    await openChat(alice, "Bob");
    const box = alice.page.getByRole("textbox", { name: /message/i });
    await expect(async () => {
      await box.fill("hello bob");
      await alice.page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(alice.page.getByRole("log").getByText("hello bob")).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await attach(alice, { name: "wave.gif", mimeType: "image/gif", buffer: GIF });
    await alice.page.getByRole("button", { name: "Send", exact: true }).click();
    await openChat(bob, "Alice");
    await bob.page.getByRole("button", { name: "Play wave.gif" }).click({ timeout: 60_000 });
    await expect(bob.page.locator("img.om-file__gif")).toBeVisible({ timeout: 60_000 });
    await look(bob, "gif-playing");
    await box.evaluate((el, b64) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "image.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, PNG.toString("base64"));
    await expect(alice.page.getByRole("list", { name: "Ready to send" })).toBeVisible();
    await alice.page.getByRole("switch", { name: "View once" }).check();
    await look(alice, "paste-view-once-staged");
  });

  await part(alice, "view-once", async () => {
    await alice.page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(alice.page.getByRole("list", { name: "Ready to send" })).toBeHidden({ timeout: 60_000 });
    await openChat(bob, "Alice");
    await expect(bob.page.getByRole("button", { name: "Open once" })).toBeVisible({ timeout: 60_000 });
    await look(bob, "view-once-received");
    await bob.page.getByRole("button", { name: "Open once" }).click();
    await expect(bob.page.getByRole("dialog")).toBeVisible({ timeout: 60_000 });
    await look(bob, "view-once-open");
    await bob.page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click();
    await look(bob, "view-once-opened");
    await look(alice, "view-once-sender");
  });

  await part(alice, "video-message", async () => {
    await openChat(alice, "Bob");
    await alice.page.getByRole("button", { name: "More", exact: true }).click();
    await look(alice, "composer-more");
    await alice.page.getByRole("button", { name: "Record a video message" }).click();
    await alice.page.waitForTimeout(2_500);
    await look(alice, "video-recording");
    await alice.page.getByRole("button", { name: "Stop recording" }).click();
    await expect(alice.page.getByRole("list", { name: "Ready to send" })).toBeVisible();
    await look(alice, "video-staged");
    await alice.page.getByRole("button", { name: "Send", exact: true }).click();
    await openChat(bob, "Alice");
    await expect(bob.page.getByRole("button", { name: "Play video message" })).toBeVisible({ timeout: 90_000 });
    await look(bob, "video-received");
    await bob.page.getByRole("button", { name: "Play video message" }).click();
    await expect(bob.page.locator("video.om-video-note__player")).toBeVisible({ timeout: 60_000 });
    await look(bob, "video-playing");
  });

  await part(alice, "presence-info", async () => {
    await openChat(alice, "Bob");
    await expect(alice.page.locator(".om-conv-view__presence")).toBeVisible({ timeout: 90_000 });
    await look(alice, "presence-header");
    console.log(`PART env ${await alice.page.evaluate(() => `${String(innerWidth)}x${String(innerHeight)} hover-none=${String(matchMedia("(hover: none)").matches)} touch=${String(navigator.maxTouchPoints)}`)}`);
    await alice.page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    const bubble = alice.page.locator(".om-conv-view__bubble").filter({ hasText: "hello bob" }).first();
    await bubble.tap();
    const menu = alice.page.getByRole("dialog");
    if (await menu.isVisible()) { console.log("PART message-sheet opened by a tap"); await look(alice, "message-actions"); await menu.getByRole("button", { name: "Info" }).click(); }
    else { console.log("PART message-sheet no sheet on tap, using the button"); await alice.page.getByRole("button", { name: "Info: hello bob" }).click(); }
    await look(alice, "message-info");
    await alice.page.keyboard.press("Escape");
  });

  await part(alice, "contact-card", async () => {
    await openChat(alice, "Carol");
    await alice.page.getByRole("button", { name: /Carol/ }).last().click();
    await look(alice, "contact-page");
    await alice.page.getByRole("button", { name: "Share contact" }).click({ timeout: 20_000 });
    await look(alice, "contact-share-pick");
    await alice.page.getByRole("button", { name: "Share with Bob" }).click();
    await look(alice, "contact-shared");
    await alice.page.keyboard.press("Escape");
    await openChat(bob, "Alice");
    await expect(bob.page.getByRole("button", { name: "Connect", exact: true })).toBeVisible({ timeout: 60_000 });
    await look(bob, "contact-card-received");
    await bob.page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(bob.page.getByText("Request sent")).toBeVisible({ timeout: 60_000 });
    await look(bob, "contact-card-requested");
    await toList(carol.page);
    await expect(carol.page.getByRole("region", { name: "Message request" })).toBeVisible({ timeout: 90_000 });
    await look(carol, "contact-card-request");
  });

  await part(alice, "group-everyone", async () => {
    await createGroup(alice, "Trip", ["Bob", "Carol"]);
    await joinGroup(bob, "Trip", "Alice");
    await joinGroup(carol, "Trip", "Alice");
    await openGroup(alice, "Trip");
    const box = alice.page.getByRole("textbox", { name: "Message the group" });
    await box.fill("@");
    await look(alice, "mention-picker");
    await box.fill("@everyone we leave at 7");
    await alice.page.getByRole("button", { name: "Send", exact: true }).click();
    await toList(bob.page);
    await expect(bob.page.getByRole("option", { name: /Trip.*mentioned/ })).toBeVisible({ timeout: 60_000 });
    await look(bob, "list-mention");
    await openGroup(bob, "Trip");
    await look(bob, "group-everyone-message");
  });

  await part(alice, "group-view-once", async () => {
    await openGroup(alice, "Trip");
    await attach(alice, { name: "harbour.png", mimeType: "image/png", buffer: PNG });
    await alice.page.getByRole("switch", { name: "View once" }).check();
    await look(alice, "group-view-once-staged");
    await alice.page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(alice.page.getByRole("list", { name: "Ready to send" })).toBeHidden({ timeout: 60_000 });
    await openGroup(bob, "Trip");
    await expect(bob.page.getByRole("button", { name: "Open once" })).toBeVisible({ timeout: 60_000 });
    await look(bob, "group-view-once-received");
    await bob.page.getByRole("button", { name: "Open once" }).click();
    await expect(bob.page.getByRole("dialog")).toBeVisible({ timeout: 60_000 });
    await bob.page.getByRole("dialog").getByRole("button", { name: "Close" }).first().click();
    await expect(bob.page.getByText("Opened", { exact: true })).toBeVisible();
  });

  await part(alice, "group-link", async () => {
    await openGroup(alice, "Trip");
    await alice.page.getByRole("button", { name: /^People in Trip/ }).click();
    const people = alice.page.getByRole("dialog");
    await people.getByRole("button", { name: "More controls" }).click();
    await people.getByRole("button", { name: "Group links" }).click();
    await people.getByRole("button", { name: "Make a link" }).click();
    await people.getByRole("button", { name: "Make link" }).click();
    const text = people.locator(".om-group-links__text");
    await expect(text).toBeVisible({ timeout: 90_000 });
    const groupLink = (await text.textContent())?.trim() ?? "";
    await people.getByRole("button", { name: "Close", exact: true }).click();
    const context = await browser.newContext({ baseURL: "http://localhost:4179" });
    const dan: Person = { name: "Dan", page: await context.newPage(), context, wire: [], wasm: [], trail: [] };
    everyone.push(dan);
    await dan.page.goto(groupLink);
    await look(dan, "group-link-newcomer");
  });

  await part(alice, "reload-wallpaper", async () => {
    await alice.page.reload();
    await reopen(alice.page);
    await openChat(alice, "Bob");
    await look(alice, "chat-wallpaper");
  });

  expect(failed).toEqual([]);
});
