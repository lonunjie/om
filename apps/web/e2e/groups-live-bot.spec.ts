// A bot in a group, end to end (ADR-0445, ADR-0446, ADR-0448): the real app with the groups module, the bot program as a person would run it
// (`node apps/bot/dist/om-bot.mjs`, on the same release module), and a local Beacon of the bot's owner. The person makes the group, adds
// the bot from the link it prints, the two talk, and the person removes it. Nothing here reads Core's state.
import { spawn, execFile, type ChildProcessByStdio } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test, type Locator } from "@playwright/test";
import { E2E_ADMISSION_SECRET, LOCKED_RELAY } from "./admission-fixture.ts";
import { closeAll, createGroup, firstLink, hears, joinByLink, joinGroup, openGroup, readyGroups, roomLog, say, startPerson, type Person } from "./groups-live-people.ts";

const run = promisify(execFile);
const BOT = fileURLToPath(new URL("../../bot/dist/om-bot.mjs", import.meta.url));
const MODULE = fileURLToPath(new URL("../../../packages/om-core-wasm/dist/om_wasm_groups.wasm", import.meta.url));

interface Line { readonly kind?: string; readonly conversationId?: string; readonly text?: string; readonly error?: string; readonly link?: string }

/** The group's sheet, on the page that holds its bots. */
async function moreControls(p: Person): Promise<Locator> {
  await openGroup(p, "Book club");
  await p.page.getByRole("button", { name: /^People in Book club/ }).click();
  const sheet = p.page.getByRole("dialog");
  await sheet.getByRole("button", { name: "More controls" }).click();
  return sheet;
}

test("a bot joins a group from its link, hears what is said, answers, and is removed", async ({ browser }) => {
  test.setTimeout(240_000);
  const dir = await mkdtemp(join(tmpdir(), "om-bot-"));
  const env = { ...process.env, OM_BOT_DIR: dir, OM_BOT_WASM: MODULE, OM_BOT_ALLOW_LOOPBACK: "1", OM_BOT_ADMISSION: E2E_ADMISSION_SECRET.toString("hex") };
  const people: Person[] = [];
  let bot: ChildProcessByStdio<Writable, Readable, null> | undefined;
  const heard: Line[] = [];
  const bySoon = (wanted: Partial<Line>) => expect.poll(() => heard, { timeout: 60_000 }).toContainEqual(expect.objectContaining(wanted));
  try {
    const ana = await startPerson(browser, "Ana");
    people.push(ana);
    const ben = await joinByLink(browser, "Ben", await firstLink(ana), ana);
    people.push(ben);
    await readyGroups(ana);
    await createGroup(ana, "Book club", ["Ben"]);
    await joinGroup(ben, "Book club", "Ana");

    await run(process.execPath, [BOT, "init", LOCKED_RELAY], { env });
    const card = JSON.parse((await run(process.execPath, [BOT, "card", "Weather bot"], { env })).stdout) as Line;
    expect(card.link).toMatch(/^om:bot\//);

    const sheet = await moreControls(ana);
    await sheet.getByRole("button", { name: "Add a bot" }).click();
    await sheet.getByLabel("Bot link").fill(card.link ?? "");
    await sheet.getByRole("button", { name: "Check link" }).click();
    await sheet.getByRole("button", { name: "Add bot" }).click();
    await expect(sheet.getByText("Bot added.")).toBeVisible({ timeout: 60_000 });

    const running = spawn(process.execPath, [BOT, "run"], { env, stdio: ["pipe", "pipe", "inherit"] });
    bot = running;
    createInterface({ input: running.stdout }).on("line", (line) => { heard.push(JSON.parse(line) as Line); });
    await bySoon({ kind: "joined" });
    const conversationId = heard.find((l) => l.kind === "joined")?.conversationId ?? "";
    await expect(sheet.getByText("Weather bot", { exact: true })).toBeVisible();
    await expect(sheet.getByText("Reads everything said here. Can post here.")).toBeVisible({ timeout: 60_000 });
    await sheet.getByRole("button", { name: "Close", exact: true }).click();

    await openGroup(ana, "Book club");
    await say(ana, "rain today?");
    await bySoon({ kind: "message", text: "rain today?" });
    running.stdin.write(`${JSON.stringify({ conversationId, text: "rain at three" })}\n`);
    await hears(ana, "rain at three");
    // Ben, who added nothing, is told in the chat and on the group's page that a bot reads it.
    await openGroup(ben, "Book club");
    await hears(ben, "rain at three");
    await expect(roomLog(ben).getByText("Ana added a bot. It can read everything said here.")).toBeVisible();
    await ben.page.getByRole("button", { name: /^People in Book club/ }).click();
    await expect(ben.page.getByRole("dialog").getByText("A bot reads everything said here.")).toBeVisible();

    await ben.page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    const again = await moreControls(ana);
    await again.getByRole("button", { name: "Remove", exact: true }).last().click();
    await again.getByRole("group", { name: "Remove Weather bot?" }).getByRole("button", { name: "Remove", exact: true }).click();
    await bySoon({ kind: "removed" });
    expect(heard.filter((l) => l.kind === "error")).toEqual([]);
  } finally {
    bot?.kill();
    await closeAll(people);
    await rm(dir, { recursive: true, force: true });
  }
});

test("a person chats with a bot one-to-one, from its link alone", async ({ browser }) => {
  test.setTimeout(240_000);
  const dir = await mkdtemp(join(tmpdir(), "om-bot-"));
  const env = { ...process.env, OM_BOT_DIR: dir, OM_BOT_WASM: MODULE, OM_BOT_ALLOW_LOOPBACK: "1", OM_BOT_ADMISSION: E2E_ADMISSION_SECRET.toString("hex") };
  const people: Person[] = [];
  let bot: ChildProcessByStdio<Writable, Readable, null> | undefined;
  const heard: Line[] = [];
  const bySoon = (wanted: Partial<Line>) => expect.poll(() => heard, { timeout: 60_000 }).toContainEqual(expect.objectContaining(wanted));
  try {
    const ana = await startPerson(browser, "Ana");
    people.push(ana);
    await readyGroups(ana);
    await run(process.execPath, [BOT, "init", LOCKED_RELAY], { env });
    const card = JSON.parse((await run(process.execPath, [BOT, "card", "Weather bot"], { env })).stdout) as Line;

    // Pasted into the Omnibar: nothing is made until the person has read what it means and said yes.
    await ana.page.keyboard.press("Control+k");
    await ana.page.getByRole("combobox", { name: "Omnibar" }).fill(card.link ?? "");
    await ana.page.getByRole("option", { name: /Chat with a bot/ }).click();
    const sheet = ana.page.getByRole("dialog", { name: "Chat with a bot" });
    await sheet.getByRole("button", { name: "Check link" }).click();
    await expect(sheet.getByText("Chat with Weather bot?")).toBeVisible({ timeout: 60_000 });
    await sheet.getByRole("button", { name: "Start chat" }).click();
    await expect(sheet).toBeHidden({ timeout: 60_000 });
    await expect(ana.page.getByText("Bot. Whoever runs it reads what you write here.")).toBeVisible({ timeout: 60_000 });

    const running = spawn(process.execPath, [BOT, "run"], { env, stdio: ["pipe", "pipe", "inherit"] });
    bot = running;
    createInterface({ input: running.stdout }).on("line", (line) => { heard.push(JSON.parse(line) as Line); });
    await bySoon({ kind: "joined" });
    const conversationId = heard.find((l) => l.kind === "joined")?.conversationId ?? "";
    await say(ana, "rain today?");
    await bySoon({ kind: "message", text: "rain today?" });
    running.stdin.write(`${JSON.stringify({ conversationId, text: "rain at three" })}\n`);
    await hears(ana, "rain at three");
    // On a phone the open chat covers the list.
    const back = ana.page.getByRole("button", { name: "Back to chats" });
    if (await back.isVisible()) await back.click();
    await expect(ana.page.getByRole("option", { name: /Weather bot.*Bot/ })).toBeVisible();
    expect(heard.filter((l) => l.kind === "error")).toEqual([]);
  } finally {
    bot?.kill();
    await closeAll(people);
    await rm(dir, { recursive: true, force: true });
  }
});
