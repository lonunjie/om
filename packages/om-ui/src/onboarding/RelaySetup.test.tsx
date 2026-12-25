// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asProfileId, available, unavailable, FAMILY_NAMES } from "@om/platform-api";
import type { CapabilityEntry, CapabilityReport, FamilyName, PlatformAdapter } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { HomeProbeResult } from "../home/services";
import { testJoinCopy } from "../devices/__fixtures__/copy";
import { testCopy } from "./__fixtures__/copy";
import { isSetupPage, RelaySetup, withScheme, type ExistingBeaconOutcome, type RelaySetupServices } from "./RelaySetup";
import type { OnboardingPlatform } from "./platform";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const copy = testCopy.relay;
const HEX = "ab".repeat(32);
const DEPLOY = "https://deploy.example/start";

function platformWith(written: string[], clipboard: boolean): OnboardingPlatform {
  const entry = (state: CapabilityEntry["state"]): CapabilityEntry => ({ state });
  const families = Object.fromEntries(FAMILY_NAMES.map((f) => [f, entry("unavailable")])) as Record<FamilyName, CapabilityEntry>;
  const report: CapabilityReport = { families: { ...families, clipboard: entry(clipboard ? "available" : "unavailable") }, backgroundPush: "none", localDiscovery: "manual_known_endpoint", localContacts: "unavailable", callSystemIntegration: false };
  return {
    capabilities: () => report,
    clipboard: () => (clipboard ? available({ write: (t: string) => { written.push(t); return Promise.resolve("written" as const); } }) : unavailable<never>()),
  } as unknown as OnboardingPlatform & PlatformAdapter;
}

interface Rig { readonly services: RelaySetupServices; readonly written: string[]; readonly done: ReturnType<typeof vi.fn>; readonly connect: ReturnType<typeof vi.fn>; readonly probe: ReturnType<typeof vi.fn> }
function mount(over: { existing?: RelaySetupServices["existing"]; waitingLines?: readonly string[]; cloudflare?: RelaySetupServices["cloudflare"]; probe?: HomeProbeResult; deployUrl?: string | undefined; connect?: boolean; clipboard?: boolean; prepare?: () => Promise<string>; resume?: () => Promise<boolean> } = {}): Rig {
  const h = createHarness({ env: {}, clock: () => 1000 });
  const ctx = h.seedProfile({ profileId: asProfileId("me"), label: "pending" });
  const done = vi.fn();
  const connect = vi.fn(() => Promise.resolve(over.connect ?? true));
  const healthy: HomeProbeResult = { kind: "ok", baseUrl: "https://mine.example", providerId: "mine", health: "healthy", admission: true };
  const probe = vi.fn((): Promise<HomeProbeResult> => Promise.resolve(over.probe ?? healthy));
  const services: RelaySetupServices = { ...(over.waitingLines === undefined ? {} : { waitingLines: over.waitingLines }), deployUrl: "deployUrl" in over ? over.deployUrl : DEPLOY, prepare: over.prepare ?? (() => Promise.resolve(HEX)), probe, connect, done, ...(over.resume === undefined ? {} : { resume: over.resume }), ...(over.cloudflare === undefined ? {} : { cloudflare: over.cloudflare }), ...(over.existing === undefined ? {} : { existing: over.existing }) };
  const written: string[] = [];
  render(<RelaySetup services={services} copy={copy} frame={testCopy.frame} platform={platformWith(written, over.clipboard ?? true)} registry={createActionRegistry()} ctx={ctx} {...(over.existing === undefined ? {} : { linkPage: { copy: testJoinCopy } })} />);
  return { services, written, done, connect, probe };
}

const a = copy.cloudflare.accounts;
const choose = async (): Promise<void> => { await userEvent.click(screen.getByRole("button", { name: copy.cloudflare.otherWay })); };
/** Page one, then the accounts page with both confirmations, then the setup page. */
const pickOwn = async (): Promise<void> => {
  await choose();
  for (const b of screen.getAllByRole("button", { name: a.confirm })) await userEvent.click(b);
  await userEvent.click(screen.getByRole("button", { name: a.next }));
};

describe("RelaySetup (first run, ADR-0186)", () => {
  it("without the sign-in, page one is a title and one big card (the deploy-button way); the own-server way is listed, not pressable, under Other ways; no explanations on the screen", async () => {
    mount();
    expect(screen.getByRole("heading", { name: copy.heading })).toBeTruthy();
    const git = screen.getByRole("button", { name: copy.cloudflare.otherWay });
    expect(git.getAttribute("aria-describedby")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: copy.otherWays });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    for (const item of copy.later.items) expect(screen.getByRole<HTMLButtonElement>("button", { name: item, hidden: true }).disabled).toBe(true);
    await userEvent.click(toggle);
    for (const item of copy.later.items) expect(screen.getByRole<HTMLButtonElement>("button", { name: item }).disabled).toBe(true);
    expect(screen.queryByRole("link")).toBeNull();
    // Details only behind the info button.
    const info = screen.getByRole("button", { name: copy.cloudflare.otherWayMore });
    const detail = screen.getByText(copy.cloudflare.otherWayInfo[0] ?? "");
    expect(detail.closest("[hidden]")).not.toBeNull();
    await userEvent.click(info);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    expect(detail.closest("[hidden]")).toBeNull();
  });

  it("with the Cloudflare sign-in offered (ADR-0349), it is the one big card; the GitHub way is under Other ways; the account-wide permission is behind its info button", async () => {
    const start = vi.fn(() => Promise.resolve(true));
    mount({ cloudflare: { start, isReturn: () => false, finish: vi.fn(), check: vi.fn() } });
    expect(screen.getByRole("button", { name: copy.cloudflare.signIn.start })).toBeTruthy();
    const git = screen.getByRole("button", { name: copy.cloudflare.otherWay, hidden: true });
    expect(git.closest("[hidden]")).not.toBeNull(); // folded away until "Other ways" is pressed
    expect(screen.getByText(copy.cloudflare.signIn.line).closest("[hidden]")).toBeNull();
    // Operator, 2026-12-20: clean cards; ADR-0130 rule 2's account-wide line is behind the info button, before any sign-in.
    for (const line of [copy.cloudflare.signIn.intro, copy.cloudflare.signIn.permission, copy.cloudflare.signIn.account]) expect(screen.getByText(line).closest("[hidden]")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: copy.otherWays }));
    await userEvent.click(screen.getByRole("button", { name: copy.cloudflare.otherWay }));
    expect(screen.getByRole("heading", { name: a.heading })).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });

  it("tapping the Cloudflare sign-in leaves only the loading screen (no other card stays behind); a failure brings the page back", async () => {
    let fail: (ok: boolean) => void = () => undefined;
    const start = vi.fn(() => new Promise<boolean>((r) => { fail = r; }));
    mount({ cloudflare: { start, isReturn: () => false, finish: vi.fn(), check: vi.fn() }, waitingLines: ["a playful line"] });
    await userEvent.click(screen.getByRole("button", { name: copy.cloudflare.signIn.start }));
    expect(screen.getByRole("status").textContent).toContain(copy.cloudflare.signIn.opening);
    expect(screen.getByText("a playful line")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: copy.heading })).toBeNull();
    expect(screen.queryByRole("button", { name: copy.cloudflare.otherWay, hidden: true })).toBeNull();
    expect(screen.queryByRole("button", { name: copy.otherWays })).toBeNull();
    fail(false);
    expect(await screen.findByRole("alert")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: copy.cloudflare.signIn.back }));
    expect(screen.getByRole("button", { name: copy.cloudflare.signIn.start })).toBeTruthy();
    expect(screen.getByRole("button", { name: copy.otherWays })).toBeTruthy();
  });

  it("choosing it first asks for the two accounts, each its own step with its own confirmation, and says what is unverified", async () => {
    mount();
    await choose();
    expect(screen.getByRole("heading", { name: a.heading })).toBeTruthy();
    expect(screen.getByRole("heading", { name: a.cloudflare.heading })).toBeTruthy();
    expect(screen.getByRole("heading", { name: a.git.heading })).toBeTruthy();
    for (const line of [a.intro, a.cloudflare.body, a.git.body]) expect(screen.getByText(line).closest("details")).toBeNull();
    for (const line of [a.git.shareAdvice, a.unverified]) expect(screen.getByText(line).closest("details")).not.toBeNull();
    expect(screen.queryByRole("link")).toBeNull(); // nothing leaves the app before both are confirmed
    expect(screen.queryByText(HEX)).toBeNull();
    const confirms = screen.getAllByRole<HTMLButtonElement>("button", { name: a.confirm });
    expect(confirms).toHaveLength(2);
    const [first, second] = confirms as [HTMLButtonElement, HTMLButtonElement];
    const next = screen.getByRole<HTMLButtonElement>("button", { name: a.next });
    expect(next.disabled).toBe(true);
    expect(next.getAttribute("aria-describedby")).toBeTruthy();
    await userEvent.click(first);
    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByText(a.confirmed)).toHaveLength(1); // state is words, not colour
    expect(next.disabled).toBe(true);
    await userEvent.click(second);
    expect(next.disabled).toBe(false);
    await userEvent.click(first); // taking it back blocks Continue again
    expect(next.disabled).toBe(true);
    await userEvent.click(first);
    await userEvent.click(next);
    expect(await screen.findByText(HEX)).toBeTruthy();
  });

  it("Back from the accounts page returns to page one, and Back from the setup page returns to the accounts, confirmations kept", async () => {
    mount();
    await choose();
    await userEvent.click(screen.getByRole("button", { name: a.back }));
    expect(screen.getByRole("heading", { name: copy.heading })).toBeTruthy();
    await pickOwn();
    await userEvent.click(await screen.findByRole("button", { name: copy.setup.back }));
    expect(screen.getByRole("heading", { name: a.heading })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: a.next }).disabled).toBe(false);
  });

  it("choosing it shows the setup value, copies it, and links to the setup in a new tab that cannot reach back", async () => {
    const r = mount();
    await pickOwn();
    expect(await screen.findByText(HEX)).toBeTruthy();
    expect(screen.getByText(copy.cloudflare.protect)).toBeTruthy(); // R-164: steer to a phishing-resistant sign-in on the hosting account
    const link = screen.getByRole("link", { name: new RegExp(copy.cloudflare.open) });
    expect(link.getAttribute("href")).toBe(DEPLOY);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.getAttribute("rel")).toContain("noreferrer");
    await userEvent.click(screen.getByRole("button", { name: copy.setup.copy }));
    expect(r.written).toEqual([HEX]);
    expect(await screen.findByText(copy.setup.copied)).toBeTruthy();
  });

  it("says so when the value cannot be copied, and when it cannot be made", async () => {
    mount({ clipboard: false });
    await pickOwn();
    await userEvent.click(await screen.findByRole("button", { name: copy.setup.copy }));
    expect((await screen.findByRole("alert")).textContent).toBe(copy.setup.copyFailed);
    cleanup();
    mount({ prepare: () => Promise.reject(new Error("no storage")) });
    await pickOwn();
    expect((await screen.findByRole("alert")).textContent).toBe(copy.setup.prepareFailed);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("without a setup link the choice says it is not ready, and the address can still be typed", async () => {
    mount({ deployUrl: undefined });
    await pickOwn();
    expect(await screen.findByText(copy.cloudflare.notReady)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByLabelText(copy.setup.addressLabel)).toBeTruthy();
  });

  it("a healthy address is stored and first run continues; nothing is stored before it answers", async () => {
    const r = mount();
    await pickOwn();
    await userEvent.type(await screen.findByLabelText(copy.setup.addressLabel), " https://mine.example ");
    expect(r.connect).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: copy.setup.check }));
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
    expect(r.probe).toHaveBeenCalledWith("https://mine.example");
    expect(r.connect).toHaveBeenCalledWith("https://mine.example");
  });

  it("recognizes a setup value in the address field before probing and preserves the input", async () => {
    const r = mount();
    await pickOwn();
    const field = screen.getByLabelText<HTMLInputElement>(copy.setup.addressLabel);
    const pasted = ` ${HEX.toUpperCase()} `;
    await userEvent.type(field, pasted);
    await userEvent.click(screen.getByRole("button", { name: copy.setup.check }));
    expect((await screen.findByRole("alert")).textContent).toBe(copy.setup.setupValueInAddress);
    expect(field.value).toBe(pasted);
    expect(r.probe).not.toHaveBeenCalled();
    expect(r.connect).not.toHaveBeenCalled();
    expect(r.done).not.toHaveBeenCalled();
    await userEvent.clear(field);
    await userEvent.type(field, "https://mine.example");
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: copy.setup.check }));
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
  });

  it.each<[string, HomeProbeResult, string]>([
    // Right after a deployment the new address may not answer yet: these three add the wait-and-retry line.
    ["unreachable", { kind: "unreachable" }, `${copy.result.unreachable} ${copy.setup.justDeployed}`],
    ["not a delivery service", { kind: "not_a_home" }, `${copy.result.notAHome} ${copy.setup.justDeployed}`],
    ["server error", { kind: "failing", status: 503 }, `${copy.result.failing(503)} ${copy.setup.justDeployed}`],
    ["wrong version", { kind: "wrong_version", offered: ["2"] }, copy.result.wrongVersion("2")],
    ["no mailbox", { kind: "no_mailbox" }, copy.result.noMailbox],
    ["bad address", { kind: "invalid_url", reason: "not_https" }, copy.invalid.not_https],
    ["not working", { kind: "ok", baseUrl: "https://mine.example", providerId: "mine", health: "unhealthy", admission: true }, copy.result.health.unhealthy],
    ["open to anyone (no admission)", { kind: "ok", baseUrl: "https://mine.example", providerId: "mine", health: "healthy", admission: false }, `${copy.setup.notLocked} ${copy.cloudflare.fixValue}`],
    ["not saying whether it asks for admission", { kind: "ok", baseUrl: "https://mine.example", providerId: "mine", health: "healthy" }, `${copy.setup.notLocked} ${copy.cloudflare.fixValue}`],
  ])("an address that is %s is explained and nothing is stored", async (_n, probe, said) => {
    const r = mount({ probe });
    await pickOwn();
    await userEvent.type(await screen.findByLabelText(copy.setup.addressLabel), "https://mine.example");
    await userEvent.click(screen.getByRole("button", { name: copy.setup.check }));
    expect((await screen.findByRole("alert")).textContent).toBe(said);
    expect(r.connect).not.toHaveBeenCalled();
    expect(r.done).not.toHaveBeenCalled();
  });

  it("an address pasted without https:// is checked with it, and http:// is still left as typed", async () => {
    const r = mount();
    await pickOwn();
    await userEvent.type(await screen.findByLabelText(copy.setup.addressLabel), "om-relay.you.workers.dev");
    await userEvent.click(screen.getByRole("button", { name: copy.setup.check }));
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
    expect(r.probe).toHaveBeenCalledWith("https://om-relay.you.workers.dev");
    expect(withScheme(" om-relay.you.workers.dev/ ")).toBe("https://om-relay.you.workers.dev/");
    expect(withScheme("http://om-relay.you.workers.dev")).toBe("http://om-relay.you.workers.dev");
    expect(withScheme("not an address")).toBe("not an address");
    expect(withScheme("localhost")).toBe("localhost");
    expect(withScheme(HEX)).toBe(HEX);
  });

  it("the address of a sign-in or setup page is caught before anything is asked, with a way forward", async () => {
    const r = mount();
    await pickOwn();
    const field = await screen.findByLabelText<HTMLInputElement>(copy.setup.addressLabel);
    await userEvent.type(field, "https://dash.cloudflare.com/abc/workers/services/view/om-relay");
    await userEvent.click(screen.getByRole("button", { name: copy.setup.check }));
    expect((await screen.findByRole("alert")).textContent).toBe(copy.setup.wrongPageInAddress);
    expect(r.probe).not.toHaveBeenCalled();
    expect(field.value).toBe("https://dash.cloudflare.com/abc/workers/services/view/om-relay");
    for (const page of ["github.com/you/om-relay", "https://gitlab.com/you/om-relay", "https://deploy.workers.cloudflare.com/?url=x"]) expect(isSetupPage(withScheme(page))).toBe(true);
    expect(isSetupPage("https://om-relay.you.workers.dev")).toBe(false);
  });

  it("coming back to a setup this device started opens on the setup step with the same value", async () => {
    mount({ resume: () => Promise.resolve(true) });
    expect(await screen.findByText(copy.setup.welcomeBack)).toBeTruthy();
    expect(await screen.findByText(HEX)).toBeTruthy();
    expect(screen.getByLabelText(copy.setup.addressLabel)).toBeTruthy();
    cleanup();
    mount({ resume: () => Promise.resolve(false) });
    await Promise.resolve();
    expect(screen.getByRole("heading", { name: copy.heading })).toBeTruthy();
    expect(screen.queryByText(copy.setup.welcomeBack)).toBeNull();
  });

  it("keeps the typed address when saving fails, and does not continue", async () => {
    const r = mount({ connect: false });
    await pickOwn();
    const field = await screen.findByLabelText(copy.setup.addressLabel);
    await userEvent.type(field, "https://mine.example");
    await userEvent.click(screen.getByRole("button", { name: copy.setup.check }));
    expect((await screen.findByRole("alert")).textContent).toBe(copy.setup.saveFailed);
    expect((field as HTMLInputElement).value).toBe("https://mine.example");
    expect(r.done).not.toHaveBeenCalled();
  });

  it("the check button waits for an address", async () => {
    mount();
    await pickOwn();
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: copy.setup.check })).disabled).toBe(true);
  });

  it("all three pages are free of axe violations", async () => {
    mount();
    const bad = async (): Promise<string[]> => (await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => `${v.id}: ${v.help}`);
    expect(await bad()).toEqual([]);
    await choose();
    expect(await bad()).toEqual([]);
    for (const b of screen.getAllByRole("button", { name: a.confirm })) await userEvent.click(b);
    await userEvent.click(screen.getByRole("button", { name: a.next }));
    await screen.findByText(HEX);
    expect(await bad()).toEqual([]);
  });
});

describe("\"I already use OM\" on the first page (ADR-0377)", () => {
  const LINK = `om:link/${"A".repeat(22)}`;
  const existing = (open: (link: string) => Promise<ExistingBeaconOutcome>) => ({ open: vi.fn(open), request: () => undefined, finish: vi.fn(), leave: vi.fn(() => Promise.resolve()) });
  const give = async (link = LINK): Promise<void> => {
    await userEvent.type(screen.getByRole("textbox", { name: testJoinCopy.pasteLabel }), link);
    await userEvent.click(screen.getByRole("button", { name: testJoinCopy.open }));
  };

  it("takes the other device's link with no sign-in, then lets the host carry on", async () => {
    const start = vi.fn(() => Promise.resolve(true));
    const e = existing(() => Promise.resolve("ready"));
    const { done } = mount({ existing: e, cloudflare: { start, isReturn: () => false, finish: vi.fn(), check: vi.fn() } });
    await userEvent.click(screen.getByRole("button", { name: copy.useExisting.choice }));
    expect((await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    await give("https://example.org/not-a-link");
    expect(e.open).not.toHaveBeenCalled();
    await userEvent.clear(screen.getByRole("textbox"));
    await give();
    expect(e.open).toHaveBeenCalledExactlyOnceWith(LINK);
    await waitFor(() => { expect(done).toHaveBeenCalledTimes(1); });
    expect(start).not.toHaveBeenCalled();
  });

  it("says what is wrong, an older Beacon included, and stays on the page", async () => {
    const answers: ExistingBeaconOutcome[] = ["too_old", "unreachable", "not_a_link", "failed"];
    let n = 0;
    const { done } = mount({ existing: existing(() => Promise.resolve(answers[n++] ?? "failed")) });
    await userEvent.click(screen.getByRole("button", { name: copy.useExisting.choice }));
    await userEvent.type(screen.getByRole("textbox"), LINK);
    for (const why of ["too_old", "unreachable", "not_a_link", "failed"] as const) {
      await userEvent.click(screen.getByRole("button", { name: testJoinCopy.open }));
      expect(await screen.findByText(copy.useExisting.failed[why])).toBeTruthy();
    }
    expect(done).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: testJoinCopy.cancel }));
    expect(screen.getByRole("heading", { name: copy.heading })).toBeTruthy();
  });

  it("turning back while the Beacon is being asked leaves nothing behind", async () => {
    let answer: (r: ExistingBeaconOutcome) => void = () => undefined;
    const e = existing(() => new Promise((r) => { answer = r; }));
    const { done } = mount({ existing: e });
    await userEvent.click(screen.getByRole("button", { name: copy.useExisting.choice }));
    await give();
    expect(screen.getByText(copy.useExisting.checking)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: testJoinCopy.cancel }));
    answer("ready");
    await waitFor(() => { expect(e.leave).toHaveBeenCalledTimes(1); });
    expect(done).not.toHaveBeenCalled();
  });

  it("\"Add this device\" after a sign-in that found a Beacon opens the same page, without another sign-in", async () => {
    const start = vi.fn(() => Promise.resolve(true));
    const choice = vi.fn();
    mount({ existing: existing(() => Promise.resolve("ready")), cloudflare: { start, isReturn: () => true, finish: () => Promise.resolve({ kind: "existing", guest: false, revokeFailed: false }), check: vi.fn(), choose: choice } });
    await userEvent.click(await screen.findByRole("button", { name: copy.cloudflare.signIn.existing.add }));
    expect(screen.getByRole("textbox", { name: testJoinCopy.pasteLabel })).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    expect(choice).not.toHaveBeenCalled();
  });
});

describe("set up in the browser first (ADR-0389)", () => {
  const fromBrowser = { choice: "Already set up in Safari?", line: "Link this app to it", whyLabel: "How to link it", steps: ["Open OM in Safari"], linkBody: "Paste the link Safari shows." };
  const existing = { open: vi.fn(() => Promise.resolve("ready" as const)), request: () => undefined, finish: vi.fn(), leave: vi.fn(() => Promise.resolve()) };

  it("asks on page one, keeps the steps behind the info button, and opens the link page with them", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    const ctx = h.seedProfile({ profileId: asProfileId("me"), label: "pending" });
    const services: RelaySetupServices = { deployUrl: DEPLOY, prepare: () => Promise.resolve(HEX), probe: vi.fn(), connect: vi.fn(), done: vi.fn(), existing };
    const { container } = render(<RelaySetup services={services} copy={copy} frame={testCopy.frame} platform={platformWith([], true)} registry={createActionRegistry()} ctx={ctx} linkPage={{ copy: testJoinCopy }} fromBrowser={fromBrowser} />);
    expect(screen.getByText("Open OM in Safari").closest("[hidden]")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: fromBrowser.whyLabel }));
    expect(screen.getByText("Open OM in Safari").closest("[hidden]")).toBeNull();
    expect((await axe.run(container)).violations).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: fromBrowser.choice }));
    expect(screen.getByText(fromBrowser.linkBody)).toBeTruthy();
    expect(screen.queryByText(testJoinCopy.body)).toBeNull();
  });

  it("is not asked without a way to link", () => {
    mount();
    expect(screen.queryByRole("button", { name: fromBrowser.choice })).toBeNull();
  });
});
