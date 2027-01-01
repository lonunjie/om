// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "@om/core-harness";
import { asGroupId, asOperationId, asProfileId, type GroupDetailView, type GroupIntent } from "@om/platform-api";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { BotChatStart, isBotChat, isBotLink } from "./BotChat";

afterEach(cleanup);

const GID = asGroupId("0a");
const ME = asProfileId("me");
const services = (groups: object): ConversationServices => {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [] });
  let n = 0;
  return { client: { ...h, groups: { available: () => true, ...groups } }, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) } as unknown as ConversationServices;
};
const detail = (more: Partial<GroupDetailView> = {}): GroupDetailView => ({
  summary: { conversationId: GID, name: "Weather bot", members: 1, invited: 0, epoch: 1 },
  people: [{ account: "me", roles: [], status: "member", display: null, you: true }],
  former: [], canSend: true, automated: [{ kind: "service", id: "51", endpoints: 1 }], ...more,
}) as GroupDetailView;
const named = (name: string) => services({ scope: () => [{ object: "service", id: "51", name }] });

describe("a one-to-one bot chat (ADR-0468)", () => {
  it("is this person alone with one bot, named as the bot", () => {
    expect(isBotChat(named("Weather bot"), detail())).toBe(true);
    // A group the person named, with a bot in it and nobody else yet, stays a group.
    expect(isBotChat(named("Helper"), detail())).toBe(false);
    const other = { account: "a", roles: [], status: "invited" as const, display: "Ana", you: false };
    expect(isBotChat(named("Weather bot"), detail({ people: [...detail().people, other] }))).toBe(false);
    expect(isBotChat(named("Weather bot"), detail({ automated: [] }))).toBe(false);
    expect(isBotChat(named("Weather bot"), detail({ automated: [{ kind: "bridge", id: "51", endpoints: 1 }] }))).toBe(false);
    expect(isBotChat(named("Weather bot"), null)).toBe(false);
  });

  it("knows a bot link from anything else", () => {
    expect(isBotLink(" om:bot/gwFQ_-9 ")).toBe(true);
    for (const t of ["om:bot/", "om:bot/a b", "https://x/#invite/abc", "hello"]) expect(isBotLink(t)).toBe(false);
  });

  const run = async (refuse: boolean) => {
    const asked: GroupIntent[] = [];
    const started: string[] = [];
    const s = services({
      botFromLink: () => Promise.resolve({ ok: true, name: "Weather bot", blob: "ab" }),
      do: (_c: unknown, intent: GroupIntent) => {
        asked.push(intent);
        if (intent.kind === "add_bot" && refuse) return Promise.resolve({ ok: false, refused: "bot_link_invalid" });
        return Promise.resolve({ ok: true, out: [], events: intent.kind === "create" ? [{ kind: "created", conversationId: GID }] : [] });
      },
      list: () => [], get: () => null,
    });
    render(<BotChatStart services={s} copy={copy} initialLink="om:bot/abc" onStarted={(id) => { started.push(id); }} />);
    // Nothing is made before the person has seen whose link it is and said yes.
    await userEvent.click(screen.getByRole("button", { name: copy.scope.bot.check }));
    expect(screen.getByText(copy.scope.bot.chatWarning)).toBeTruthy();
    expect(asked).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: copy.scope.bot.chatYes }));
    return { asked: asked.map((a) => a.kind), started };
  };

  it("makes the chat and adds the bot on one yes", async () => {
    expect(await run(false)).toEqual({ asked: ["create", "add_bot"], started: [GID] });
  });

  it("keeps no chat the bot did not get into", async () => {
    expect(await run(true)).toEqual({ asked: ["create", "add_bot", "leave"], started: [] });
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
