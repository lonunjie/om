// A person's own AI agent (ADR-0421, ADR-0427), for real: the om-agent program on this machine, two people on the real
// Core through the local reference Home. Chromium only (the page reaches the program on 127.0.0.1).
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { openSettings } from "./helpers.ts";
import { inviteAndChat } from "./invite-flow.ts";

const BASE = "http://localhost:4177";
const PROGRAM = fileURLToPath(new URL("../../agent/src/main.mjs", import.meta.url));
test.use({ baseURL: BASE });

let dir = "";
let program: ChildProcess | undefined;
test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "om-agent-e2e-"));
});
test.afterAll(() => {
  program?.kill();
  rmSync(dir, { recursive: true, force: true });
});

interface Answer { readonly result?: unknown; readonly error?: string }

test("a person connects an agent: it reads one chat, asks before it sends, and the contact can see", async ({ browser }) => {
  test.setTimeout(240_000);
  const env = { ...process.env, OM_AGENT_DIR: dir, OM_AGENT_ORIGIN: BASE };
  const code = execFileSync(process.execPath, [PROGRAM, "code"], { env }).toString().trim();
  const { apiKey } = JSON.parse(readFileSync(join(dir, "config.json"), "utf8")) as { apiKey: string };
  program = spawn(process.execPath, [PROGRAM, "serve"], { env, stdio: "inherit" });
  const ask = async (tool: string, args: Record<string, unknown> = {}): Promise<Answer> => {
    const res = await fetch("http://127.0.0.1:8737/api", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ tool, args }) });
    return (await res.json()) as Answer;
  };

  const { alice, bob } = await inviteAndChat(browser, BASE);

  await openSettings(alice);
  await alice.getByRole("button", { name: "Devices" }).filter({ hasText: "Phones and computers" }).click();
  await alice.getByRole("button", { name: "Agent access" }).click();
  await expect(alice.getByText(/Anyone you send a message to can keep it/)).toBeVisible();
  await alice.getByLabel("Connect code").fill(code);
  await alice.getByRole("button", { name: "Connect", exact: true }).click();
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

  // Bob's chat info says so.
  await bob.getByRole("button", { name: "About Alice" }).click();
  const info = bob.getByRole("dialog");
  await expect(info.getByText("Alice uses an AI agent that can read this chat and help write replies.")).toBeVisible({ timeout: 60_000 });

  await alice.getByRole("button", { name: "Disconnect" }).click();
  await expect(info.getByText(/uses an AI agent/)).toHaveCount(0, { timeout: 60_000 });
  await expect(async () => {
    expect((await ask("list_chats")).error).toContain("not connected");
  }).toPass({ timeout: 30_000 });
});
