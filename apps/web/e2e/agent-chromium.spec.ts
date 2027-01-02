// A person's own AI agent (ADR-0421, ADR-0427), for real: the om-agent program on this machine, two people on the real
// Core through the local reference Home. Chromium only (the page reaches the program on 127.0.0.1).
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import {
  GROUPS_APP, closeAll, createGroup, firstLink, hears, joinByLink, joinGroup, openGroup, readyGroups, roomLog, say, startPerson, type Person,
} from "./groups-live-people.ts";
import { reopen } from "./helpers.ts";
import { inviteAndChat } from "./invite-flow.ts";

const BASE = "http://localhost:4177";
const PROGRAM = fileURLToPath(new URL("../../agent/src/main.mjs", import.meta.url));
test.use({ baseURL: BASE });

let dir = "";
let program: ChildProcess | undefined;
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "om-agent-e2e-"));
});
test.afterEach(async () => {
  // Both tests use the program's one port, so wait for it to be free.
  const running = program;
  program = undefined;
  if (running !== undefined && running.exitCode === null) await new Promise((done) => { running.once("exit", done); running.kill(); });
  rmSync(dir, { recursive: true, force: true });
});

interface Answer { readonly result?: unknown; readonly error?: string }

/** The person's program, running for the app at `origin`: its connect code and a way to ask it what the agent would. */
function startProgram(origin: string): { readonly code: string; readonly ask: (tool: string, args?: Record<string, unknown>) => Promise<Answer> } {
  const env = { ...process.env, OM_AGENT_DIR: dir, OM_AGENT_ORIGIN: origin };
  const code = execFileSync(process.execPath, [PROGRAM, "code"], { env }).toString().trim();
  const { apiKey } = JSON.parse(readFileSync(join(dir, "config.json"), "utf8")) as { apiKey: string };
  program = spawn(process.execPath, [PROGRAM, "serve"], { env, stdio: "inherit" });
  const ask = async (tool: string, args: Record<string, unknown> = {}): Promise<Answer> => {
    const res = await fetch("http://127.0.0.1:8737/api", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ tool, args }) });
    return (await res.json()) as Answer;
  };
  return { code, ask };
}

test("a person connects an agent: it reads one chat, asks before it sends, and the contact can see", async ({ browser }) => {
  test.setTimeout(240_000);
  const { code, ask } = startProgram(BASE);

  const { alice, bob } = await inviteAndChat(browser, BASE);

  await alice.goto("/settings/devices"); // from inside a chat on a phone-sized screen there is no Settings button
  await alice.getByRole("button", { name: "Agent access" }).click();
  await expect(alice.getByText(/Anyone you send a message to can keep it/)).toBeVisible();
  await alice.getByLabel("Connect code").fill(code);
  // No end date is allowed, and asks twice (ADR-0471).
  await alice.getByLabel("Stays connected for").selectOption({ label: "No end date (dangerous)" });
  await alice.getByRole("button", { name: "Connect", exact: true }).click();
  await alice.getByRole("dialog", { name: "Connect with no end date?" }).getByRole("button", { name: "Connect with no end date" }).click();
  await expect(alice.getByText(/, until you disconnect it$/)).toBeVisible({ timeout: 30_000 });
  await expect(alice.getByText("Connected. It works while OM is open.")).toBeVisible({ timeout: 30_000 });

  // No chat until one is chosen.
  expect((await ask("list_chats")).result).toEqual([]);
  await alice.getByLabel("Access to Bob").selectOption("ask");
  await expect(async () => {
    expect((await ask("list_chats")).result).toEqual([expect.objectContaining({ name: "Bob", may: "ask" })]);
  }).toPass({ timeout: 60_000 });
  const chat = ((await ask("list_chats")).result as { chat: string }[])[0]?.chat ?? "";
  expect(JSON.stringify((await ask("read_chat", { chat })).result)).toContain("hello bob");

  // A send waits for the person, who sees the exact words. No is no.
  const refused = ask("send_message", { chat, text: "do not send this" });
  const question = alice.getByRole("dialog", { name: "Send this to Bob?" });
  await expect(question).toContainText("do not send this");
  await question.getByRole("button", { name: "Don't send" }).last().click();
  expect((await refused).error).toBe("The person did not approve it.");

  const sent = ask("send_message", { chat, text: "sent with my yes" });
  await expect(question).toContainText("sent with my yes");
  await question.getByRole("button", { name: "Send", exact: true }).click();
  expect((await sent).result).toEqual({ sent: true });
  await expect(bob.getByRole("log").getByText("sent with my yes")).toBeVisible({ timeout: 60_000 });
  await expect(bob.getByRole("log").getByText("do not send this")).toHaveCount(0);
  await expect(alice.getByText("Sent to Bob after your yes")).toBeVisible();

  // Sending on its own is a separate choice. No question is asked, and Bob sees that an agent wrote it.
  const marks = bob.getByRole("log").locator("[data-by-agent]");
  await expect(marks).toHaveCount(0);
  await alice.getByLabel("Access to Bob").selectOption("send");
  // Wait until the choice has landed: a send asked for while the chat is still "ask" waits for the person's yes.
  await expect(async () => {
    expect((await ask("list_chats")).result).toEqual([expect.objectContaining({ name: "Bob", may: "send" })]);
  }).toPass({ timeout: 60_000 });
  const sendsAlone = async (text: string): Promise<void> => {
    // Refused until Bob has been told, then sent once.
    await expect(async () => {
      expect((await ask("send_message", { chat, text })).result).toEqual({ sent: true });
    }).toPass({ timeout: 60_000 });
    await expect(bob.getByRole("log").getByText(text)).toBeVisible({ timeout: 60_000 });
  };
  await sendsAlone("on my way");
  await expect(question).toHaveCount(0);
  await expect(marks).toHaveText(["AI agent"]);
  await expect(alice.getByText("Sent to Bob on its own")).toBeVisible();

  // With the mark turned off, the next one is shown to Bob as an ordinary message.
  const markSwitch = alice.getByRole("switch", { name: "Mark what it sends on its own" });
  await markSwitch.click();
  await expect(markSwitch).not.toBeChecked();
  await sendsAlone("running late");
  await expect(marks).toHaveCount(1);

  // Bob's chat info says so.
  await bob.getByRole("button", { name: "About Alice" }).click();
  const info = bob.getByRole("dialog");
  await expect(info.getByText("Alice uses an AI agent that can read this chat and send messages in it on its own.")).toBeVisible({ timeout: 60_000 });

  await alice.getByRole("button", { name: "Disconnect" }).click();
  await expect(info.getByText(/uses an AI agent/)).toHaveCount(0, { timeout: 60_000 });
  await expect(async () => {
    expect((await ask("list_chats")).error).toContain("not connected");
  }).toPass({ timeout: 30_000 });
});

test("an agent sends in a group on its own: everyone sees the line, and the message says who wrote it", async ({ browser }) => {
  test.setTimeout(300_000);
  const { code, ask } = startProgram(GROUPS_APP);
  const everyone: Person[] = [];
  try {
    const alice = await startPerson(browser, "Alice");
    everyone.push(alice);
    const bob = await joinByLink(browser, "Bob", await firstLink(alice), alice);
    everyone.push(bob);
    await readyGroups(bob);
    await createGroup(alice, "Family", ["Bob"]);
    await joinGroup(bob, "Family", "Alice");
    await openGroup(alice, "Family");
    await say(alice, "dinner at eight?");
    await hears(bob, "dinner at eight?");

    await alice.page.goto("/settings/devices");
    await reopen(alice.page);
    await alice.page.getByRole("button", { name: "Agent access" }).click();
    await alice.page.getByLabel("Connect code").fill(code);
    await alice.page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(alice.page.getByText("Connected. It works while OM is open.")).toBeVisible({ timeout: 30_000 });
    await alice.page.getByLabel("Access to Family").selectOption("send");

    await expect(async () => {
      expect((await ask("list_chats")).result).toEqual([expect.objectContaining({ name: "Family", may: "send", group: true })]);
    }).toPass({ timeout: 60_000 });
    const chat = ((await ask("list_chats")).result as { chat: string }[])[0]?.chat ?? "";
    expect(JSON.stringify((await ask("read_chat", { chat })).result)).toContain("dinner at eight?");
    await expect(async () => {
      expect((await ask("send_message", { chat, text: "I will bring the rice" })).result).toEqual({ sent: true });
    }).toPass({ timeout: 60_000 });
    await hears(bob, "I will bring the rice");
    await expect(roomLog(bob).locator("[data-by-agent]")).toHaveText(["AI agent"]);

    await bob.page.getByRole("button", { name: /^People in Family/ }).click();
    const info = bob.page.getByRole("dialog");
    await expect(info.getByText("Alice uses an AI agent that can read this group and send messages in it on its own.")).toBeVisible({ timeout: 60_000 });

    await alice.page.getByLabel("Access to Family").selectOption("");
    await expect(info.getByText(/uses an AI agent/)).toHaveCount(0, { timeout: 60_000 });

    // The whole-account switch asks first, then covers every chat and group.
    await alice.page.getByRole("button", { name: "Give it every chat" }).click();
    const warning = alice.page.getByRole("dialog", { name: "Give your agent every chat?" });
    await expect(warning).toContainText("could try to trick it");
    await warning.getByRole("button", { name: "Give it every chat" }).click();
    await expect(alice.page.getByText("It has every chat, new ones too, and sends on its own.")).toBeVisible();
    await expect(async () => {
      expect((await ask("list_chats")).result).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "Family", may: "send" }), expect.objectContaining({ name: "Bob", may: "send" }),
      ]));
    }).toPass({ timeout: 60_000 });
    await expect(info.getByText("Alice uses an AI agent that can read this group and send messages in it on its own.")).toBeVisible({ timeout: 60_000 });

    await alice.page.getByRole("button", { name: "Disconnect" }).click();
    await expect(info.getByText(/uses an AI agent/)).toHaveCount(0, { timeout: 60_000 });
  } finally {
    await closeAll(everyone);
  }
});
