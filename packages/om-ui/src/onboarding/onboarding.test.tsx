// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asProfileId, available, partial, unavailable, FAMILY_NAMES } from "@om/platform-api";
import type { CapabilityEntry, CapabilityReport, CoreClient, CoreIntent, CreateVaultOptions, DeviceVault, FamilyName, OperationId, OutcomeClass, PlatformAdapter, ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import type { Harness } from "@om/core-harness";
import { createWebDeviceVault } from "@om/web-platform";
import { FakeAuthenticator, fakeEnv } from "../../../om-web-platform/src/vault/__fixtures__/fake-env";
import type { FakeEnv } from "../../../om-web-platform/src/vault/__fixtures__/fake-env";
import { createActionRegistry } from "../actions/registry";
import { ConversationList } from "../conversations/ConversationList";
import { firstOutcome, resolveIntent } from "../conversations/services";
import { useConversationList } from "../conversations/hooks";
import { testCopy as conversationCopy } from "../conversations/__fixtures__/copy";
import { testCopy } from "./__fixtures__/copy";
import { OnboardingFlow } from "./OnboardingFlow";
import { RecoveryKeyStep } from "./RecoveryKeyStep";
import { AcceptInvite } from "./AcceptInvite";
import { InviteFirst } from "./InviteFirst";
import { QrScreen } from "./QrScreen";
import { HomeFacts } from "./HomeFacts";
import { ProtectionSummary } from "./ProtectionSummary";
import type { OnboardingPlatform } from "./platform";

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.localStorage.clear(); window.sessionStorage.clear(); });

const PID = asProfileId("me");
const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

interface PlatformOpts {
  readonly clipboard?: "sensitive" | "unsupported" | "unavailable";
  readonly share?: "shared" | "cancelled" | "failed" | "unavailable";
  readonly camera?: "granted" | "denied" | "unavailable";
}
interface TestPlatform { readonly platform: OnboardingPlatform; readonly written: string[]; readonly shared: unknown[]; readonly cameraCalls: { n: number }; readonly contactsTouched: { n: number } }

function makePlatform(o: PlatformOpts = {}): TestPlatform {
  const written: string[] = []; const shared: unknown[] = []; const cameraCalls = { n: 0 }; const contactsTouched = { n: 0 };
  const clip = o.clipboard ?? "unavailable";
  const entry = (state: CapabilityEntry["state"], detail?: string): CapabilityEntry => (detail === undefined ? { state } : { state, detail });
  const families = Object.fromEntries(FAMILY_NAMES.map((f) => [f, entry("unavailable")])) as Record<FamilyName, CapabilityEntry>;
  const report: CapabilityReport = {
    families: { ...families, clipboard: clip === "sensitive" ? entry("available") : clip === "unsupported" ? entry("partial", "sensitive_unsupported") : entry("unavailable") },
    backgroundPush: "none", localDiscovery: "manual_known_endpoint", localContacts: "unavailable", callSystemIntegration: false,
  };
  const full = {
    capabilities: () => report,
    share: () => (o.share === undefined || o.share === "unavailable" ? unavailable<never>() : available({ share: (c: unknown) => { shared.push(c); return Promise.resolve(o.share as "shared" | "cancelled" | "failed"); } })),
    camera: () => (o.camera === undefined || o.camera === "unavailable" ? unavailable<never>() : available({ requestAccess: () => { cameraCalls.n++; return Promise.resolve(o.camera as "granted" | "denied"); } })),
    // "unsupported" is the web: the handle is partial (a clipboard that cannot mark an item sensitive), as om-web-platform gives it.
    clipboard: () => (clip === "unavailable" ? unavailable<never>() : (clip === "unsupported" ? partial : available)({ write: (t: string, opts?: { sensitive?: boolean }) => { if (opts?.sensitive === true && clip !== "sensitive") return Promise.resolve("sensitive_unsupported" as const); written.push(t); return Promise.resolve("written" as const); } })),
    get contactsLocal(): never { contactsTouched.n++; throw new Error("contactsLocal must not be used"); },
  } as unknown as PlatformAdapter;
  return { platform: full, written, shared, cameraCalls, contactsTouched };
}

// jsdom quirk: WebCrypto ArrayBuffers are not `instanceof` the jsdom-global ArrayBuffer, which the vault's byte
// coercion checks. Re-wrap them (tests only; a real browser has one realm).
const isForeignBuffer = (v: unknown): v is ArrayBuffer => Object.prototype.toString.call(v) === "[object ArrayBuffer]" && !(v instanceof ArrayBuffer);
function sameRealm(v: unknown): unknown {
  if (isForeignBuffer(v)) return new Uint8Array(v).slice().buffer;
  if (typeof v === "function") return (...a: unknown[]): unknown => sameRealm((v as (...x: unknown[]) => unknown)(...a));
  if (v instanceof Promise) return v.then(sameRealm);
  if (typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sameRealm(x)]));
  }
  return v;
}
const realmSafe = (env: FakeEnv): FakeEnv => (env.credentials === undefined ? env : { ...env, credentials: sameRealm(env.credentials) as NonNullable<FakeEnv["credentials"]> });

interface Rig { readonly h: Harness; readonly ctx: ProfileExecutionContext; readonly env: FakeEnv; readonly auth: FakeAuthenticator; readonly vault: DeviceVault; readonly done: ReturnType<typeof vi.fn> }
function rig(auth = new FakeAuthenticator({ prf: "ok", backupEligible: false })): Rig {
  const h = createHarness({ env: {}, clock: () => 1000 });
  const ctx = h.seedProfile({ profileId: PID, label: "pending" });
  const env = fakeEnv({ auth });
  return { h, ctx, env, auth, vault: createWebDeviceVault(realmSafe(env)), done: vi.fn() };
}

function ui(r: Rig, tp: TestPlatform, extra: Partial<Parameters<typeof OnboardingFlow>[0]> = {}) {
  return <OnboardingFlow client={r.h} registry={createActionRegistry()} ctx={r.ctx} vault={r.vault} platform={tp.platform} copy={testCopy} onDone={r.done as () => void} {...extra} />;
}

const click = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
/** Protecting the device ends the flow (no second page): the host is told, with how the device is protected. */
async function toProtected(r: Rig, tp: TestPlatform, extra = {}) {
  const view = render(ui(r, tp, extra));
  await click("Get started");
  await click("Protect this device");
  await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
  return view;
}
/** What the person was told about their protection, rendered from the flow's result. */
function protectionOf(r: Rig, tp: TestPlatform) {
  const result = r.done.mock.calls[0]?.[0] as { wrapping: Parameters<typeof ProtectionSummary>[0]["wrapping"] };
  cleanup();
  return render(<ProtectionSummary wrapping={result.wrapping} platform={tp.platform} copy={testCopy.protect} />);
}
const keyGroups = (): string[] => within(screen.getByRole("list", { name: "Recovery key" })).getAllByRole("listitem").map((li) => li.textContent.replace(/^Group \d+ of \d+:\s*/, ""));
/** The safety code is offered after setup on its own (opt-in); this renders that step against a freshly created profile. */
async function toRecovery(r: Rig, tp: TestPlatform) {
  const services = { client: r.h, registry: createActionRegistry(), ctx: r.ctx };
  const res = resolveIntent(services, "create-profile", { label: "Me" });
  if (res.status !== "intent") throw new Error("create-profile blocked");
  const handle = await r.h.dispatch(res.intent);
  await firstOutcome(services, handle.operationId);
  const confirmed = vi.fn();
  const view = render(<RecoveryKeyStep services={services} platform={tp.platform} keyOperationId={handle.operationId} copy={testCopy.recovery} onConfirmed={confirmed} />);
  await screen.findByRole("list", { name: "Recovery key" });
  return { view, container: view.container, confirmed, keyOperationId: handle.operationId };
}
/** Retypes whichever groups the form asks for (from the visible key, as a user who wrote it down would). */
async function verifyWith(groups: readonly string[], wrong = false) {
  await click("Check my copy");
  for (const input of screen.getAllByRole("textbox")) {
    const n = Number(/Group (\d+)/.exec(input.closest("label")?.textContent ?? "")?.[1]);
    await userEvent.type(input, wrong ? "ZZZZ" : (groups[n - 1] ?? ""));
  }
}
/** The invite screen the empty Chats list shows (it is no longer a step of setup): rendered alone, as the shell does, plus a skip so its own handlers stay testable. */
async function toInviteFirst(r: Rig, tp: TestPlatform, extra: Partial<Parameters<typeof InviteFirst>[0]> & { client?: CoreClient } = {}) {
  const { client, ...rest } = extra;
  const view = render(<InviteFirst services={{ client: client ?? r.h, registry: createActionRegistry(), ctx: r.ctx }} platform={tp.platform} copy={testCopy.invite} onAccepted={() => { (r.done as () => void)(); }} onSkip={() => { (r.done as () => void)(); }} {...rest} />);
  await screen.findByRole("heading", { name: "Add your first contact" });
  return { view };
}

describe("protect_device", () => {
  it("happy path: PRF on a device-bound passkey, setup ends at once (no second page), then empty Chats", async () => {
    const r = rig();
    const tp = makePlatform();
    const { container } = render(ui(r, tp));
    expect(await axeViolations(container)).toEqual([]);
    await click("Get started");
    await screen.findByRole("heading", { name: "Protect this device" });
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Protect this device" }));
    expect(await axeViolations(container)).toEqual([]);
    await click("Protect this device");
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
    // The flow is over: no second "invite someone" page, no safety code, nothing to type.
    expect(screen.queryByRole("heading", { name: "Add your first contact" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Recovery key" })).toBeNull();
    // Core still holds the display-once safety code, so the host can offer it later.
    expect(typeof (r.done.mock.calls[0]?.[0] as { safetyCodePending: unknown }).safetyCodePending).toBe("string");
    const done = r.done.mock.calls[0]?.[0] as { inviteAccepted: boolean };
    expect(done.inviteAccepted).toBe(false);
    expect(tp.contactsTouched.n).toBe(0);
    const summary = protectionOf(r, tp);
    expect(screen.getByText("Method: webauthn-prf")).toBeTruthy();
    expect(screen.getByText("Because: prf_verified")).toBeTruthy();
    expect(screen.queryByText(/REDUCED/)).toBeNull();
    expect(screen.queryByText(/DEVICE KEY/)).toBeNull();
    expect(await axeViolations(summary.container)).toEqual([]);

    function Chats() {
      const list = useConversationList({ client: r.h, registry: createActionRegistry(), ctx: r.ctx });
      return list.status === "ready" ? <ConversationList conversations={list.value} selectedId={null} onSelect={() => undefined} copy={conversationCopy} /> : null;
    }
    cleanup();
    render(<Chats />);
    expect(await screen.findByText("No conversations")).toBeTruthy();
  });

  it("a synced passkey (PRF) shows the reduced at-rest notice", async () => {
    const r = rig(new FakeAuthenticator({ prf: "ok", backupEligible: true }));
    const tp = makePlatform();
    await toProtected(r, tp);
    const { container } = protectionOf(r, tp);
    expect(screen.getByText(/REDUCED/)).toBeTruthy();
    expect(screen.queryByText(/DEVICE KEY/)).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("device-key shows the distinct device-key limit, the native recommendation and platform limits", async () => {
    const r = rig(new FakeAuthenticator({ prf: "not_enabled", backupEligible: false }));
    const tp = makePlatform();
    await toProtected(r, tp);
    const { container } = protectionOf(r, tp);
    expect(screen.getByText("Method: device-key")).toBeTruthy();
    expect(screen.getByText(/DEVICE KEY: a copy of this browser profile/)).toBeTruthy();
    expect(screen.getByText(/native app/)).toBeTruthy();
    expect(screen.getByText("Limit: secure_surface_unavailable")).toBeTruthy();
    expect(screen.queryByText(/REDUCED/)).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("shows where you are, says what the device is doing, and lets a stuck prompt be skipped (the same call uses the device key)", async () => {
    const auth = new FakeAuthenticator({ prf: "ok", backupEligible: false });
    auth.hangCreate = true;
    const r = rig(auth);
    const tp = makePlatform();
    const { container } = render(ui(r, tp, { skipWelcome: true, slowPromptMs: 300 }));
    expect(screen.queryByRole("group", { name: /^Step / })).toBeNull(); // one screen is left, so there is nothing to count
    await click("Protect this device");
    expect(await screen.findByText("Waiting for this device.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Skip this prompt" })).toBeNull();
    await screen.findByRole("button", { name: "Skip this prompt" });
    expect(await axeViolations(container)).toEqual([]);
    await click("Skip this prompt");
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
    protectionOf(r, tp);
    expect(screen.getByText("Method: device-key")).toBeTruthy();
    expect(auth.createCalls).toBe(1);
  });

  it("adding a further identity has a way back out and does not ask for a second password", async () => {
    const auth = new FakeAuthenticator({ prf: "ok", backupEligible: false });
    const r = rig(auth);
    const onBack = vi.fn();
    const { container } = render(ui(r, makePlatform(), { skipWelcome: true, addingIdentity: { backLabel: "Back to settings", onBack } }));
    expect(screen.queryByText(testCopy.protect.moreOptions)).toBeNull(); // the lock is one choice for the whole device (Settings > Lock)
    await click("Back to settings");
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("needs_user_gesture waits for another click and never retries by itself", async () => {
    const auth = new FakeAuthenticator({ prf: "ok", backupEligible: false });
    const r = rig(auth);
    r.env.focused = () => false;
    const { container } = render(ui(r, makePlatform()));
    await click("Get started");
    await click("Protect this device");
    expect(await screen.findByText("Another confirmation is needed (enroll_create)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Protect this device" })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await new Promise((res) => setTimeout(res, 50));
    expect(auth.createCalls).toBe(0);
    expect(screen.queryByRole("heading", { name: "Protection chosen" })).toBeNull();
    r.env.focused = () => true;
    await click("Continue confirmation");
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
    expect(auth.createCalls).toBe(1);
  });

  it("other failures show a reason-code error with retry", async () => {
    const auth = new FakeAuthenticator({ prf: "ok" });
    const r = rig(auth);
    const vault: DeviceVault = { ...r.vault, createProfileVault: vi.fn().mockResolvedValueOnce({ ok: false, reason: "storage_failed" }).mockImplementation((p: ProfileId, o?: CreateVaultOptions) => r.vault.createProfileVault(p, o)) };
    render(ui({ ...r, vault }, makePlatform()));
    await click("Get started");
    await click("Protect this device");
    expect((await screen.findByRole("alert")).textContent).toBe("Error: storage_failed");
    await click("Try again");
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
  });

  it("already_exists never overwrites, recreates or deletes; it only offers the recovery flow", async () => {
    const r = rig();
    const create = vi.fn().mockResolvedValue({ ok: false, reason: "already_exists" });
    const del = vi.fn();
    const rotate = vi.fn();
    const vault = { ...r.vault, createProfileVault: create, deleteProfileVault: del, rotateWrapping: rotate } as DeviceVault;
    const onExisting = vi.fn();
    render(ui({ ...r, vault }, makePlatform(), { onExistingVault: onExisting }));
    await click("Get started");
    await click("Protect this device");
    expect((await screen.findByRole("alert")).textContent).toBe("This browser already has an OM vault.");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open recovery"]);
    await click("Open recovery");
    expect(onExisting).toHaveBeenCalledWith("already_exists");
    expect(create).toHaveBeenCalledTimes(1);
    expect(del).not.toHaveBeenCalled();
    expect(rotate).not.toHaveBeenCalled();
    expect((await r.h.pendingOperations(r.ctx)).filter((o) => o.intentKind === "CreateIdentityProfile")).toHaveLength(0);
  });

  it("corrupt never offers to recreate or delete", async () => {
    const r = rig();
    const create = vi.fn().mockResolvedValue({ ok: false, reason: "corrupt" });
    const del = vi.fn();
    const vault = { ...r.vault, createProfileVault: create, deleteProfileVault: del } as DeviceVault;
    render(ui({ ...r, vault }, makePlatform(), { onExistingVault: vi.fn() }));
    await click("Get started");
    await click("Protect this device");
    expect((await screen.findByRole("alert")).textContent).toBe("The OM vault here is damaged.");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open recovery"]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(del).not.toHaveBeenCalled();
  });

  it("an identity failure after the vault exists retries only the identity, not the vault", async () => {
    const auth = new FakeAuthenticator({ prf: "ok", backupEligible: false });
    const r = rig(auth);
    // A taken label slot makes the first create-profile conflict: pre-create the identity directly.
    await r.h.dispatch({ kind: "CreateIdentityProfile", ctx: r.ctx, operationId: "pre" as never, label: "Pre" });
    render(ui(r, makePlatform()));
    await click("Get started");
    await click("Protect this device");
    expect((await screen.findByRole("alert")).textContent).toBe("Could not create your identity.");
    await click("Retry identity");
    await screen.findByRole("alert");
    expect(auth.createCalls).toBe(1);
  });
});

describe("recovery_key", () => {
  it("verification gates the confirm button; wrong groups keep it disabled", async () => {
    const r = rig();
    await toRecovery(r, makePlatform());
    const groups = keyGroups();
    await verifyWith(groups, true);
    expect(screen.getByRole("button", { name: "I saved it" })).toHaveProperty("disabled", true);
    expect(screen.getAllByRole("textbox")).toHaveLength(3);
    for (const input of screen.getAllByRole("textbox")) {
      const n = Number(/Group (\d+)/.exec(input.closest("label")?.textContent ?? "")?.[1]);
      await userEvent.clear(input);
      await userEvent.type(input, (groups[n - 1] ?? "").toLowerCase());
    }
    expect(screen.getByRole("button", { name: "I saved it" })).toHaveProperty("disabled", false);
  });

  it("the key is not retrievable from Core after confirm and never reaches storage, logs or operation records", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error"), vi.spyOn(console, "debug")];
    const r = rig();
    const { confirmed, keyOperationId } = await toRecovery(r, makePlatform());
    const groups = keyGroups();
    const secret = groups.slice(3);
    expect(secret.every((g) => g.length === 4)).toBe(true);
    await verifyWith(groups);
    await click("I saved it");
    await waitFor(() => { expect(confirmed).toHaveBeenCalledTimes(1); });
    const everything = JSON.stringify([
      Object.entries(window.localStorage), Object.entries(window.sessionStorage), document.cookie, await r.h.pendingOperations(r.ctx), logs.map((l) => l.mock.calls),
    ]);
    for (const g of secret) expect(everything).not.toContain(g);
    // Core will not show it again, and it is gone from the DOM.
    expect(await r.h.query({ kind: "GetRecoveryKey", ctx: r.ctx, keyOperationId })).toBeNull();
    for (const g of secret) expect(document.body.textContent).not.toContain(g);
  });

  it("the key stays available in Core until it is confirmed, so setup need not wait for it", async () => {
    const r = rig();
    const tp = makePlatform();
    await toProtected(r, tp);
    const sent = r.done.mock.calls[0]?.[0] as { safetyCodePending: OperationId };
    const key = await r.h.query({ kind: "GetRecoveryKey", ctx: r.ctx, keyOperationId: sent.safetyCodePending });
    expect(key?.groups.join("-")).toMatch(/^OM-DEV-FAKE-/);
  });

  it("copy uses the sensitive clipboard when available", async () => {
    const r = rig();
    const tp = makePlatform({ clipboard: "sensitive" });
    await toRecovery(r, tp);
    await click("Copy key");
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(tp.written).toEqual([keyGroups().join("-")]);
  });

  it("where the clipboard cannot be marked sensitive (the web's partial clipboard), the copy button shows, copying works and says other apps may read it", async () => {
    const r = rig();
    const tp = makePlatform({ clipboard: "unsupported" });
    const { container } = await toRecovery(r, tp);
    expect(tp.platform.clipboard().state).toBe("partial");
    expect(screen.queryByText(/Copy is not available here/)).toBeNull();
    await click("Copy key");
    expect(await screen.findByText(/Other apps can read your clipboard/)).toBeTruthy();
    expect(tp.written).toEqual([keyGroups().join("-")]);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("with no clipboard at all there is no copy button, only the notice", async () => {
    const r = rig();
    const tp = makePlatform({ clipboard: "unavailable" });
    const { container } = await toRecovery(r, tp);
    expect(screen.queryByRole("button", { name: "Copy key" })).toBeNull();
    expect(screen.getByText(/Copy is not available here/)).toBeTruthy();
    expect(tp.written).toEqual([]);
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("invite_first", () => {
  const LINK = "om:invite/AAAAAAAAAAAAAAAAAAAAAA";

  it("zero-contact state offers the four invite-first actions and hides QR/scan without their slots", async () => {
    const r = rig();
    const tp = makePlatform({ share: "unavailable", camera: "granted" });
    const { view } = await toInviteFirst(r, tp);
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Share invite link" })).toBeNull(); // one way out: what this device has
    expect(screen.getByRole("button", { name: "Accept invitation" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show my QR" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Scan QR" })).toBeNull();
    expect(screen.getByRole("group", { name: "Add your first contact" }).getAttribute("data-hidden-actions")).toBe("qr_renderer_missing scan_slot_missing");
    expect(await axeViolations(view.container)).toEqual([]);
    expect(tp.contactsTouched.n).toBe(0);
  });

  it("copying the link does not write it out on the screen", async () => {
    const r = rig();
    const tp = makePlatform({ share: "unavailable", clipboard: "unsupported" });
    await toInviteFirst(r, tp);
    await click("Copy link");
    expect(await screen.findByText("Expires at 604801000")).toBeTruthy();
    expect(tp.written[0]).toMatch(/^om:invite\/[A-Za-z0-9_-]{22}$/);
    expect(screen.queryByText(/^om:invite\//)).toBeNull();
  });

  it("share uses the platform Share capability with the invite link", async () => {
    const r = rig();
    const tp = makePlatform({ share: "shared" });
    await toInviteFirst(r, tp);
    await click("Share invite link");
    await waitFor(() => { expect(tp.shared).toHaveLength(1); });
    expect(tp.shared[0]).toMatchObject({ title: "Join me", url: expect.stringMatching(/^om:invite\//) as string });
  });

  it("a new invite adds its first user unless the switch is off (ADR-0361)", async () => {
    for (const off of [false, true]) {
      const r = rig();
      const tp = makePlatform({ share: "shared" });
      const view = await toInviteFirst(r, tp);
      const toggle = screen.getByRole("switch", { name: /Add them automatically/ });
      expect((toggle as HTMLInputElement).checked).toBe(true);
      if (off) await userEvent.click(toggle);
      await click("Share invite link");
      await waitFor(() => { expect(tp.shared).toHaveLength(1); });
      const asked = (await r.h.pendingOperations(r.ctx)).filter((o) => o.intentKind === "SetInviteAutoAccept");
      expect(asked).toHaveLength(off ? 0 : 1);
      view.view.unmount();
    }
  });

  it("QR and scan show when their slots exist; camera permission is requested only on click", async () => {
    const r = rig();
    const tp = makePlatform({ camera: "granted", share: "unavailable" });
    const scanQr = vi.fn().mockResolvedValue(LINK);
    const { view } = await toInviteFirst(r, tp, { renderQr: (p: string) => <svg role="img" aria-label={`qr:${p}`} />, scanQr });
    expect(tp.cameraCalls.n).toBe(0);
    expect(scanQr).not.toHaveBeenCalled();
    await click("Show my QR");
    expect(await screen.findByRole("img", { name: /^qr:om:invite\// })).toBeTruthy();
    expect(await axeViolations(view.container)).toEqual([]);
    await click("Scan QR");
    expect(tp.cameraCalls.n).toBe(1);
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
  });

  it("scan is hidden when the camera is unavailable and reports denial otherwise", async () => {
    const r = rig();
    await toInviteFirst(r, makePlatform({ camera: "unavailable" }), { scanQr: vi.fn() });
    expect(screen.queryByRole("button", { name: "Scan QR" })).toBeNull();
    expect(screen.getByRole("group", { name: "Add your first contact" }).getAttribute("data-hidden-actions")).toContain("camera_unavailable");
    cleanup();
    const r2 = rig();
    const scanQr = vi.fn();
    await toInviteFirst(r2, makePlatform({ camera: "denied" }), { scanQr });
    await click("Scan QR");
    expect((await screen.findByRole("alert")).textContent).toBe("Camera not allowed");
    expect(scanQr).not.toHaveBeenCalled();
  });

  it("accepting rejects anything but a strict om: link without dispatching or fetching", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const r = rig();
    await toInviteFirst(r, makePlatform());
    const before = (await r.h.pendingOperations(r.ctx)).length;
    const box = screen.getByRole("textbox", { name: "Invitation link" });
    const cases: readonly [string, string][] = [
      ["https://evil.example/om:invite/AAAAAAAAAAAAAAAAAAAAAA", "That is not an OM invitation"],
      ["om:invite/short", "That is not an OM invitation"],
      [`om:invite/${"A".repeat(520)}`, "That link is too long"],
    ];
    for (const [text, message] of cases) {
      await userEvent.clear(box);
      await userEvent.click(box);
      await userEvent.paste(text);
      await click("Accept invitation");
      expect((await screen.findByRole("alert")).textContent).toBe(message);
    }
    await userEvent.clear(box);
    await click("Accept invitation");
    expect((await screen.findByRole("alert")).textContent).toBe("Enter a link");
    expect((await r.h.pendingOperations(r.ctx)).length).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("a valid pasted link is accepted through Core and moves to ready", async () => {
    const r = rig();
    await toInviteFirst(r, makePlatform());
    await userEvent.click(screen.getByRole("textbox", { name: "Invitation link" }));
    await userEvent.paste(`  ${LINK}  `);
    await click("Accept invitation");
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
    expect((await r.h.pendingOperations(r.ctx)).some((o) => o.intentKind === "AcceptInvitation" && o.outcome.kind === "Committed")).toBe(true);
  });

  it("an invite Core rejects stays on the step with the reason", async () => {
    const r = rig();
    const tp = makePlatform({ share: "unavailable", clipboard: "unsupported" });
    await toInviteFirst(r, tp);
    await click("Copy link");
    await waitFor(() => { expect(tp.written).toHaveLength(1); });
    const own = tp.written[0] ?? "";
    await userEvent.click(screen.getByRole("textbox", { name: "Invitation link" }));
    await userEvent.paste(own);
    await click("Accept invitation");
    expect((await screen.findByRole("alert")).textContent).toBe("Invitation rejected: invalid");
  });
});

describe("invite_first without a provider (audit M5)", () => {
  /** A client whose operations never leave PendingNetwork, as in production with no provider adapter. */
  const noProvider = (r: Rig): CoreClient => {
    const pending = new Set<string>();
    return {
      ...r.h,
      dispatch: async (i: CoreIntent) => {
        const handle = await r.h.dispatch(i);
        if (i.kind === "CreateInvite" || i.kind === "AcceptInvitation") pending.add(handle.operationId);
        return handle;
      },
      observe: (c: ProfileExecutionContext, o: OperationId, l: (x: OutcomeClass) => void) => {
        if (!pending.has(o)) return r.h.observe(c, o, l);
        l({ kind: "PendingNetwork" });
        return () => undefined;
      },
    };
  };

  it("creating an invite settles on a queued message instead of a dead end", async () => {
    const r = rig();
    await toInviteFirst(r, makePlatform({ share: "unavailable" }), { client: noProvider(r), settleTimeoutMs: 30 });
    await click("Copy link");
    expect((await screen.findByRole("status")).textContent).toBe("Saved on this device; it goes out when connected");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Copy link" }).disabled).toBe(false);
  });

  it("accepting a link settles on the same queued message and does not advance", async () => {
    const r = rig();
    await toInviteFirst(r, makePlatform(), { client: noProvider(r), settleTimeoutMs: 30 });
    await userEvent.click(screen.getByRole("textbox", { name: "Invitation link" }));
    await userEvent.paste("om:invite/AAAAAAAAAAAAAAAAAAAAAA");
    await click("Accept invitation");
    expect((await screen.findByRole("status")).textContent).toBe("Saved on this device; it goes out when connected");
    expect(r.done).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Accept invitation" }).disabled).toBe(false);
  });
});

describe("invite_first with a slow provider", () => {
  /** CreateInvite stays PendingNetwork until `release()`, then commits: a Home that answers after the bounded wait. */
  const slow = (r: Rig) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const created: string[] = [];
    const client: CoreClient = {
      ...r.h,
      dispatch: async (i: CoreIntent) => {
        const handle = await r.h.dispatch(i);
        if (i.kind === "CreateInvite") created.push(handle.operationId);
        return handle;
      },
      observe: (c: ProfileExecutionContext, o: OperationId, l: (x: OutcomeClass) => void) => {
        if (!created.includes(o)) return r.h.observe(c, o, l);
        let live = true;
        l({ kind: "PendingNetwork" });
        void gate.then(() => { if (live) l({ kind: "Committed" }); });
        return () => { live = false; };
      },
    };
    return { client, release, created };
  };

  it("says queued, creates no second invite on another click, and shows the invite by itself when the Home answers", async () => {
    const r = rig();
    const s = slow(r);
    await toInviteFirst(r, makePlatform({ share: "unavailable" }), { client: s.client, settleTimeoutMs: 30 });
    await click("Copy link");
    expect((await screen.findByRole("status")).textContent).toBe("Saved on this device; it goes out when connected");
    await click("Copy link");
    expect(s.created).toHaveLength(1);
    expect(screen.queryByText(/^Expires at/)).toBeNull();
    s.release();
    expect(await screen.findByText(/^Expires at/)).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(s.created).toHaveLength(1);
  });
});

describe("an invitation link answered slowly", () => {
  it("says it is still sending, cannot be tapped twice, and finishes by itself when the Home answers", async () => {
    const r = rig();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const accepted: string[] = [];
    const client: CoreClient = {
      ...r.h,
      dispatch: async (i: CoreIntent) => {
        const handle = await r.h.dispatch(i);
        if (i.kind === "AcceptInvitation") accepted.push(handle.operationId);
        return handle;
      },
      observe: (c: ProfileExecutionContext, o: OperationId, l: (x: OutcomeClass) => void) => {
        if (!accepted.includes(o)) return r.h.observe(c, o, l);
        let live = true;
        l({ kind: "PendingNetwork" });
        void gate.then(() => { if (live) l({ kind: "Committed" }); });
        return () => { live = false; };
      },
    };
    const onAccepted = vi.fn();
    render(<AcceptInvite services={{ client, registry: createActionRegistry(), ctx: r.ctx }} copy={testCopy.incoming} token="AAAAAAAAAAAAAAAAAAAAAA" settleTimeoutMs={30} onAccepted={onAccepted} onDecline={() => undefined} />);
    await screen.findByRole("heading", { name: "Accept this invite?" });
    await click("Accept invite");
    expect((await screen.findByRole("status")).textContent).toBe("Saved on this device");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sending" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Not now" }).disabled).toBe(true);
    expect(onAccepted).not.toHaveBeenCalled();
    release();
    await waitFor(() => { expect(onAccepted).toHaveBeenCalledTimes(1); });
    expect(accepted).toHaveLength(1);
  });
});

describe("Home facts", () => {
  it("are shown on demand through copy, with no vendor names", async () => {
    const r = rig();
    const view = render(<HomeFacts client={r.h} ctx={r.ctx} copy={testCopy.home} />);
    expect(screen.queryByText("Home tier T1")).toBeNull();
    await click("Where is my Home?");
    expect(await screen.findByText("Home tier T1")).toBeTruthy();
    expect(screen.getByText("Observer: host_sees_metadata")).toBeTruthy();
    expect(screen.getByText("You can move your Home.")).toBeTruthy();
    expect(screen.getByText("Origin: independent_origin_available")).toBeTruthy();
    expect(await axeViolations(view.container)).toEqual([]);
    await click("Where is my Home?");
    expect(screen.queryByText("Home tier T1")).toBeNull();
  });
});

describe("no address-book path", () => {
  it("never reads contactsLocal across the whole flow (the platform subset type excludes it too)", async () => {
    const r = rig();
    const tp = makePlatform({ share: "shared", camera: "granted" });
    await toInviteFirst(r, tp, { renderQr: () => <span />, scanQr: () => Promise.resolve(null) });
    await click("Skip for now");
    expect(r.done).toHaveBeenCalledTimes(1);
    expect(tp.contactsTouched.n).toBe(0);
  });
});

describe("invite links people can actually open", () => {
  const WEB = (t: string): string => `https://om.example/#invite/${t}`;
  const shareLink = (core: string): string => WEB(core.replace("om:invite/", ""));

  it("shares, copies and encodes the web link, never Core's om: form", async () => {
    const r = rig();
    const tp = makePlatform({ share: "failed", clipboard: "unsupported" });
    await toInviteFirst(r, tp, { shareLink, renderQr: (p: string) => <svg role="img" aria-label={`qr:${p}`} /> });
    await click("Share invite link");
    await waitFor(() => { expect(tp.shared).toHaveLength(1); });
    const shown = (tp.shared[0] as { readonly url: string }).url;
    expect(shown).toMatch(/^https:\/\/om\.example\/#invite\/[A-Za-z0-9_-]{22}$/);
    expect(screen.queryByText(shown)).toBeNull();
    await click("Copy link");
    await waitFor(() => { expect(tp.written).toEqual([shown]); });
    expect((await screen.findByRole("status")).textContent).toBe("Copied");
    await click("Show my QR");
    expect(await screen.findByRole("img", { name: `qr:${shown}` })).toBeTruthy();
  });

  it("without a share sheet, Copy link copies the web link and says so", async () => {
    const r = rig();
    const tp = makePlatform({ share: "unavailable", clipboard: "unsupported" });
    await toInviteFirst(r, tp, { shareLink });
    expect(screen.queryByRole("button", { name: "Share invite link" })).toBeNull();
    await click("Copy link");
    await waitFor(() => { expect(tp.written).toHaveLength(1); });
    expect(tp.written[0]).toMatch(/^https:\/\/om\.example\/#invite\//);
    expect((await screen.findByRole("status")).textContent).toBe("Copied");
  });

  it("a copy that cannot happen says so instead of pretending", async () => {
    const r = rig();
    await toInviteFirst(r, makePlatform({ share: "unavailable", clipboard: "unavailable" }), { shareLink });
    await click("Copy link");
    expect((await screen.findByRole("alert")).textContent).toBe("Copy failed");
    // Only now is the link written out, so it can be selected by hand.
    expect(screen.getByText(/^https:\/\/om\.example\/#invite\//)).toBeTruthy();
  });

  it("accepts a pasted web link, or a whole message around it, and gives Core its own form", async () => {
    const r = rig();
    await toInviteFirst(r, makePlatform());
    await userEvent.click(screen.getByRole("textbox", { name: "Invitation link" }));
    await userEvent.paste(`Hey, join me on OM! ${WEB("AAAAAAAAAAAAAAAAAAAAAA")} see you there`);
    await click("Accept invitation");
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
    expect((await r.h.pendingOperations(r.ctx)).some((o) => o.intentKind === "AcceptInvitation" && o.outcome.kind === "Committed")).toBe(true);
  });
});

describe("My QR code screen", () => {
  it("makes the code at once, and a picture that leaves makes the first scan ask again", async () => {
    const r = rig();
    const tp = makePlatform({ share: "shared" });
    const autoAsked = async (): Promise<number> => (await r.h.pendingOperations(r.ctx)).filter((o) => o.intentKind === "SetInviteAutoAccept").length;
    let atSave = 0;
    const save = vi.fn(async () => { atSave = await autoAsked(); return true; });
    render(<QrScreen services={{ client: r.h, registry: createActionRegistry(), ctx: r.ctx }} platform={tp.platform} copy={testCopy.invite} onAccepted={() => undefined} renderCard={(link) => <svg role="img" aria-label={link} />} image={{ save }} />);
    const figure = await screen.findByRole("figure", { name: "Your invite QR code" });
    expect(figure.getAttribute("data-invite-link")).toBeTruthy();
    const toggle = screen.getByRole<HTMLInputElement>("switch", { name: /Add them automatically/ });
    expect(toggle.checked).toBe(true);
    expect(await autoAsked()).toBe(1);
    expect(screen.queryByRole("button", { name: "Share picture" })).toBeNull();
    await click("Save picture");
    await waitFor(() => { expect(save).toHaveBeenCalledTimes(1); });
    expect(atSave).toBe(2); // switched off before the picture left
    expect(toggle.checked).toBe(false);
    expect(screen.getByText("You will be asked first")).toBeTruthy();
    await click("Save picture");
    await waitFor(() => { expect(save).toHaveBeenCalledTimes(2); });
    expect(await autoAsked()).toBe(2);
  });
});

describe("an invitation that arrived as a link", () => {
  const TOKEN = "AAAAAAAAAAAAAAAAAAAAAA";
  const accept = (r: Rig, token: string, o: { onAccepted?: () => void; onDecline?: () => void } = {}) =>
    render(<AcceptInvite services={{ client: r.h, registry: createActionRegistry(), ctx: r.ctx }} copy={testCopy.incoming} token={token} onAccepted={o.onAccepted ?? (() => undefined)} onDecline={o.onDecline ?? (() => undefined)} />);

  it("setup no longer asks about it: protecting the device ends the flow even with a link waiting", async () => {
    const r = rig();
    render(ui(r, makePlatform(), { incomingInvite: TOKEN }));
    await click("Get started");
    await click("Protect this device");
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
    expect(screen.queryByRole("heading", { name: "Accept this invite?" })).toBeNull();
    expect((await r.h.pendingOperations(r.ctx)).some((o) => o.intentKind === "AcceptInvitation")).toBe(false);
  });

  it("asks once and sends nothing before Accept (the empty Chats screen shows this card)", async () => {
    const r = rig();
    const onAccepted = vi.fn();
    const { container } = accept(r, TOKEN, { onAccepted });
    await screen.findByRole("heading", { name: "Accept this invite?" });
    expect((await r.h.pendingOperations(r.ctx)).some((o) => o.intentKind === "AcceptInvitation")).toBe(false);
    expect(await axeViolations(container)).toEqual([]);
    await click("Accept invite");
    await waitFor(() => { expect(onAccepted).toHaveBeenCalledTimes(1); });
    expect((await r.h.pendingOperations(r.ctx)).some((o) => o.intentKind === "AcceptInvitation" && o.outcome.kind === "Committed")).toBe(true);
  });

  it("Not now forgets the link", async () => {
    const r = rig();
    const declined = vi.fn();
    accept(r, TOKEN, { onDecline: declined });
    await click("Not now");
    expect(declined).toHaveBeenCalledTimes(1);
    expect((await r.h.pendingOperations(r.ctx)).some((o) => o.intentKind === "AcceptInvitation")).toBe(false);
  });

  it("an invite Core refuses says why in plain words and can be turned down", async () => {
    const r = rig();
    // Core's own invite is refused: accept the invite this profile just created.
    const services = { client: r.h, registry: createActionRegistry(), ctx: r.ctx };
    const made = resolveIntent(services, "create-invite", {});
    if (made.status !== "intent") throw new Error("create-invite blocked");
    const handle = await r.h.dispatch(made.intent);
    await firstOutcome(services, handle.operationId);
    const own = (await r.h.query({ kind: "GetInvite", ctx: r.ctx, operationId: handle.operationId }))?.link.replace("om:invite/", "") ?? "";
    const onAccepted = vi.fn();
    accept(r, own, { onAccepted });
    await click("Accept invite");
    expect((await screen.findByRole("alert")).textContent).toBe("Invite not accepted: invalid");
    expect(onAccepted).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Accept invite" }).disabled).toBe(false);
  });
});

describe("asking for a name", () => {
  const named = { ...testCopy, protect: { ...testCopy.protect, name: { label: "Your name", hint: "Others see it.", missing: "Type your name first.", tooLong: (n: number) => `At most ${String(n)}.` } } };

  it("does nothing but explain when the name is empty, and keeps going once it is typed", async () => {
    const r = rig();
    const tp = makePlatform();
    render(ui(r, tp, { copy: named }));
    await click("Get started");
    await click("Protect this device");
    expect((await screen.findByRole("alert")).textContent).toBe("Type your name first.");
    expect(document.activeElement).toBe(screen.getByLabelText("Your name"));
    await userEvent.type(screen.getByLabelText("Your name"), "  Maya ");
    await click("Protect this device");
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
  });

  it("refuses a name longer than Core accepts", async () => {
    const r = rig();
    render(ui(r, makePlatform(), { copy: named }));
    await click("Get started");
    await userEvent.type(screen.getByLabelText("Your name"), "x".repeat(65));
    await click("Protect this device");
    expect((await screen.findByRole("alert")).textContent).toBe("At most 64.");
  });
});

describe("I already use OM (deviation D24)", () => {
  const kinds = async (r: Rig): Promise<string[]> => (await r.h.pendingOperations(r.ctx)).map((o) => o.intentKind);

  it("shows two equal choices; Start new continues as before and creates the profile", async () => {
    const r = rig();
    const tp = makePlatform();
    const { container } = render(ui(r, tp, { allowJoin: true }));
    await screen.findByRole("heading", { name: "How do you want to begin" });
    expect(screen.queryByRole("button", { name: "Get started" })).toBeNull();
    expect(screen.getByRole("button", { name: "I already use OM" })).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    await click("Start new");
    await screen.findByRole("heading", { name: "Protect this device" });
  });

  it("joins: locks the device without asking a name or creating a profile, takes the link, shows the code and finishes when the other device approves", async () => {
    const r = rig();
    const tp = makePlatform();
    const offer = r.h.simulateExistingDeviceOffer();
    const { container } = render(ui(r, tp, { allowJoin: true }));
    await click("I already use OM");
    await screen.findByRole("heading", { name: "Lock this device first" });
    expect(screen.queryByRole("textbox")).toBeNull();
    await click("Lock this device");
    await screen.findByRole("heading", { name: "Join with a link" });
    expect(await kinds(r)).not.toContain("CreateProfile");
    await userEvent.type(screen.getByRole("textbox", { name: "Link from your other device" }), offer.link);
    await click("Continue");
    expect(await screen.findByText(offer.verificationCode, { selector: "output" })).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    expect(r.done).not.toHaveBeenCalled();
    r.h.simulateExistingDeviceDecision(offer.link, "approve");
    await waitFor(() => { expect(r.done).toHaveBeenCalledTimes(1); });
    expect(r.done).toHaveBeenCalledWith({ safetyCodePending: null, inviteAccepted: false });
  });

  it("a refused request offers a fresh start through the host", async () => {
    const r = rig();
    const tp = makePlatform();
    const offer = r.h.simulateExistingDeviceOffer();
    const restart = vi.fn();
    render(ui(r, tp, { allowJoin: true, onJoinRestart: restart }));
    await click("I already use OM");
    await click("Lock this device");
    await userEvent.type(await screen.findByRole("textbox", { name: "Link from your other device" }), offer.link);
    await click("Continue");
    await screen.findByText(offer.verificationCode, { selector: "output" });
    r.h.simulateExistingDeviceDecision(offer.link, "reject");
    await userEvent.click(await screen.findByRole("button", { name: "Start again" }));
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it("someone who already gave a name on a join screen is not asked how to start (ADR-0453)", async () => {
    const onDone = vi.fn();
    render(ui(rig(), makePlatform(), { allowJoin: true, skipWelcome: true, joinedAs: "Rex", onDone }));
    expect(screen.queryByRole("button", { name: "I already use OM" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "How do you want to begin" })).toBeNull();
    // Protecting the device starts by itself; let it finish inside the test.
    await waitFor(() => { expect(onDone).toHaveBeenCalled(); });
  });

  it("the choice is absent without allowJoin, when adding an identity and with an incoming invitation", () => {
    const tp = makePlatform();
    render(ui(rig(), tp));
    expect(screen.queryByRole("button", { name: "I already use OM" })).toBeNull();
    cleanup();
    render(ui(rig(), tp, { allowJoin: true, addingIdentity: { backLabel: "Back", onBack: () => undefined } }));
    expect(screen.queryByRole("button", { name: "I already use OM" })).toBeNull();
    cleanup();
    render(ui(rig(), tp, { allowJoin: true, incomingInvite: "om:invite/AAAAAAAAAAAAAAAAAAAAAA" }));
    expect(screen.queryByRole("button", { name: "I already use OM" })).toBeNull();
  });
});
