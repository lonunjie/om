// @vitest-environment jsdom
// An invited person who chooses to set up their own delivery service leaves for the Cloudflare sign-in and comes back to a page loaded
// afresh: the setup must finish there, for an invite with a guest pass (ADR-0354), one without, and a group link. Core and the vault
// are stood in for; RealApp and the sign-in setup are the real ones.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHarness } from "@om/core-harness";
import type { EncryptedKv, ProfileId } from "@om/platform-api";
import { beaconExplainerCopy, joinGroupCopy, joinInviteCopy, onboardingCopy } from "../copy/en";
import { createCloudflareSetup } from "../core/cloudflareSetup";
import { RealApp } from "../core/RealApp";
import { setPendingInvite } from "../invite/pendingInvite";
import { setPendingGroupLink } from "../invite/pendingGroupLink";
import { setJoinHost } from "./host";

vi.mock("@om/web-platform", async (original) => ({
  ...(await original<object>()),
  browserVaultEnv: () => ({ indexedDB: {} }),
  createWebDeviceVault: () => ({ lock: () => undefined }),
  createEncryptedKv: (): EncryptedKv => ({ put: () => Promise.resolve({ ok: true }), get: () => Promise.resolve({ ok: true, value: undefined }), delete: () => Promise.resolve({ ok: true }), list: () => Promise.resolve({ ok: true, keys: [] }) }),
}));
vi.mock("../core/registry", () => ({ createProfileRegistry: () => ({ list: () => Promise.resolve([]) }) }));
vi.mock("../core/loadCore", () => ({
  prepareGroups: () => Promise.resolve({ ok: false }), rememberOpenNewGroup: () => undefined,
  startCore: () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    return Promise.resolve(Object.assign(h, { openProfile: (id: ProfileId) => { h.seedProfile({ profileId: id, label: "Me", conversations: [] }); return Promise.resolve(h.contextFor(id)); }, closeProfile: () => undefined, dispose: () => undefined, written: () => Promise.resolve(), flush: () => Promise.resolve(), expressive: { available: () => false } }));
  },
}));

const words = onboardingCopy.relay.cloudflare.signIn;

/** One load of the page: a fresh setup object over the storage that outlives it, as `browserSignInHost` makes on every load. */
function load(kept: Map<string, string>, pageUrl: string) {
  const go = vi.fn();
  const fetchFn = vi.fn(() => Promise.resolve(new Response("", { status: 400 })));
  const cloudflare = createCloudflareSetup({
    profile: { clientId: "c", authorizeUrl: "https://cf.example/auth", tokenUrl: "https://cf.example/token", revokeUrl: "https://cf.example/revoke", apiBase: "https://cf.example/api", redirectUri: "https://app.example/", scopes: ["a"], releaseBase: "https://rel.example/" },
    store: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } },
    fetch: fetchFn, trustRoot: {} as never, pageUrl: () => pageUrl, go, clearReturn: () => undefined, origin: "first_run",
    prepare: () => Promise.resolve("00".repeat(32)), probe: () => Promise.resolve({ kind: "unreachable" }), save: () => Promise.resolve("ok"),
  });
  const view = render(<RealApp provider={null} relaySetup={{ deployUrl: undefined, prepare: () => Promise.resolve("00".repeat(32)), probe: () => Promise.resolve({ kind: "unreachable" }), connect: () => Promise.resolve(false), done: () => undefined, cloudflare }} />);
  return { view, go, fetchFn };
}

beforeEach(() => { sessionStorage.clear(); setJoinHost({ beacon: () => "https://inviter.example", group: () => null, join: () => Promise.resolve("unavailable"), save: () => Promise.resolve(false), reconnect: () => undefined }); });
afterEach(() => { cleanup(); setJoinHost(undefined); setPendingInvite(null); setPendingGroupLink(null); });

async function roundTrip(button: string, chooseOwn: boolean): Promise<void> {
  const user = userEvent.setup();
  const kept = new Map<string, string>();
  const first = load(kept, "https://app.example/");
  if (chooseOwn) await user.click(await screen.findByRole("button", { name: joinInviteCopy.normalSetup }));
  await user.click(await screen.findByRole("button", { name: button }));
  await waitFor(() => { expect(first.go).toHaveBeenCalled(); });
  const state = new URL(first.go.mock.calls[0]?.[0] as string).searchParams.get("state") ?? "";
  first.view.unmount();

  const back = load(kept, `https://app.example/?code=abc&state=${state}`);
  await waitFor(() => { expect(back.fetchFn).toHaveBeenCalledWith("https://cf.example/token", expect.anything()); });
  expect(screen.queryByRole("button", { name: joinInviteCopy.join })).toBeNull();
}

it("a guest pass holder who chose their own setup finishes it after the sign-in, not on the Join screen", async () => {
  setPendingInvite("token", { pass: "pass", name: "Ann" });
  await roundTrip(words.start, true);
});

it("an invite without a pass finishes the setup after the sign-in", async () => {
  setPendingInvite("token", { pass: null, name: null });
  await roundTrip(words.start, false);
});

it("a group link finishes the setup after the sign-in", async () => {
  setPendingGroupLink("https://app.example/#group/x");
  await roundTrip(words.start, false);
});

it("a group link with guest places asks only for a name, and tries the next place when one is used", async () => {
  const user = userEvent.setup();
  const tried: string[] = [];
  setJoinHost({ beacon: () => null, group: () => ({ beacon: "https://inviter.example", name: "Trail crew" }), join: (_beacon, pass) => { tried.push(pass); return Promise.resolve("full"); }, save: () => Promise.resolve(false), reconnect: () => undefined });
  setPendingGroupLink("om:group/x", ["used", "also-used"]);
  load(new Map(), "https://app.example/");
  expect(await screen.findByRole("heading", { name: joinGroupCopy.heading("Trail crew") })).toBeTruthy();
  await user.type(screen.getByRole("textbox"), "Bea");
  await user.click(screen.getByRole("button", { name: joinGroupCopy.join }));
  expect(await screen.findByRole("heading", { name: joinGroupCopy.full() })).toBeTruthy();
  expect(tried).toEqual(["used", "also-used"]);
  await user.click(screen.getByRole("button", { name: joinGroupCopy.normalSetup }));
  expect(await screen.findByRole("button", { name: words.start })).toBeTruthy();
});

it("a pass holder who chose their own setup is not sent back to the Join screen by a reload on the Other ways path", async () => {
  const user = userEvent.setup();
  setPendingInvite("token", { pass: "pass", name: "Ann" });
  const kept = new Map<string, string>();
  const first = load(kept, "https://app.example/");
  await user.click(await screen.findByRole("button", { name: joinInviteCopy.normalSetup }));
  await user.click(await screen.findByRole("button", { name: onboardingCopy.relay.otherWays }));
  first.view.unmount();

  load(kept, "https://app.example/");
  expect(await screen.findByRole("button", { name: words.start })).toBeTruthy();
  expect(screen.queryByRole("button", { name: joinInviteCopy.join })).toBeNull();
});

// ADR-0376: what was picked on "You already use OM" decides the page first run opens on once this device's Beacon is made.
it.each([["link", onboardingCopy.join?.protectHeading ?? "?"], ["recover", onboardingCopy.join?.recover?.protectHeading ?? "?"]] as const)("opens on the chosen page after connecting (%s), also for an invited person", async (choice, heading) => {
  setPendingInvite("token", { pass: null, name: null });
  render(<RealApp provider={{} as never} relaySetup={{ deployUrl: undefined, prepare: () => Promise.resolve(""), probe: () => Promise.resolve({ kind: "unreachable" }), connect: () => Promise.resolve(false), done: () => undefined, cloudflare: { start: () => Promise.resolve(true), isReturn: () => false, finish: () => Promise.resolve({ kind: "connected", revokeFailed: false }), check: () => Promise.resolve({ kind: "connected", revokeFailed: false }), chosen: () => choice } }} />);
  expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
});

it("everyone who reaches setup sees the same words, and an invited person is told who invited them", async () => {
  setPendingInvite("token", { pass: null, name: "Ann" });
  load(new Map(), "https://app.example/");
  expect(await screen.findByRole("heading", { name: onboardingCopy.relay.heading })).toBeTruthy();
  expect(screen.getByText(joinInviteCopy.heading("Ann"))).toBeTruthy();
  expect(screen.getByRole("button", { name: beaconExplainerCopy.open })).toBeTruthy();
  expect(screen.getByRole("button", { name: words.start })).toBeTruthy();
});

it("someone who opened a group link is told they can ask to join once set up", async () => {
  setPendingGroupLink("https://app.example/#group/x");
  load(new Map(), "https://app.example/");
  expect(await screen.findByText(joinInviteCopy.groupHeading)).toBeTruthy();
  expect(screen.getByRole("button", { name: words.start })).toBeTruthy();
});
