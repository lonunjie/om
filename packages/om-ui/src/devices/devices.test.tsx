// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asOperationId, asProfileId } from "@om/platform-api";
import type { CoreQuery, DevicesView, QueryResult } from "@om/platform-api";
import { createHarness, type SeedDevices } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testDevicesCopy, testJoinCopy } from "./__fixtures__/copy";
import { DeviceNotices, DevicesScreen, JoinWithLink, LinkReview, type SettingsServices } from "./index";

afterEach(cleanup);
const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const ME = asProfileId("me");
const NEW = asProfileId("new");
const TWO: SeedDevices = {
  devices: [
    { id: "d-this", label: "This laptop", role: "control", current: true },
    { id: "d-phone", label: "Phone", role: "control" },
    { id: "d-tablet", label: "Tablet", role: "messaging", lastSeen: "long_ago" },
  ],
};
const THREE: SeedDevices = { devices: [...(TWO.devices ?? []), { id: "d-desk", label: "Desktop", role: "control" }] };

function setup(account: SeedDevices = TWO, opIds: string[] = []) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", account });
  h.seedProfile({ profileId: NEW, label: "New" });
  let n = 0;
  const registry = createActionRegistry({ newOperationId: () => asOperationId(opIds[n++] ?? `op-${String(n)}`) });
  const services: SettingsServices = { client: h, registry, ctx: h.contextFor(ME) };
  return { h, services, registry };
}
const kinds = async (h: ReturnType<typeof setup>["h"], s: SettingsServices) => (await h.pendingOperations(s.ctx)).map((o) => o.intentKind);

function withDeviceView(services: SettingsServices, view: DevicesView): SettingsServices {
  const core = services.client;
  return {
    ...services,
    client: {
      ...core,
      query: <Q extends CoreQuery>(q: Q): Promise<QueryResult<Q>> => q.kind === "GetDevices"
        ? Promise.resolve(view as QueryResult<Q>)
        : core.query(q),
    },
  };
}

describe("Devices screen", () => {
  it("lists devices from Core; rows only open details (no action runs from a list row)", async () => {
    const { h, services } = setup();
    const { container } = render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    await screen.findByRole("heading", { name: "Other devices" });
    expect(await axeViolations(container)).toEqual([]);
    expect(screen.queryByRole("button", { name: /Suspend|Remove/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Tablet/ }));
    expect(await screen.findByRole("heading", { name: "Device: Tablet" })).toBe(document.activeElement);
    expect(screen.getByText("Long idle")).toBeTruthy();
    expect(await kinds(h, services)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("a device whose approval never reached it is shown as not set up, with removal as the way out", async () => {
    const { services } = setup({ devices: [...(TWO.devices ?? []), { id: "d-new", label: "New phone", role: "messaging", notice: "not_set_up" }] });
    const { container } = render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    const row = await screen.findByRole("button", { name: /New phone/ });
    expect(within(row).getByText(testDevicesCopy.notice.notSetUp)).toBeTruthy();
    await userEvent.click(row);
    expect(await screen.findByText(testDevicesCopy.notice.notSetUpDetail("New phone"))).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove permanently" })).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("with two controllers, suspending is not offered (Core: it would freeze); removal is distinct and stays pending until authorized", async () => {
    const { h, services } = setup(TWO, ["op-ic", "op-revoke"]);
    render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    await userEvent.click(await screen.findByRole("button", { name: /Phone/ }));
    expect(await screen.findByText("Suspending would freeze the account")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Suspend this device" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Remove permanently" }));
    const group = screen.getByRole("group", { name: "Remove Phone permanently?" });
    expect(within(group).getByText("Data already on it stays")).toBeTruthy();
    expect(await kinds(h, services)).toEqual([]); // opening the confirmation dispatched nothing
    await userEvent.click(within(group).getByRole("button", { name: "Yes, remove permanently" }));
    expect(await screen.findByText("Waiting for approval")).toBeTruthy();
    expect(await screen.findByText("Removal waiting for approval")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove permanently" })).toBeNull(); // no second operation while pending
    h.resolveAuthorization(asOperationId("op-revoke"), { kind: "Committed" });
    expect(await screen.findByText("Removed", { selector: "li" })).toBeTruthy();
  });

  it("suspend uses its own consequence wording and confirmation, and Core's quarantine state is shown", async () => {
    const { h, services } = setup(THREE);
    const { container } = render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    await userEvent.click(await screen.findByRole("button", { name: /Phone/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Suspend this device" }));
    const group = screen.getByRole("group", { name: "Suspend Phone?" });
    expect(within(group).getByText("Not removed")).toBeTruthy();
    expect(within(group).queryByText("Can never come back")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(group).getByRole("button", { name: "Yes, suspend" }));
    expect(await screen.findByText("Suspended", { selector: "p" })).toBeTruthy();
    expect(await kinds(h, services)).toEqual(["IssueConfirmation", "SuspendDevice"]);
    expect(screen.getByText("Suspended", { selector: "li" })).toBeTruthy();
  });

  it("offers a new safety code after Core pauses recovery updates", async () => {
    const { h, services } = setup();
    const paused = { ...(await h.query({ kind: "GetDevices", ctx: services.ctx })), recoveryKeyReplacementNeeded: true };
    const open = vi.fn();
    const { container } = render(<DevicesScreen services={withDeviceView(services, paused)} copy={testDevicesCopy}
      recoveryPaused={{ action: "Make a new safety code", pausedBody: "Updates are paused. Your current code still opens what was saved.", open }} />);
    const path = await screen.findByRole("button", { name: "Make a new safety code" });
    expect(screen.getByRole("status").textContent).toContain("Your current code still opens what was saved");
    await userEvent.click(path);
    expect(open).toHaveBeenCalledOnce();
    expect(await kinds(h, services)).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("explains the promotion before it opens an approval link for the selected device", async () => {
    const { h, services } = setup();
    const devices = await h.query({ kind: "GetDevices", ctx: services.ctx });
    const withPromotion = {
      ...devices,
      devices: devices.devices.map((d) => d.id === "d-tablet" ? { ...d, actions: ["promote"] as const } : d),
    };
    const { container } = render(<DevicesScreen services={withDeviceView(services, withPromotion)} copy={testDevicesCopy} />);
    await userEvent.click(await screen.findByRole("button", { name: /Tablet/ }));
    await userEvent.click(screen.getByRole("button", { name: testDevicesCopy.controller.promote }));
    expect(await screen.findByText(testDevicesCopy.controller.promotionBody)).toBeTruthy();
    expect(await kinds(h, services)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: testDevicesCopy.controller.promote }));
    expect(await kinds(h, services)).toEqual(["OfferControllerChange"]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("asks for a new safety code before it offers a second main device", async () => {
    const { h, services } = setup();
    const devices = await h.query({ kind: "GetDevices", ctx: services.ctx });
    const usedCode = {
      ...devices,
      newCodeBeforeMainDevice: true,
      devices: devices.devices.map((d) => d.id === "d-tablet" ? { ...d, actions: ["promote"] as const } : d),
    };
    const open = vi.fn();
    const { container } = render(<DevicesScreen services={withDeviceView(services, usedCode)} copy={testDevicesCopy}
      recoveryPaused={{ action: "Make a new safety code", pausedBody: "Updates are paused", open }} />);
    await userEvent.click(await screen.findByRole("button", { name: /Tablet/ }));
    await userEvent.click(screen.getByRole("button", { name: testDevicesCopy.controller.promote }));
    expect(await screen.findByText(testDevicesCopy.controller.newCodeFirst)).toBeTruthy();
    expect(screen.queryByRole("button", { name: testDevicesCopy.controller.promote })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Make a new safety code" }));
    expect(open).toHaveBeenCalledOnce();
    expect(await kinds(h, services)).toEqual([]);
  });

  it("Safety Freeze is shown on the reserved surface and no device change is offered", async () => {
    const { services } = setup({ ...THREE, controlState: "safety_freeze" });
    render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    const banner = (await screen.findByText("Safety Freeze is on")).closest(".om-security-notice");
    expect(banner?.getAttribute("data-reason-code")).toBe("safety_freeze");
    expect(within(banner as HTMLElement).queryByRole("button")).toBeNull(); // not dismissable
    await userEvent.click(screen.getByRole("button", { name: /Phone/ }));
    expect(await screen.findByText("Changes paused by Safety Freeze")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Suspend|Remove/ })).toBeNull();
  });
});

describe("device linking not ready in Core", () => {
  it("shows no link button, only a plain note, so nobody starts a flow that ends in 'unsupported'", async () => {
    const { services } = setup();
    render(<DevicesScreen services={services} copy={testDevicesCopy} linking="later" />);
    await screen.findByText("Linking is not available yet");
    expect(screen.queryByRole("button", { name: "Link a new device" })).toBeNull();
  });
});

/** Opens "Add a device" on the existing device and shows the link; returns the link text. */
async function showLink(): Promise<string> {
  await userEvent.click(await screen.findByRole("button", { name: "Add a device" }));
  await userEvent.click(screen.getByRole("button", { name: "Show link and QR code" }));
  const link = (await screen.findByText(/^om:link\//)).textContent;
  expect(link).toMatch(/^om:link\//);
  return link;
}

describe("adding a device from the existing device (D24: this device shows the link)", () => {
  it("shows a QR and a link that cannot be mistaken for an invite; the new device asking links nothing; approval is explicit and Core-confirmed", async () => {
    const { h, services } = setup(TWO, ["op-offer", "op-ic", "op-approve"]);
    const renderQr = vi.fn((payload: string) => <span data-testid="qr">{payload}</span>);
    const { container } = render(<DevicesScreen services={services} copy={testDevicesCopy} renderQr={renderQr} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add a device" }));
    expect(renderQr).not.toHaveBeenCalled(); // nothing is offered until asked
    expect(await kinds(h, services)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Show link and QR code" }));
    const frame = (await screen.findByTestId("qr")).closest("figure");
    expect(frame?.getAttribute("data-kind")).toBe("device-link"); // a distinct frame, not the invite's
    expect(within(frame as HTMLElement).getByText("Adds a device")).toBeTruthy();
    expect(screen.getByText("This is not an invitation")).toBeTruthy();
    expect(screen.getByText("Waiting for the new device")).toBeTruthy();
    const link = screen.getByTestId("qr").textContent;
    expect(link).toMatch(/^om:link\//);
    expect(await axeViolations(container)).toEqual([]);

    expect(h.simulateNewDeviceRequest(link, "Work laptop")).toBe(true);
    expect(await screen.findByRole("heading", { name: "Check the new device" })).toBeTruthy();
    expect(screen.getByText("Work laptop wants to join your account")).toBeTruthy();
    expect(screen.getByText("Only link a device you are holding")).toBeTruthy();
    expect(screen.getByText("All your other devices will be told")).toBeTruthy();
    const code = (await h.query({ kind: "GetLinkOffer", ctx: services.ctx, operationId: asOperationId("op-offer") }))?.verificationCode ?? "missing";
    expect(screen.getByText(code, { selector: "output" })).toBeTruthy();
    expect(await kinds(h, services)).toEqual(["OfferDeviceLink"]); // nothing approved automatically
    expect((await h.query({ kind: "GetDevices", ctx: services.ctx })).devices).toHaveLength(3);
    expect(await axeViolations(container)).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: "The codes match, link it" }));
    expect(await screen.findByText("Device added")).toBeTruthy();
    expect(await kinds(h, services)).toEqual(["OfferDeviceLink", "IssueConfirmation", "ApproveDeviceLink"]);
    expect((await h.query({ kind: "GetDevices", ctx: services.ctx })).devices).toHaveLength(4);
  });

  it("declining links nothing and offers a fresh start", async () => {
    const { h, services } = setup(TWO, ["op-offer", "op-reject"]);
    render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    const link = await showLink();
    h.simulateNewDeviceRequest(link, "Unknown");
    await userEvent.click(await screen.findByRole("button", { name: "Not mine, reject" }));
    expect((await screen.findAllByText("Declined")).length).toBeGreaterThan(0);
    expect((await h.query({ kind: "GetDevices", ctx: services.ctx })).devices).toHaveLength(3);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Show link and QR code" })).toBeTruthy();
  });

  it("Hardened approval renders PendingAuthorization, never success, until another device agrees", async () => {
    const { h, services } = setup({ ...TWO, linkNeedsAuthorization: true }, ["op-offer", "op-ic", "op-approve"]);
    render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    const link = await showLink();
    h.simulateNewDeviceRequest(link, "Laptop");
    await userEvent.click(await screen.findByRole("button", { name: "The codes match, link it" }));
    expect(await screen.findByText("Waiting for approval")).toBeTruthy();
    expect(screen.getByText("Waiting for your other devices")).toBeTruthy();
    expect(screen.queryByText("Device linked")).toBeNull();
    h.resolveAuthorization(asOperationId("op-approve"), { kind: "Committed" });
    expect(await screen.findByText("Device added")).toBeTruthy();
  });

  it("UI-12/13: a timed-out approval stays pending across restart and is never offered twice", async () => {
    const { h, services } = setup(TWO, ["op-offer", "op-ic", "op-approve"]);
    h.injectNetworkTimeoutAfterSend(asOperationId("op-approve"));
    render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    const link = await showLink();
    h.simulateNewDeviceRequest(link, "Laptop");
    await userEvent.click(await screen.findByRole("button", { name: "The codes match, link it" }));
    expect(await screen.findByText("Checking result")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull(); // a timeout is not a failure

    cleanup();
    h.simulateRestart();
    render(<DevicesScreen services={{ ...services, ctx: h.contextFor(ME) }} copy={testDevicesCopy} />);
    expect(await screen.findByText("Approving link: Checking result")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Laptop wants to link/ }));
    expect(await screen.findByRole("heading", { name: "Check the new device" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "The codes match, link it" })).toBeNull();
    h.resolveReconciliation(asOperationId("op-approve"), { kind: "Committed" });
    expect(await screen.findByText("Linked")).toBeTruthy();
    expect((await h.pendingOperations(services.ctx)).filter((o) => o.intentKind === "ApproveDeviceLink")).toHaveLength(1);
  });

  it("NeedsUserAction is shown as an action for the person, not as success", async () => {
    const { h, services } = setup(TWO, ["op-offer", "op-ic", "op-approve"]);
    h.injectUserActionRequired(asOperationId("op-approve"), "reauthenticate");
    render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    const link = await showLink();
    h.simulateNewDeviceRequest(link, "Laptop");
    await userEvent.click(await screen.findByRole("button", { name: "The codes match, link it" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Action: reauthenticate");
  });

  it("an approval refused because the account no longer fits one message says so, not that devices are still to be told", async () => {
    const { h, services } = setup(TWO, ["op-offer", "op-ic", "op-approve"]);
    const refusing: SettingsServices = {
      ...services,
      client: { ...h, dispatch: (intent) => (intent.kind === "ApproveDeviceLink" ? Promise.resolve({ operationId: intent.operationId, profileId: intent.ctx.profileId }) : h.dispatch(intent)), observe: (ctx, op, listener) => (op === asOperationId("op-approve") ? (listener({ kind: "Rejected", reason: "too_large" }), () => undefined) : h.observe(ctx, op, listener)) },
    };
    render(<DevicesScreen services={refusing} copy={testDevicesCopy} />);
    const link = await showLink();
    h.simulateNewDeviceRequest(link, "Laptop");
    await userEvent.click(await screen.findByRole("button", { name: "The codes match, link it" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", testDevicesCopy.notice.accountTooLarge);
  });

  it.each([
    ["an account recovered with the code alone says so", "unsupported", testDevicesCopy.notice.recoveredAlone],
    ["a history a new device cannot check is said without naming the code", "policy_denied", testDevicesCopy.notice.historyNotCheckable],
  ] as const)("%s instead of showing a link", async (_name, reason, text) => {
    const { h, services } = setup(TWO, ["op-offer"]);
    const refusing: SettingsServices = {
      ...services,
      client: { ...h, dispatch: (intent) => Promise.resolve({ operationId: intent.operationId, profileId: intent.ctx.profileId }), observe: (_ctx, _op, listener) => (listener({ kind: "Rejected", reason }), () => undefined) },
    };
    render(<DevicesScreen services={refusing} copy={testDevicesCopy} />);
    await userEvent.click(await screen.findByRole("button", { name: "Add a device" }));
    await userEvent.click(await screen.findByRole("button", { name: testDevicesCopy.link.show }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", text);
  });

  it("a device that cannot manage the account is not offered the flow", async () => {
    const { services } = setup({ devices: [{ id: "d-this", label: "Tablet", role: "messaging", current: true }, { id: "d-phone", label: "Phone", role: "control" }] });
    render(<DevicesScreen services={services} copy={testDevicesCopy} />);
    await screen.findByText("Add devices from a device that manages your account");
    expect(screen.queryByRole("button", { name: "Add a device" })).toBeNull();
  });
});

describe("joining from the new device (D24: this device types or scans the link)", () => {
  function joiner() {
    const { h, registry } = setup(TWO, ["op-ask"]);
    const fresh: SettingsServices = { client: h, registry, ctx: h.contextFor(NEW) };
    return { h, fresh };
  }

  it("a wrong link dispatches nothing; a good one shows the same code and waits; only the other device's approval moves it on", async () => {
    const { h, fresh } = joiner();
    const offer = h.simulateExistingDeviceOffer();
    const onLinked = vi.fn();
    const { container } = render(<JoinWithLink services={fresh} copy={testJoinCopy} onLinked={onLinked} onCancel={vi.fn()} />);
    const box = screen.getByRole("textbox", { name: "Link from your other device" });
    await userEvent.type(box, "om:invite/AAAAAAAAAAAAAAAAAAAAAA");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Not a device link");
    expect(await kinds(h, fresh)).toEqual([]);
    await userEvent.clear(box);
    await userEvent.type(box, offer.link);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText(offer.verificationCode, { selector: "output" })).toBeTruthy();
    expect(screen.getByText("Approve on your other device")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /approve|link it/i })).toBeNull(); // approval happens only on the existing device
    expect(onLinked).not.toHaveBeenCalled();
    expect(await kinds(h, fresh)).toEqual(["RequestDeviceLink"]);
    expect(await axeViolations(container)).toEqual([]);

    h.simulateExistingDeviceDecision(offer.link, "approve");
    expect(await screen.findByText("You are linked")).toBeTruthy();
    await waitFor(() => { expect(onLinked).toHaveBeenCalledTimes(1); });
  });

  it("a declined or expired request ends the attempt with a way to start again; the scan slot feeds the same step", async () => {
    const { h, fresh } = joiner();
    const offer = h.simulateExistingDeviceOffer();
    const onCancel = vi.fn();
    const scanQr = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce(null).mockResolvedValueOnce(offer.link);
    render(<JoinWithLink services={fresh} copy={testJoinCopy} scanQr={scanQr} onLinked={vi.fn()} onCancel={onCancel} />);
    await userEvent.click(screen.getByRole("button", { name: "Scan QR code" }));
    expect(await screen.findByText("No code found")).toBeTruthy();
    expect(await kinds(h, fresh)).toEqual([]); // a cancelled scan dispatches nothing
    await userEvent.click(screen.getByRole("button", { name: "Scan QR code" }));
    await screen.findByText("Approve on your other device");
    h.simulateExistingDeviceDecision(offer.link, "reject");
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Declined");
    await userEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Core refusing the link (already used) is shown and nothing waits", async () => {
    const { h, fresh } = joiner();
    const offer = h.simulateExistingDeviceOffer();
    const other = h.seedProfile({ profileId: asProfileId("other-new"), label: "Other" });
    await h.dispatch({ kind: "RequestDeviceLink", ctx: other, operationId: asOperationId("op-first"), link: offer.link });
    render(<JoinWithLink services={fresh} copy={testJoinCopy} onLinked={vi.fn()} onCancel={vi.fn()} />);
    await userEvent.type(screen.getByRole("textbox", { name: "Link from your other device" }), offer.link);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Rejected: conflict");
    expect(screen.queryByText("Approve on your other device")).toBeNull();
  });
});

describe("a device that uses this person's Beacon (ADR-0377)", () => {
  const fresh = () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: NEW, label: "New" });
    const services: SettingsServices = { client: h, registry: createActionRegistry(), ctx: h.contextFor(NEW) };
    return { h, services };
  };

  it("asks at once with the link taken before, hands over only the hash, and never shows the form", async () => {
    const { h, services } = fresh();
    const offer = h.simulateExistingDeviceOffer();
    const dispatch = vi.spyOn(h, "dispatch");
    const onLinked = vi.fn();
    const request = { link: offer.link, admissionHash: "ab".repeat(32) };
    const { container, rerender } = render(<JoinWithLink services={services} copy={testJoinCopy} request={request} onLinked={onLinked} onCancel={vi.fn()} />);
    expect(await screen.findByText(offer.verificationCode, { selector: "output" })).toBeTruthy();
    rerender(<JoinWithLink services={services} copy={testJoinCopy} request={{ ...request }} onLinked={onLinked} onCancel={vi.fn()} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(dispatch.mock.calls.map(([i]) => i)).toEqual([expect.objectContaining({ kind: "RequestDeviceLink", ...request })]);
    expect(await axeViolations(container)).toEqual([]);
    h.simulateExistingDeviceDecision(offer.link, "approve");
    await waitFor(() => { expect(onLinked).toHaveBeenCalledTimes(1); });
  });

  it("a link that no longer works leaves one way on: start again", async () => {
    const { h, services } = fresh();
    const onCancel = vi.fn();
    const { container } = render(<JoinWithLink services={services} copy={testJoinCopy} request={{ link: `om:link/${"A".repeat(22)}` }} onLinked={vi.fn()} onCancel={onCancel} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(h).toBeTruthy();
  });

  it("the approving device says that its Beacon will be used, and only then", async () => {
    for (const shares of [true, false]) {
      const { h, services } = setup(TWO, ["op-offer"]);
      const op = asOperationId("op-offer");
      await h.dispatch({ kind: "OfferDeviceLink", ctx: services.ctx, operationId: op });
      const offer = await h.query({ kind: "GetLinkOffer", ctx: services.ctx, operationId: op });
      h.simulateNewDeviceRequest(offer?.link ?? "", "Phone", shares);
      const { container } = render(<LinkReview services={services} copy={testDevicesCopy} operationId={op} ops={[]} onDone={vi.fn()} />);
      await screen.findByText("Only link a device you are holding");
      expect(screen.queryByText("It will use your Beacon") !== null).toBe(shares);
      expect(await axeViolations(container)).toEqual([]);
      cleanup();
    }
  });
});

describe("the new-device notice (R-166)", () => {
  it("shows on every other device, on the reserved surface, until the person says it was them", async () => {
    const { h, services } = setup(TWO, ["op-offer", "op-ic", "op-approve"]);
    // The account has more than one device when a third joins: the notice is what the others see.
    const { container } = render(<><DeviceNotices services={services} copy={testDevicesCopy} /><DevicesScreen services={services} copy={testDevicesCopy} showNotices={false} /></>);
    expect(container.querySelector(".om-security-notice")).toBeNull();
    const offerHandle = await h.dispatch({ kind: "OfferDeviceLink", ctx: services.ctx, operationId: asOperationId("op-offer") });
    const offer = await h.query({ kind: "GetLinkOffer", ctx: services.ctx, operationId: offerHandle.operationId });
    h.simulateNewDeviceRequest(offer?.link ?? "", "Work laptop");
    const request = await h.query({ kind: "GetLinkRequest", ctx: services.ctx, operationId: offerHandle.operationId });
    const issue = await h.dispatch({ kind: "IssueConfirmation", ctx: services.ctx, operationId: asOperationId("op-ic"), intentKind: "ApproveDeviceLink", target: request?.requestId ?? "" });
    const nonce = await h.query({ kind: "GetConfirmation", ctx: services.ctx, operationId: issue.operationId });
    await h.dispatch({ kind: "ApproveDeviceLink", ctx: services.ctx, operationId: asOperationId("op-approve"), requestId: request?.requestId ?? "", confirmation: Object.freeze({ nonce: nonce?.nonce ?? "" }) as never });
    const notice = (await screen.findByText("New device linked: Work laptop")).closest(".om-security-notice");
    expect(notice?.getAttribute("data-reason-code")).toBe("device_linked");
    expect(container.querySelectorAll(".om-security-notice")).toHaveLength(1); // not repeated by the Devices screen
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(notice as HTMLElement).getByRole("button", { name: testDevicesCopy.noticeSeen }));
    expect(container.querySelector(".om-security-notice")).toBeNull();
    // Answered stays answered on this device, also after a fresh start.
    cleanup();
    render(<DeviceNotices services={services} copy={testDevicesCopy} />);
    await act(() => Promise.resolve());
    expect(screen.queryByText("New device linked: Work laptop")).toBeNull();
    globalThis.localStorage.clear();
  });
});

describe("devices screen copy failures", () => {
  it("a Core query failure is shown, not hidden", async () => {
    const { h, services } = setup();
    const broken: SettingsServices = { ...services, client: { ...h, query: () => Promise.reject(new Error("down")) } };
    render(<DevicesScreen services={broken} copy={testDevicesCopy} />);
    await waitFor(() => { expect(screen.getByRole("alert").textContent).toBe("Could not load"); });
  });

  it("says plainly when the copy of older chats ran out of time with parts missing, and says nothing otherwise", async () => {
    const { h, services } = setup();
    const withHistory = (state: "in_progress" | "complete" | "degraded", role: "sender" | "receiver"): SettingsServices => ({
      ...services,
      client: new Proxy(h, { get: (t, k) => (k === "query" ? (q: { kind: string }) => (q.kind === "GetHistoryTransfer" ? Promise.resolve({ role, chunksTotal: 4, chunksDone: 3, chunksIgnored: 0, messagesAdded: 12, chunksMissing: 1, state }) : t.query(q as never)) : (t as unknown as Record<string | symbol, unknown>)[k]) }),
    });
    const quiet = render(<DevicesScreen services={withHistory("complete", "receiver")} copy={testDevicesCopy} />);
    await screen.findByRole("heading", { name: "Other devices" });
    expect(screen.queryByText(/older chats/)).toBeNull();
    quiet.unmount();
    const { container } = render(<DevicesScreen services={withHistory("degraded", "receiver")} copy={testDevicesCopy} />);
    expect(await screen.findByText("Some older chats could not be copied to this device")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });
});
