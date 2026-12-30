// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { CloudflareSignIn, type CloudflareSetupOutcome, type CloudflareSignInServices } from "./CloudflareSignIn";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const copy = testCopy.relay.cloudflare.signIn;
function rig(over: Partial<CloudflareSignInServices> & { outcomes?: CloudflareSetupOutcome[] } = {}) {
  const outcomes = [...(over.outcomes ?? [{ kind: "connected", revokeFailed: false }])];
  const finish = vi.fn<CloudflareSignInServices["finish"]>((progress) => { progress("deploying"); return Promise.resolve(outcomes.shift() ?? { kind: "connected", revokeFailed: false }); });
  const services: CloudflareSignInServices = {
    start: over.start ?? vi.fn(() => Promise.resolve(true)),
    isReturn: over.isReturn ?? (() => false),
    finish: over.finish ?? finish,
    check: over.check ?? vi.fn(() => Promise.resolve({ kind: "connected", revokeFailed: false } as const)),
    ...(over.startPending === undefined ? {} : { startPending: over.startPending }),
    ...(over.asksForCalls === undefined ? {} : { asksForCalls: over.asksForCalls }),
    ...(over.choose === undefined ? {} : { choose: over.choose }),
    ...(over.decline === undefined ? {} : { decline: over.decline }),
  };
  const onConnected = vi.fn();
  render(<CloudflareSignIn services={services} copy={copy} onConnected={onConnected} idPrefix="t" />);
  return { services, finish, onConnected };
}

describe("CloudflareSignIn (ADR-0349)", () => {
  it("keeps the card to one short line, has the account-wide permission behind its info button before any sign-in, and opens the sign-in on a press", async () => {
    const start = vi.fn(() => Promise.resolve(true));
    rig({ start });
    expect(screen.getByText(copy.line).closest("[hidden]")).toBeNull();
    const info = screen.getByRole("button", { name: copy.learnMore });
    expect(info.getAttribute("aria-expanded")).toBe("false");
    for (const p of [copy.intro, copy.permission, copy.account]) expect(screen.getByText(p).closest("[hidden]")).not.toBeNull();
    await userEvent.click(info);
    expect(screen.getByText(copy.permission).closest("[hidden]")).toBeNull();
    expect(screen.getByRole("region", { name: copy.heading })).toBeTruthy(); // named for screen readers; the button says it on screen
    await userEvent.click(screen.getByRole("button", { name: copy.start }));
    expect(start).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toBe(copy.opening);
  });

  it("finishes a return once, lets the person choose among several accounts, and carries on when stored", async () => {
    const { finish, onConnected } = rig({ isReturn: () => true, outcomes: [{ kind: "choose_account", accounts: [{ id: "a1", name: "Home" }, { id: "a2", name: "Work" }] }, { kind: "connected", revokeFailed: false }] });
    await userEvent.click(await screen.findByRole("button", { name: copy.use("Work") }));
    await waitFor(() => { expect(onConnected).toHaveBeenCalledOnce(); });
    expect(finish).toHaveBeenCalledTimes(2);
    expect(finish.mock.calls[1]?.[1]).toBe("a2");
  });

  it("explains a refusal, offers to sign in again, and says where to remove a permission that could not be handed back", async () => {
    rig({ isReturn: () => true, outcomes: [{ kind: "failed", reason: "declined", revokeFailed: true }] });
    expect((await screen.findByRole("alert")).textContent).toBe(copy.failed.declined);
    expect(screen.getByRole("note").textContent).toBe(copy.revokeFailed);
    expect(screen.getByRole("button", { name: copy.again })).toBeTruthy();
  });

  it("when this browser cannot reach the vendor, says what happened and offers no pointless retry", async () => {
    rig({ isReturn: () => true, outcomes: [{ kind: "failed", reason: "blocked", revokeFailed: false }] });
    expect((await screen.findByRole("alert")).textContent).toBe(copy.failed.blocked);
    expect(screen.queryByRole("button", { name: copy.again })).toBeNull();
  });

  it("says plainly when the sign-in page refused OM's request without asking the person", async () => {
    rig({ isReturn: () => true, outcomes: [{ kind: "failed", reason: "refused", revokeFailed: false }] });
    expect((await screen.findByRole("alert")).textContent).toBe(copy.failed.refused);
    expect(screen.getByRole("button", { name: copy.again })).toBeTruthy();
  });

  it("keeps what the sign-in page said under Details, folded away, so it can be copied into a bug report", async () => {
    rig({ isReturn: () => true, outcomes: [{ kind: "failed", reason: "refused", revokeFailed: false, detail: "invalid_scope: The requested scope is invalid" }] });
    expect((await screen.findByRole("alert")).textContent).toBe(copy.failed.refused);
    const text = screen.getByText("invalid_scope: The requested scope is invalid");
    const fold = text.closest("details");
    expect(fold?.open).toBe(false);
    expect(fold?.querySelector("summary")?.textContent).toBe(copy.details);
  });

  it("a failure with nothing from the sign-in page shows no Details", async () => {
    rig({ isReturn: () => true, outcomes: [{ kind: "failed", reason: "deploy", revokeFailed: false }] });
    await screen.findByRole("alert");
    expect(screen.queryByText(copy.details)).toBeNull();
  });

  it("after the page reloaded into a newer version for a sign-in already pressed, starts it again without a second press", async () => {
    const start = vi.fn(() => Promise.resolve(true));
    rig({ start, startPending: () => true });
    await waitFor(() => { expect(start).toHaveBeenCalledOnce(); });
    expect(screen.getByRole("status").textContent).toBe(copy.opening);
  });

  it("shows a just-made address that does not answer yet and checks it again without a new sign-in", async () => {
    const check = vi.fn(() => Promise.resolve({ kind: "connected", revokeFailed: false } as const));
    const { onConnected } = rig({ isReturn: () => true, check, outcomes: [{ kind: "not_answering", baseUrl: "https://om-relay.x.workers.dev", revokeFailed: false }] });
    expect(await screen.findByText(copy.address("https://om-relay.x.workers.dev"))).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: copy.checkAgain }));
    await waitFor(() => { expect(onConnected).toHaveBeenCalledOnce(); });
    expect(check).toHaveBeenCalledWith("https://om-relay.x.workers.dev", expect.any(Function));
  });

  it("waits for Continue when stored but the permission could not be handed back", async () => {
    const { onConnected } = rig({ isReturn: () => true, outcomes: [{ kind: "connected", revokeFailed: true }] });
    await userEvent.click(await screen.findByRole("button", { name: copy.continue }));
    expect(onConnected).toHaveBeenCalledOnce();
  });

  it("says when the account did not give help for calls, and speaks of it beforehand only when the sign-in asks for it (ADR-0381)", async () => {
    const { onConnected } = rig({ isReturn: () => true, outcomes: [{ kind: "connected", revokeFailed: false, callsOff: true }] });
    expect((await screen.findByRole("note")).textContent).toBe(copy.callsOff);
    expect(onConnected).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: copy.continue }));
    expect(onConnected).toHaveBeenCalledOnce();
    cleanup();
    rig();
    expect(screen.queryByText(copy.calls)).toBeNull();
    cleanup();
    rig({ asksForCalls: true });
    expect(screen.getByText(copy.calls)).toBeTruthy();
  });

  it("says You already use OM and signs in again with what the person picked (ADR-0376)", async () => {
    const press = async (name: string, confirm?: string): Promise<unknown> => {
      const choose = vi.fn();
      const start = vi.fn(() => Promise.resolve(true));
      rig({ isReturn: () => true, start, choose, outcomes: [{ kind: "existing", guest: false, revokeFailed: false }] });
      await screen.findByRole("heading", { name: copy.existing.heading });
      await userEvent.click(screen.getByRole("button", { name }));
      // Recovery and starting over say what is lost before anything happens (ADR-0377).
      if (confirm !== undefined) {
        expect(start).not.toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: confirm }));
      }
      expect(start).toHaveBeenCalledOnce();
      cleanup();
      return choose.mock.calls[0]?.[0];
    };
    expect(await press(copy.existing.add)).toBe("link");
    expect(await press(copy.existing.lost, copy.existing.confirm.recover.yes)).toBe("recover");
    expect(await press(copy.existing.startOver, copy.existing.confirm.start_over.yes)).toBe("start_over");
    expect(await press(copy.existing.separate)).toBe("separate");
  });

  it("shows each of several Beacons as a card that says what pressing it does, the last changed first", async () => {
    const { finish } = rig({ isReturn: () => true, outcomes: [{ kind: "choose_beacon", action: "start_over", accountId: "a1", scripts: ["om-relay", "om-relay-2"], changedAt: { "om-relay": 1, "om-relay-2": 2 } }] });
    const cards = await screen.findAllByRole("button", { name: /om-relay/ });
    expect(cards.map((c) => c.textContent)).toEqual([
      `${copy.existing.choose.changed(2)} om-relay-2 ${copy.existing.choose.pick.start_over}`,
      `${copy.existing.choose.changed(1)} om-relay ${copy.existing.choose.pick.start_over}`,
    ]);
    await userEvent.click(cards[0] as HTMLElement);
    expect(finish.mock.calls[1]?.slice(1)).toEqual(["a1", "om-relay-2"]);
    expect(screen.queryByText(copy.use("om-relay-2"))).toBeNull();
  });

  it("can be left without choosing a Beacon: the permission goes back and nothing changes", async () => {
    const decline = vi.fn(() => Promise.resolve<CloudflareSetupOutcome>({ kind: "failed", reason: "not_confirmed", revokeFailed: false }));
    const { finish } = rig({ isReturn: () => true, decline, outcomes: [{ kind: "choose_beacon", action: "recover", accountId: "a1", scripts: ["om-relay", "om-relay-2"] }] });
    await userEvent.click(await screen.findByRole("button", { name: copy.existing.choose.back }));
    expect(await screen.findByRole("button", { name: copy.start })).toBeTruthy();
    expect(decline).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it("names both Beacons and asks again when the sign-in is for another one", async () => {
    const other: CloudflareSetupOutcome = { kind: "confirm_other", action: "start_over", accountId: "b1", script: "om-relay", here: { account: "Work", script: "om-relay" }, before: { account: "Home", script: "om-relay" } };
    const decline = vi.fn(() => Promise.resolve<CloudflareSetupOutcome>({ kind: "failed", reason: "not_confirmed", revokeFailed: false }));
    const no = rig({ isReturn: () => true, decline, outcomes: [other] });
    expect(await screen.findByText(copy.existing.other.body({ account: "Work", script: "om-relay" }, { account: "Home", script: "om-relay" }))).toBeTruthy();
    expect(screen.getByText(copy.existing.confirm.start_over.body)).toBeTruthy(); // what is lost, again
    await userEvent.click(screen.getByRole("button", { name: copy.existing.other.no }));
    expect((await screen.findByRole("alert")).textContent).toBe(copy.failed.not_confirmed);
    expect(no.finish).toHaveBeenCalledOnce();
    cleanup();
    const yes = rig({ isReturn: () => true, decline, outcomes: [other] });
    await userEvent.click(await screen.findByRole("button", { name: copy.existing.act.start_over("om-relay") }));
    expect(yes.finish.mock.calls[1]?.slice(1)).toEqual(["b1", "om-relay", true]);
  });

  it("offers a guest only finishing its own, never adding or recovering", async () => {
    rig({ isReturn: () => true, outcomes: [{ kind: "existing", guest: true, revokeFailed: true }] });
    expect(await screen.findByText(copy.existing.guestBody)).toBeTruthy();
    expect(screen.getByRole("button", { name: copy.existing.guestFinish })).toBeTruthy();
    expect(screen.queryByRole("button", { name: copy.existing.guestUseExisting })).toBeNull(); // only where the host can do it
    expect(screen.queryByRole("button", { name: copy.existing.add })).toBeNull();
    expect(screen.queryByRole("button", { name: copy.existing.lost })).toBeNull();
    expect(screen.getByText(copy.revokeFailed)).toBeTruthy();
  });
});
