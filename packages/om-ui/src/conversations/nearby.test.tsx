// @vitest-environment jsdom
// "Find each other on the same Wi-Fi" in the contact sheet: only when a host supplies the service, off by default, shows what Core
// reports (never what was tapped), says why it cannot be changed, and fails visibly.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { splitCode } from "./nearbyParts";
import { ConversationView, type ConversationServices, type NearbyLinkService, type NearbyLinkStep, type NearbyService, type NearbyView } from "./index";

afterEach(cleanup);
const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const ME = asProfileId("me");
const A = asConversationId("c-a");

function setup(nearby?: NearbyService) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: A, personId: asPersonId("pa"), displayName: "Alex Doe", messages: [] }] });
  let n = 0;
  const registry = createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) });
  const services: ConversationServices = { client: h, registry, ctx: h.contextFor(ME), ...(nearby === undefined ? {} : { nearby }) };
  return services;
}

function fake(initial: NearbyView, platform: NearbyService["platform"] = "available", rule?: (on: boolean, now: NearbyView) => NearbyView | "reject") {
  let now = initial;
  const calls: boolean[] = [];
  const service: NearbyService = {
    platform,
    state: () => Promise.resolve(now),
    set: (_id, on) => {
      calls.push(on);
      const r = rule ? rule(on, now) : { ...now, enabled: on };
      if (r === "reject") return Promise.reject(new Error("unreachable"));
      now = r;
      return Promise.resolve(r);
    },
  };
  return { service, calls };
}

const NAME = /Find each other on the same Wi-Fi/;
const nearbySwitch = (sheet: HTMLElement): Promise<HTMLInputElement> => within(sheet).findByRole<HTMLInputElement>("switch", { name: NAME });

async function openSheet(services: ConversationServices) {
  render(<ConversationView services={services} conversationId={A} copy={testCopy} />);
  await userEvent.click(await screen.findByRole("button", { name: "About Alex Doe" }));
  return screen.findByRole("dialog", { name: "About Alex Doe" });
}

describe("find each other on the same Wi-Fi", () => {
  it("is not offered when the host supplies nothing", async () => {
    const sheet = await openSheet(setup());
    expect(within(sheet).queryByText("Find each other on the same Wi-Fi")).toBeNull();
  });

  it("is off by default, turns on only as Core says, says the cost, and is accessible", async () => {
    const { service, calls } = fake({ enabled: false, available: true });
    const sheet = await openSheet(setup(service));
    const toggle = await nearbySwitch(sheet);
    expect(toggle.checked).toBe(false);
    expect(within(sheet).getByText(/They can tell when you are nearby/)).toBeTruthy();
    expect(within(sheet).getByText("Off.")).toBeTruthy();
    expect(await axeViolations(sheet)).toEqual([]);
    await userEvent.click(toggle);
    await waitFor(() => { expect(toggle.checked).toBe(true); });
    expect(calls).toEqual([true]);
    expect(within(sheet).getByText("On for this person.")).toBeTruthy();
    await userEvent.click(toggle);
    await waitFor(() => { expect(toggle.checked).toBe(false); });
    expect(calls).toEqual([true, false]);
  });

  it("keeps keyboard focus while Core answers, and takes no second change until it has", async () => {
    let answer: (v: NearbyView) => void = () => undefined;
    const calls: boolean[] = [];
    const service: NearbyService = {
      platform: "available",
      state: () => Promise.resolve({ enabled: false, available: true }),
      set: (_id, on) => { calls.push(on); return new Promise<NearbyView>((r) => { answer = r; }); },
    };
    const sheet = await openSheet(setup(service));
    const toggle = await nearbySwitch(sheet);
    toggle.focus();
    await userEvent.keyboard(" ");
    await userEvent.keyboard(" ");
    expect(calls).toEqual([true]);
    expect(toggle.disabled).toBe(false);
    expect(document.activeElement).toBe(toggle);
    act(() => { answer({ enabled: true, available: true }); });
    await waitFor(() => { expect(toggle.checked).toBe(true); });
    expect(document.activeElement).toBe(toggle);
  });

  it("shows what Core answers, not what was tapped", async () => {
    const { service } = fake({ enabled: false, available: true }, "available", () => ({ enabled: false, available: false }));
    const sheet = await openSheet(setup(service));
    const toggle = await nearbySwitch(sheet);
    await userEvent.click(toggle);
    await within(sheet).findByText(/Not available right now/);
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
  });

  it("cannot be turned on when Core does not allow it, and says so in words", async () => {
    const { service, calls } = fake({ enabled: false, available: false });
    const sheet = await openSheet(setup(service));
    const toggle = await nearbySwitch(sheet);
    expect(toggle.disabled).toBe(true);
    expect(within(sheet).getByText(/Not available right now/)).toBeTruthy();
    await userEvent.click(toggle);
    expect(calls).toEqual([]);
    expect(await axeViolations(sheet)).toEqual([]);
  });

  it("can always be turned off, even when it could not be turned on now", async () => {
    const { service, calls } = fake({ enabled: true, available: false });
    const sheet = await openSheet(setup(service));
    const toggle = await nearbySwitch(sheet);
    expect(toggle.disabled).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => { expect(calls).toEqual([false]); });
  });

  it("says when this device cannot do it, and when it can only in part", async () => {
    const no = fake({ enabled: false, available: true }, "unavailable");
    const sheetNo = await openSheet(setup(no.service));
    expect((await nearbySwitch(sheetNo)).disabled).toBe(true);
    expect(within(sheetNo).getByText("This device can’t do this.")).toBeTruthy();
    cleanup();
    const some = fake({ enabled: false, available: true }, "partial");
    const sheetSome = await openSheet(setup(some.service));
    expect((await nearbySwitch(sheetSome)).disabled).toBe(false);
    expect(within(sheetSome).getByText("This device may not find them every time.")).toBeTruthy();
  });

  it("fails visibly and leaves the switch where it was", async () => {
    const { service } = fake({ enabled: false, available: true }, "available", () => "reject");
    const sheet = await openSheet(setup(service));
    const toggle = await nearbySwitch(sheet);
    await userEvent.click(toggle);
    expect((await within(sheet).findByRole("alert")).textContent).toBe("Couldn’t change this setting.");
    expect(toggle.checked).toBe(false);
  });
});

/** A fake two-code link: the attempt's steps are pushed by the test. */
function fakeLink(opts: { scan?: () => Promise<string | null> } = {}) {
  const attempts: { first: "show" | "scan"; given: string[]; push: (s: NearbyLinkStep) => void; cancelled: boolean }[] = [];
  const link: NearbyLinkService = {
    start: (_id, first) => {
      const listeners: ((s: NearbyLinkStep) => void)[] = [];
      const rec = { first, given: [] as string[], push: (s: NearbyLinkStep) => { for (const l of listeners) l(s); }, cancelled: false };
      attempts.push(rec);
      return {
        onStep: (cb) => { listeners.push(cb); },
        give: (code) => { if (!code.startsWith("CODE")) return false; rec.given.push(code); return true; },
        cancel: () => { rec.cancelled = true; },
      };
    },
    renderQr: (code) => <svg data-testid="qr" aria-hidden="true"><title>{code}</title></svg>,
    ...(opts.scan === undefined ? {} : { scanQr: opts.scan }),
  };
  return { link, attempts };
}

describe("connect now on the same Wi-Fi", () => {
  it("is offered only when the choice is on and the host can carry it", async () => {
    const { link } = fakeLink();
    const off = fake({ enabled: false, available: true });
    const sheetOff = await openSheet(setup({ ...off.service, link }));
    await nearbySwitch(sheetOff);
    expect(within(sheetOff).queryByRole("button", { name: "Connect now" })).toBeNull();
    cleanup();
    const noLink = fake({ enabled: true, available: true });
    const sheetNoLink = await openSheet(setup(noLink.service));
    await nearbySwitch(sheetNoLink);
    expect(within(sheetNoLink).queryByRole("button", { name: "Connect now" })).toBeNull();
  });

  it("shows my code, then reads theirs by scanning, and says when it connected", async () => {
    const { link, attempts } = fakeLink({ scan: () => Promise.resolve("CODE-THEIRS") });
    const on = fake({ enabled: true, available: true });
    const sheet = await openSheet(setup({ ...on.service, link }));
    await userEvent.click(await within(sheet).findByRole("button", { name: "Connect now" }));
    expect(within(sheet).getByText(/One of you shows a code and the other scans it/)).toBeTruthy();
    await userEvent.click(within(sheet).getByRole("button", { name: "Show my code" }));
    const a = attempts[0];
    if (a === undefined) throw new Error("no attempt");
    expect(a.first).toBe("show");
    act(() => { a.push({ kind: "show", code: "CODE-MINE" }); });
    expect(within(sheet).getByTestId("qr")).toBeTruthy();
    expect(within(sheet).getByLabelText<HTMLTextAreaElement>("Your code").value).toBe("CODE-MINE");
    expect(within(sheet).getByText(/point their camera at this/)).toBeTruthy();
    expect(await axeViolations(sheet)).toEqual([]);
    await userEvent.click(within(sheet).getByRole("button", { name: "Scan their code" }));
    await waitFor(() => { expect(a.given).toEqual(["CODE-THEIRS"]); });
    expect(within(sheet).getByText("Connecting…")).toBeTruthy();
    act(() => { a.push({ kind: "connected" }); });
    expect(within(sheet).getByText(/your messages go straight across/)).toBeTruthy();
  });

  it("shows a long code as several QR codes one at a time, and joins theirs from several scans", async () => {
    const mine = "CODE-" + "m".repeat(2495);
    const theirs = "CODE-" + "t".repeat(2495);
    const parts = splitCode(theirs);
    let next = 0;
    const { link, attempts } = fakeLink({ scan: () => Promise.resolve(parts[next++] ?? null) });
    const on = fake({ enabled: true, available: true });
    const sheet = await openSheet(setup({ ...on.service, link }));
    await userEvent.click(await within(sheet).findByRole("button", { name: "Connect now" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Show my code" }));
    const a = attempts[0];
    if (a === undefined) throw new Error("no attempt");
    act(() => { a.push({ kind: "show", code: mine }); });
    const title = (): string => within(sheet).getByTestId("qr").textContent;
    expect(within(sheet).getByText("Code 1 of 3. Let them scan each one.")).toBeTruthy();
    expect(title()).toBe(splitCode(mine)[0]);
    expect(within(sheet).getByLabelText<HTMLTextAreaElement>("Your code").value).toBe(mine);
    await userEvent.click(within(sheet).getByRole("button", { name: "Show the next code" }));
    expect(title()).toBe(splitCode(mine)[1]);
    expect(await axeViolations(sheet)).toEqual([]);
    for (let i = 0; i < 2; i++) await userEvent.click(within(sheet).getByRole("button", { name: "Scan their code" }));
    expect(within(sheet).getByText("Got 2 of 3. Now scan the next code on their screen.")).toBeTruthy();
    expect(a.given).toEqual([]);
    await userEvent.click(within(sheet).getByRole("button", { name: "Scan their code" }));
    await waitFor(() => { expect(a.given).toEqual([theirs]); });
  });

  it("scans theirs first by paste, says when the text is not a code, then shows mine back", async () => {
    const { link, attempts } = fakeLink();
    const on = fake({ enabled: true, available: true });
    const sheet = await openSheet(setup({ ...on.service, link }));
    await userEvent.click(await within(sheet).findByRole("button", { name: "Connect now" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Scan their code" }));
    const a = attempts[0];
    if (a === undefined) throw new Error("no attempt");
    expect(a.first).toBe("scan");
    const paste = within(sheet).getByLabelText("Or paste their code");
    await userEvent.type(paste, "hello");
    await userEvent.click(within(sheet).getByRole("button", { name: "Use this code" }));
    expect(within(sheet).getByRole("alert").textContent).toBe("That isn’t a code from OM. Check that you copied all of it.");
    await userEvent.clear(paste);
    await userEvent.type(paste, "CODE-THEIRS");
    await userEvent.click(within(sheet).getByRole("button", { name: "Use this code" }));
    expect(a.given).toEqual(["CODE-THEIRS"]);
    act(() => { a.push({ kind: "show", code: "CODE-MINE" }); });
    expect(within(sheet).getByText("Now let them scan this code from your screen.")).toBeTruthy();
    expect(within(sheet).queryByLabelText("Or paste their code")).toBeNull();
  });

  it("says what to do when it fails, and offers to try again; cancel stops the attempt", async () => {
    const { link, attempts } = fakeLink();
    const on = fake({ enabled: true, available: true });
    const sheet = await openSheet(setup({ ...on.service, link }));
    await userEvent.click(await within(sheet).findByRole("button", { name: "Connect now" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Show my code" }));
    act(() => { attempts[0]?.push({ kind: "failed", reason: "wrong_code" }); });
    expect(within(sheet).getByRole("alert").textContent).toMatch(/isn’t from them, or it’s old/);
    await userEvent.click(within(sheet).getByRole("button", { name: "Try again" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Show my code" }));
    act(() => { attempts[1]?.push({ kind: "failed", reason: "connection" }); });
    expect(within(sheet).getByRole("alert").textContent).toMatch(/same Wi-Fi, then try again/);
    await userEvent.click(within(sheet).getByRole("button", { name: "Try again" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Scan their code" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    expect(attempts[2]?.cancelled).toBe(true);
    expect(within(sheet).getByRole("button", { name: "Connect now" })).toBeTruthy();
  });
});
