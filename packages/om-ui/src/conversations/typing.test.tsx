// @vitest-environment jsdom
// Typing hints (ADR-0288) in the UI: nothing shows unless a host supplies the service; the switches show what Core holds, each on
// its own; Maximum Privacy asks a separate step before turning one on; the composer reports changes only (a saved draft is not
// typing); and the hint line is plain text that appears only while Core says the other person's hint is up.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { Composer, ConversationView, type ConversationServices, type TypingPrefsView, type TypingService } from "./index";

afterEach(cleanup);
const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const ME = asProfileId("me");
const A = asConversationId("c-a");

function setup(typing?: TypingService) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: A, personId: asPersonId("pa"), displayName: "Alex Doe", messages: [] }] });
  let n = 0;
  const registry = createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) });
  const services: ConversationServices = { client: h, registry, ctx: h.contextFor(ME), ...(typing === undefined ? {} : { typing }) };
  return services;
}

function fake(opts: { maximum?: boolean } = {}) {
  let prefs: TypingPrefsView = { send: false, show: false };
  const events: string[] = [];
  let tickets = 0;
  const watchers = new Map<string, (v: boolean) => void>();
  const service: TypingService = {
    prefs: () => Promise.resolve(prefs),
    set: (next, ticket) => {
      events.push(`set ${String(next.send)} ${String(next.show)} ${ticket === undefined ? "-" : String(ticket)}`);
      const turningOn = (next.send && !prefs.send) || (next.show && !prefs.show);
      const issued = ++tickets;
      if (opts.maximum === true && turningOn && ticket !== issued - 1) return Promise.resolve({ acknowledgementNeeded: true as const, ticket: issued });
      prefs = next;
      return Promise.resolve({ prefs });
    },
    input: (id) => { events.push(`input ${id}`); },
    done: (id) => { events.push(`done ${id}`); },
    watch: (id, cb) => { watchers.set(id, cb); return () => { watchers.delete(id); }; },
  };
  return { service, events, watched: (id: string) => watchers.has(id), show: (id: string, v: boolean) => { act(() => { watchers.get(id)?.(v); }); } };
}

async function openSheet(services: ConversationServices) {
  render(<ConversationView services={services} conversationId={A} copy={testCopy} />);
  await userEvent.click(await screen.findByRole("button", { name: "About Alex Doe" }));
  return screen.findByRole("dialog", { name: "About Alex Doe" });
}

describe("typing hints", () => {
  it("are not offered and never shown when the host supplies nothing", async () => {
    const sheet = await openSheet(setup());
    expect(within(sheet).queryByRole("switch", { name: /typing/i })).toBeNull();
  });

  it("start off, turn on one direction at a time and show what Core holds", async () => {
    const f = fake();
    const sheet = await openSheet(setup(f.service));
    const send = await within(sheet).findByRole<HTMLInputElement>("switch", { name: /Let them see when I'm typing/ });
    const show = within(sheet).getByRole<HTMLInputElement>("switch", { name: /Show when they're typing/ });
    expect([send.checked, show.checked]).toEqual([false, false]);
    await userEvent.click(show);
    await waitFor(() => { expect(show.checked).toBe(true); });
    expect(send.checked).toBe(false);
    expect(f.events).toEqual(["set false true -"]);
    expect(await axeViolations(sheet)).toEqual([]);
  });

  it("under Maximum Privacy asks a separate step before turning one on, and keeping it off changes nothing", async () => {
    const f = fake({ maximum: true });
    const sheet = await openSheet(setup(f.service));
    const send = await within(sheet).findByRole<HTMLInputElement>("switch", { name: /Let them see when I'm typing/ });
    await userEvent.click(send);
    expect((await within(sheet).findByRole("alert")).textContent).toBe("This shares when you are active.");
    expect(send.checked).toBe(false);
    await userEvent.click(within(sheet).getByRole("button", { name: "Keep off" }));
    expect(send.checked).toBe(false);
    await userEvent.click(send);
    await userEvent.click(await within(sheet).findByRole("button", { name: "Turn on anyway" }));
    await waitFor(() => { expect(send.checked).toBe(true); });
    expect(f.events).toEqual(["set true false -", "set true false -", "set true false 2"]);
  });

  it("the hint line appears only while Core says so", async () => {
    const f = fake();
    render(<ConversationView services={setup(f.service)} conversationId={A} copy={testCopy} />);
    await screen.findByRole("button", { name: "About Alex Doe" });
    expect(screen.queryByText("Alex Doe is typing")).toBeNull();
    // A signal before the view listens is reported to nobody.
    await waitFor(() => { expect(f.watched(A)).toBe(true); });
    f.show(A, true);
    expect(screen.getByText("Alex Doe is typing")).toBeTruthy();
    f.show(A, false);
    expect(screen.queryByText("Alex Doe is typing")).toBeNull();
  });

  it("the composer reports changes only, and a saved draft is not typing", async () => {
    const f = fake();
    const services = setup(f.service);
    function Host() {
      const [draft, setDraft] = useState("saved earlier");
      return <Composer services={services} conversationId={A} copy={testCopy} draft={draft} onDraftChange={setDraft} />;
    }
    const { unmount } = render(<Host />);
    const box = await screen.findByRole("textbox", { name: "Message" });
    expect(f.events).toEqual([]);
    await userEvent.type(box, "!");
    expect(f.events).toEqual(["input c-a"]);
    await userEvent.clear(box);
    expect(f.events.at(-1)).toBe("done c-a");
    unmount();
    expect(f.events.at(-1)).toBe("done c-a");
  });
});
