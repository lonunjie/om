// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asGroupId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/index";
import { GroupChat, groupApiOf, runGroupAction } from "./index";
import { groupsTestCopy as copy } from "./__fixtures__/copy";

/** jsdom has no PointerEvent: without this the events carry no pointer type, id or position. */
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "touch";
    this.isPrimary = init.isPrimary ?? true;
  }
}

beforeEach(() => {
  vi.stubGlobal("PointerEvent", TestPointerEvent);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)", addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ME = asProfileId("me");
const ANA = asConversationId("c-ana");

async function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  let n = 0;
  const services: ConversationServices = { client: h, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
  const inviteId = h.groups.simulateInvite(services.ctx, ANA, "Family");
  await act(async () => { await runGroupAction(services, "group-accept", { inviteId }); });
  const gid = groupApiOf(services)?.list(services.ctx)[0]?.conversationId ?? asGroupId("");
  h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "meet at six");
  const view = (): void => { render(<GroupChat services={services} copy={copy} groupId={gid} chats={[]} onLeft={() => {}} onReply={() => {}} onCopyText={() => Promise.resolve(true)} footer={<p>composer</p>} />); };
  return { h, services, gid, view };
}

const tap = async (text: string): Promise<void> => {
  const el = (await screen.findByText(text)).closest(".om-conv-view__bubble") as HTMLElement;
  fireEvent.pointerDown(el, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(el, { clientX: 100, clientY: 100 });
  fireEvent.click(el);
};
const menu = (): HTMLElement | null => screen.queryByRole("dialog", { name: "Message options" });
const rows = (): readonly string[] => within(within(menu() as HTMLElement).getByRole("list")).getAllByRole("button").map((b) => b.textContent);

describe("group message actions on a touch screen (ADR-UIUX-0021, ADR-0366)", () => {
  it("offers Pin and, to an admin, Remove for everyone; a removed message offers nothing", async () => {
    const { view } = await setup();
    view();
    await tap("meet at six");
    expect(rows()).toEqual(["Reply", "Copy text", "Pin for everyone", "Select", "Delete", "Remove for everyone"]);
    fireEvent.click(within(menu() as HTMLElement).getByRole("button", { name: "Remove for everyone" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));
    // A removed message offers only clearing it from this device.
    await tap("Removed by an admin");
    expect(rows()).toEqual(["Select", "Delete"]);
    expect(screen.queryByRole("button", { name: /^(Reply|Copy text|Pin for everyone|Remove for everyone)/ })).toBeNull();
  });

  it("a member who cannot post is offered no Reply and no removal", async () => {
    const { h, services, gid, view } = await setup();
    h.groups.simulateNoAuthority(services.ctx, gid);
    h.groups.simulateSettingChange(services.ctx, gid, "acct-c-ana", { members_may_send: false });
    view();
    await waitFor(() => { expect(screen.getByText("meet at six")).toBeTruthy(); });
    await tap("meet at six");
    expect(rows()).toEqual(["Copy text", "Pin for everyone", "Select", "Delete"]);
  });

  it("Select picks messages and deletes them from this device alone", async () => {
    const { h, services, gid, view } = await setup();
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "bring bread");
    view();
    await tap("meet at six");
    fireEvent.click(within(menu() as HTMLElement).getByRole("button", { name: "Select" }));
    expect(screen.queryByText("composer")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: copy.chat.select.message("bring bread") }));
    fireEvent.click(screen.getByRole("button", { name: copy.chat.select.delete }));
    fireEvent.click(screen.getByRole("button", { name: copy.chat.select.delete }));
    await waitFor(() => { expect(screen.queryByText("meet at six")).toBeNull(); });
    expect(screen.queryByText("bring bread")).toBeNull();
    expect(screen.getByText("composer")).toBeTruthy();
  });
});
