// Shared steps of the real-Core groups specs: each person is a browser context of their own (their own storage, vault, Core and groups
// module), all over the real carriage on the local reference Home (the Worker bundle in workerd). Nothing here reads Core's state: a person
// does only what a person can do on screen. The only thing passed between contexts is the invite link a person would send in any chat app.
import { writeFile } from "node:fs/promises";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { E2E_ADMISSION_SECRET, LOCKED_RELAY } from "./admission-fixture.ts";
import { chooseOwnRelay, noPasskeys, reopen, startNew, toList, walkSetup, qrInviteLink } from "./helpers.ts";

export const GROUPS_APP = "http://localhost:4180";
export const RELAY = "http://127.0.0.1:8788";
/** The setup bundle: no Home of its own, so a person picks one (the locked Home, which offers the blob spool that attachments need). */
export const SETUP_APP = "http://localhost:4179";

export interface Person {
  readonly name: string;
  readonly page: Page;
  readonly context: BrowserContext;
  /** Every request this person's page made to the Home (so a spec can check what the Home saw, and when). */
  readonly wire: { readonly url: string; readonly method: string; readonly body: Buffer | null; readonly at: number }[];
  /** URLs of every `.wasm` this page fetched. */
  readonly wasm: string[];
  /** What a failed test records: the page's console, loads, and when it talked to the Home or its wake socket (times only, no bodies). */
  readonly trail: string[];
}

function watch(name: string, page: Page, context: BrowserContext): Person {
  const wire: Person["wire"][number][] = [];
  const wasm: string[] = [];
  const trail: string[] = [];
  const note = (line: string): void => { trail.push(`${new Date().toISOString().slice(11, 23)} ${line}`); };
  page.on("console", (m) => { note(`console ${m.type()}: ${m.text()}`); });
  page.on("pageerror", (e) => { note(`page error: ${e.message}`); });
  page.on("load", () => { note("load"); });
  page.on("websocket", (ws) => {
    note("socket open");
    ws.on("framereceived", () => { note("socket frame in"); });
    ws.on("close", () => { note("socket close"); });
  });
  page.on("request", (r) => {
    if (r.url().startsWith(RELAY) || r.url().startsWith(LOCKED_RELAY)) note(`${r.method()} ${new URL(r.url()).pathname}`);
    if (r.url().startsWith(RELAY) || r.url().startsWith(LOCKED_RELAY)) wire.push({ url: r.url(), method: r.method(), body: r.postDataBuffer(), at: Date.now() });
    if (r.url().endsWith(".wasm")) wasm.push(r.url());
  });
  return { name, page, context, wire, wasm, trail };
}

// Runs in the page, so that a failed run can tell lost typing apart: which text box was focused, typed into or taken off the screen, and
// how long its text was. A box keeps its number for as long as it is the same element, so a replaced box shows as a new number.
function typingProbe(): void {
  const ids = new WeakMap<Element, number>();
  let next = 0;
  const describe = (t: unknown): string => {
    if (!(t instanceof Element)) return "?";
    let id = ids.get(t);
    if (id === undefined) { id = ++next; ids.set(t, id); }
    const label = t.getAttribute("aria-label");
    const value = t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement ? ` length=${String(t.value.length)}` : "";
    return `${t.tagName.toLowerCase()}#${String(id)}${label === null ? "" : ` "${label}"`}${value}`;
  };
  // console.log, not debug: the WebKit driver does not pass debug lines on. Clicks and submits tell a lost press from a refused send.
  for (const type of ["focusin", "focusout", "beforeinput", "input", "pointerdown", "pointerup", "click", "submit"]) {
    // Where the page is scrolled and how wide it is, at a press: a page that moves under a tap loses it.
    const where = (): string => type.startsWith("pointer") ? ` scrollX=${String(window.scrollX)} width=${String(document.documentElement.scrollWidth)}/${String(window.innerWidth)}` : "";
    document.addEventListener(type, (e) => { console.log(`probe ${type} ${describe(e.target)}${where()}`); }, true);
  }
  new MutationObserver((records) => {
    for (const node of records.flatMap((r) => [...r.removedNodes])) {
      if (!(node instanceof Element)) continue;
      for (const box of [node, ...node.querySelectorAll("textarea")]) if (box instanceof HTMLTextAreaElement) console.log(`probe removed ${describe(box)}`);
    }
  }).observe(document, { childList: true, subtree: true });
}

async function newPage(browser: Browser, baseURL = GROUPS_APP): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await noPasskeys(page);
  await page.addInitScript(typingProbe);
  return { page, context };
}

/** A first-time person who opens a group link (ADR-0373): the ordinary setup, then the groups files are fetched and the join sheet opens. */
export async function openByGroupLink(browser: Browser, name: string, link: string): Promise<Person> {
  const { page, context } = await newPage(browser);
  const p = watch(name, page, context);
  await page.goto(link);
  await startNew(page);
  await page.getByLabel("Your name").fill(name);
  await page.getByRole("button", { name: "Let's chat" }).click();
  // Not `walkSetup`: the join sheet may already cover the empty chat list, and the app restarts once for the groups files.
  await expect(page.getByRole("dialog", { name: "Join a group" })).toBeVisible({ timeout: 120_000 });
  return p;
}

/** A first-time person with no contacts, on the invite screen (their own link is one tap away). */
export async function startPerson(browser: Browser, name: string, baseURL = GROUPS_APP): Promise<Person> {
  const { page, context } = await newPage(browser, baseURL);
  const p = watch(name, page, context);
  await page.goto("/");
  await page.getByRole("button", { name: "Say hi" }).first().click();
  await walkSetup(page, { stopAt: "invite", name });
  await expect(page.getByText("E2E LOCAL RELAY, NOT PRODUCTION")).toBeVisible();
  return p;
}

/** A first-time person on the first-run setup bundle with their own locked Home (the one Home that holds files), on the invite screen. */
export async function startLockedPerson(browser: Browser, name: string, home = { address: LOCKED_RELAY, secret: E2E_ADMISSION_SECRET }): Promise<Person> {
  const { page, context } = await newPage(browser, SETUP_APP);
  const p = watch(name, page, context);
  await page.goto("/");
  await page.evaluate((hex) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("om-provider-secrets", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("secrets"); };
    open.onerror = () => { reject(new Error("seed failed")); };
    open.onsuccess = () => {
      const tx = open.result.transaction("secrets", "readwrite");
      tx.objectStore("secrets").put(Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16)), "admission-pending-v1");
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onerror = () => { open.result.close(); reject(new Error("seed failed")); };
    };
  }), home.secret.toString("hex"));
  await page.getByRole("button", { name: "Say hi" }).click();
  await chooseOwnRelay(page);
  await page.getByLabel("Address of your Beacon").fill(home.address);
  await page.getByRole("button", { name: "Check and continue" }).click();
  await expect(page.getByRole("button", { name: "Start new" })).toBeVisible({ timeout: 30_000 });
  await walkSetup(page, { stopAt: "invite", name });
  return p;
}

/** The person's own invite link, from the first-run invite screen (and leaves that screen). */
export async function firstLink(p: Person): Promise<string> {
  await p.page.getByRole("switch", { name: "Add them without asking" }).uncheck(); // this test accepts by hand (ADR-0361)
  const link = await qrInviteLink(p.page);
  expect(link).toMatch(/\/#invite\//);
  await expect(p.page.getByRole("button", { name: "Settings" })).toBeVisible();
  return link;
}

/** A further invite link from the shell: New conversation, Show my QR. */
export async function nextLink(p: Person): Promise<string> {
  await toList(p.page);
  await p.page.getByRole("button", { name: "New conversation" }).click();
  const sheet = p.page.getByRole("dialog", { name: "New conversation" });
  await sheet.getByRole("switch", { name: "Add them without asking" }).uncheck(); // this test accepts by hand (ADR-0361)
  const link = await qrInviteLink(p.page, sheet);
  expect(link).toMatch(/\/#invite\//);
  await expect(sheet).toBeHidden();
  return link;
}

/** A new person opens `link`, names themself, accepts; the inviter accepts the request. Both end with each other as an active chat. */
export async function joinByLink(browser: Browser, name: string, link: string, inviter: Person): Promise<Person> {
  const { page, context } = await newPage(browser);
  const p = watch(name, page, context);
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "What should we call you?" })).toBeVisible();
  await page.getByLabel("Your name").fill(name);
  await page.getByRole("button", { name: "Let's chat" }).click();
  await expect(page.getByRole("heading", { name: "Accept this invite?" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Accept invite" }).click();
  await expect(page.getByRole("heading", { name: inviter.name })).toBeVisible({ timeout: 60_000 });
  await toList(inviter.page);
  const request = inviter.page.getByRole("region", { name: "Message request" }).filter({ hasText: name });
  await expect(request).toBeVisible({ timeout: 60_000 });
  await request.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(inviter.page.getByRole("option", { name: new RegExp(name) })).toBeVisible({ timeout: 60_000 });
  return p;
}

/** Two people who already use OM become contacts: `accepter` opens `owner`'s link in their running app and accepts; `owner` accepts the request. */
export async function meet(accepter: Person, owner: Person, link: string): Promise<void> {
  await accepter.page.goto(link);
  await reopen(accepter.page);
  const card = accepter.page.getByRole("heading", { name: "Accept this invite?" });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await accepter.page.getByRole("button", { name: "Accept invite" }).click();
  await toList(owner.page);
  const request = owner.page.getByRole("region", { name: "Message request" }).filter({ hasText: accepter.name });
  await expect(request).toBeVisible({ timeout: 60_000 });
  await request.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(owner.page.getByRole("option", { name: new RegExp(accepter.name) })).toBeVisible({ timeout: 60_000 });
}

/** First use of groups on this device: the module is fetched, checked and kept, the app restarts onto it, and the New group sheet opens (then closed). */
export async function readyGroups(p: Person): Promise<void> {
  await toList(p.page);
  await p.page.getByRole("button", { name: "New group" }).click();
  const sheet = p.page.getByRole("dialog", { name: "New group" });
  await expect(sheet).toBeVisible({ timeout: 60_000 });
  await p.page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
}

export async function createGroup(p: Person, group: string, others: readonly string[], level?: "Hardened" | "Maximum Privacy"): Promise<void> {
  await toList(p.page);
  await p.page.getByRole("button", { name: "New group" }).click();
  const make = p.page.getByRole("dialog", { name: "New group" });
  await expect(make).toBeVisible({ timeout: 60_000 });
  await make.getByLabel("Group name (optional)").fill(group);
  for (const o of others) await make.getByRole("checkbox", { name: new RegExp(o) }).check();
  if (level !== undefined) {
    await make.getByText("Protection: Recommended").click();
    await make.getByRole("radio", { name: new RegExp(`^${level}`) }).check();
  }
  await make.getByRole("button", { name: /Create group/ }).click();
  await expect(p.page.getByRole("option", { name: new RegExp(group) })).toBeVisible();
}

/** The admin's yes, through the group's page: "Let in" on the join request of `p`. */
export async function letIn(admin: Person, p: Person, group: string): Promise<void> {
  await openGroup(admin, group);
  await admin.page.getByRole("button", { name: new RegExp(`^People in ${group}`) }).click();
  const sheet = admin.page.getByRole("dialog");
  const button = sheet.getByRole("button", { name: `Let in ${p.name}` });
  await button.click({ timeout: 60_000 });
  await expect(button).toBeHidden({ timeout: 60_000 });
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
}

/**
 * The invitation card for `group` on this person's screen, joined with one tap; then the Room is open and it is possible to send. Where the
 * group asks for an admin's yes, `admin` is the person who then lets them in.
 */
export async function joinGroup(p: Person, group: string, inviter: string, admin?: Person): Promise<void> {
  await toList(p.page);
  const card = p.page.getByRole("region", { name: "Group invitations", exact: true }).locator(".om-group-invite").filter({ hasText: group });
  // On a device that has not loaded the groups module yet the invitation is first held; opening it loads the module.
  const held = p.page.getByRole("region", { name: "Group invitations waiting" });
  await held.getByRole("button", { name: "Open invitation" }).click({ timeout: 20_000 }).catch(() => undefined);
  await expect(card.getByText(`${inviter} invited you to ${group}`)).toBeVisible({ timeout: 60_000 });
  await card.getByRole("button", { name: "Join" }).click();
  if (admin !== undefined) {
    const waiting = p.page.getByText(`Waiting to join ${group}`);
    await expect(waiting).toBeVisible();
    await expect(p.page.getByText("You\u2019re in, welcome to the group")).toHaveCount(0);
    await letIn(admin, p, group);
    await expect(waiting).toBeHidden({ timeout: 60_000 });
  }
  await openGroup(p, group);
  await expect(p.page.getByRole("textbox", { name: "Message the group" })).toBeEnabled({ timeout: 60_000 });
}

export async function openGroup(p: Person, group: string): Promise<void> {
  // Already open: a phone shows the chat alone, with no list to click in.
  if (!(await p.page.getByRole("heading", { name: group, level: 2 }).isVisible())) {
    await toList(p.page);
    await p.page.getByRole("option", { name: new RegExp(group) }).click();
  }
  await expect(p.page.getByRole("log", { name: "Group messages" })).toBeVisible();
}

export const roomLog = (p: Person) => p.page.getByRole("log", { name: "Group messages" });

/** Says `text` in the open Room and waits until it shows in this person's own log. */
export async function say(p: Person, text: string): Promise<void> {
  const box = p.page.getByRole("textbox", { name: "Message the group" });
  await expect(box).toBeEnabled({ timeout: 60_000 });
  await box.fill(text);
  await p.page.getByRole("button", { name: "Send" }).click();
  await expect(roomLog(p).getByText(text, { exact: true })).toBeVisible();
}

export async function hears(p: Person, text: string): Promise<void> {
  await expect(roomLog(p).getByText(text, { exact: true })).toBeVisible({ timeout: 60_000 });
}

/** What the Home saw is sealed objects only: no plaintext of the run, no capability or secret in a URL. */
export function expectSealedOnly(p: Person, plaintexts: readonly RegExp[]): void {
  for (const w of p.wire) {
    expect(w.url).not.toMatch(/[?#]/);
    const body = w.body?.toString("latin1") ?? "";
    for (const re of plaintexts) expect(body).not.toMatch(re);
  }
}

/** What is on the screen now: where the focus is, what each text box holds and whether a dialog is open. */
const screenState = (p: Person): Promise<string> => p.page.evaluate(() => {
  const describe = (e: Element | null): string => (e === null ? "none" : `${e.tagName.toLowerCase()} ${e.getAttribute("aria-label") ?? e.id}`);
  return JSON.stringify({
    path: location.pathname,
    focus: describe(document.activeElement),
    boxes: [...document.querySelectorAll("textarea")].map((b) => ({ box: describe(b), value: b.value })),
    dialogs: [...document.querySelectorAll("dialog[open], [role=dialog]")].map(describe),
  }, null, 2);
});

/**
 * Closes everyone; a test that failed first writes each person's screen, accessibility tree, text boxes and trail into its result folder,
 * which the browser-tests run keeps (attachments given as a body leave no file there), and the trail and tree into the log.
 */
export async function closeAll(people: readonly Person[]): Promise<void> {
  const info = test.info();
  if (info.status !== info.expectedStatus) {
    for (const p of people) {
      const file = (suffix: string): string => info.outputPath(`${p.name}-${suffix}`);
      // Each part on its own: a page that hangs or has closed must not cost the others.
      await writeFile(file("trail.txt"), p.trail.join("\n")).catch(() => undefined);
      await p.page.screenshot({ path: file("screen.png"), timeout: 10_000 }).catch(() => undefined);
      await p.page.locator("body").ariaSnapshot({ timeout: 10_000 }).then((tree) => writeFile(file("page.yml"), tree)).catch(() => undefined);
      await screenState(p).then((state) => writeFile(file("state.json"), state)).catch(() => undefined);
      // Also into the run's log: the result folder cannot be downloaded from every workspace. Made-up people and words only.
      const main = await p.page.locator("body").ariaSnapshot({ timeout: 10_000 }).catch((e: unknown) => `no snapshot: ${String(e)}`);
      console.log(`--- ${p.name}: trail (last 60) ---\n${p.trail.slice(-60).join("\n")}\n--- ${p.name}: screen ---\n${main.slice(0, 4000)}`);
    }
  }
  for (const p of people) await p.context.close().catch(() => undefined);
}
