// @vitest-environment jsdom
import { cleanup, render, screen, within, act, fireEvent } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness } from "@om/core-harness";
import { asConversationId, asOperationId, asPersonId, asProfileId, unavailable, FAMILY_NAMES } from "@om/platform-api";
import type { CapabilityEntry, CapabilityReport, FamilyName } from "@om/platform-api";
import { createActionRegistry, createMemoryKeyValue, createProfileScopedState, ProfileProvider, type PluginsService, type PortabilityService } from "@om/ui";
import { Shell } from "./Shell";
import { createShareStore } from "../share/incomingShare";
import { DisplayContext, type DisplayServices } from "./DisplayScreen";
import { DEFAULT_DISPLAY } from "./displayPrefs";
import { SECTION_PAGE, settingEntry } from "./settingsRegistry";

afterEach(cleanup);

const lookalike = "Mariа"; // The last letter is Cyrillic.
const contact = (id: string, displayName: string, message?: string, nickname?: string) => ({
  id: asConversationId(id), personId: asPersonId(id), displayName, ...(nickname === undefined ? {} : { nickname }),
  messages: message === undefined ? [] : [{ direction: "incoming" as const, text: message }],
});
const introduction = (id: string, displayName: string) => ({ id, from: asPersonId(id), personId: asPersonId(id), displayName });

// A first-run platform with nothing available: the invite-first screen still renders, with no camera, share or clipboard.
function bare(): NonNullable<Parameters<typeof Shell>[0]["invite"]> {
  const families = Object.fromEntries(FAMILY_NAMES.map((f) => [f, { state: "unavailable" }])) as Record<FamilyName, CapabilityEntry>;
  const report: CapabilityReport = { families, backgroundPush: "none", localDiscovery: "manual_known_endpoint", localContacts: "unavailable", callSystemIntegration: false };
  const platform = { capabilities: () => report, share: () => unavailable<never>(), camera: () => unavailable<never>(), clipboard: () => unavailable<never>() };
  return { platform, renderQr: () => null };
}

async function mount(conversations: ReturnType<typeof contact>[], introductions: ReturnType<typeof introduction>[] = [], invite?: ReturnType<typeof bare>, plugins?: PluginsService, path = "/", portability?: PortabilityService, display?: DisplayServices, extra: Partial<Parameters<typeof Shell>[0]> = {}) {
  window.history.replaceState(null, "", path);
  const profileId = asProfileId("me");
  const client = createHarness({ env: {}, clock: () => 1000 });
  client.seedProfile({ profileId, label: "Me", conversations, introductions });
  const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
  for (const c of conversations) {
    if (c.nickname !== undefined) await client.dispatch({ kind: "SetContactNickname", ctx: services.ctx, operationId: asOperationId(`nick-${c.id}`), conversationId: c.id, nickname: c.nickname });
  }
  const store = createProfileScopedState(createMemoryKeyValue());
  const shell = <ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} {...(invite === undefined ? {} : { invite })} {...(plugins === undefined ? {} : { plugins })} {...(portability === undefined ? {} : { portability })} {...extra} /></ProfileProvider>;
  return render(display === undefined ? shell : <DisplayContext.Provider value={display}>{shell}</DisplayContext.Provider>);
}

describe("read by replying on another device (ADR-0408)", () => {
  /** Ann wrote, and you answered; the other chats hold one unread message each. Every chat was last shown before that. */
  const run = async (conversations: ReturnType<typeof contact>[]) => {
    window.history.replaceState(null, "", "/");
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations });
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    await client.dispatch({ kind: "SendMessage", ctx: services.ctx, operationId: asOperationId("answer"), conversationId: asConversationId("ann"), draft: { text: "yes" } });
    const saved: string[] = [];
    const onAllRead = vi.fn();
    const draftSync = {
      load: () => Promise.resolve(new Map()), save: () => undefined,
      loadSeen: () => Promise.resolve(new Map(conversations.map((c) => [c.id, 0]))), saveSeen: (id: string) => { saved.push(id); },
    };
    const store = createProfileScopedState(createMemoryKeyValue());
    render(<ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} draftSync={draftSync} onAllRead={onAllRead} /></ProfileProvider>);
    return { saved, onAllRead };
  };

  it("marks the chat read and, with nothing else unread, lets the host close its notice", async () => {
    const { saved, onAllRead } = await run([contact("ann", "Ann", "there?")]);
    await vi.waitFor(() => { expect(onAllRead).toHaveBeenCalled(); });
    expect(saved).toContain("ann");
  });

  it("marks read what was looked at on another device (ADR-0409)", async () => {
    const onAllRead = vi.fn();
    const saved: string[] = [];
    const draftSync = { load: () => Promise.resolve(new Map()), save: () => undefined, loadSeen: () => Promise.resolve(new Map([[asConversationId("bob"), 0]])), saveSeen: (id: string) => { saved.push(id); } };
    window.history.replaceState(null, "", "/");
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations: [contact("bob", "Bob", "hello")], seenElsewhere: { bob: 1000 } });
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    const store = createProfileScopedState(createMemoryKeyValue());
    render(<ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} draftSync={draftSync} onAllRead={onAllRead} /></ProfileProvider>);
    await vi.waitFor(() => { expect(onAllRead).toHaveBeenCalled(); });
    expect(saved).toContain("bob");
  });

  it("keeps the notice while another chat is unread", async () => {
    const { saved, onAllRead } = await run([contact("ann", "Ann", "there?"), contact("bob", "Bob", "hello")]);
    await vi.waitFor(() => { expect(saved).toContain("ann"); });
    expect(saved).not.toContain("bob");
    expect(onAllRead).not.toHaveBeenCalled();
  });
});

describe("a chat this device has not shown before", () => {
  it("is unread when somebody wrote first while OM was closed, and read when you have written in it", async () => {
    const saved = new Map<string, number>();
    const draftSync = {
      load: () => Promise.resolve(new Map()), save: () => undefined,
      loadSeen: () => Promise.resolve(new Map()), saveSeen: (id: string, at: number) => { saved.set(id, at); },
    };
    window.history.replaceState(null, "", "/chats");
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations: [contact("bob", "Bob", "hi, I'm in"), contact("ann", "Ann", "hello")] });
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    await client.dispatch({ kind: "SendMessage", ctx: services.ctx, operationId: asOperationId("answer"), conversationId: asConversationId("ann"), draft: { text: "hi Ann" } });
    const store = createProfileScopedState(createMemoryKeyValue());
    render(<ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} draftSync={draftSync} /></ProfileProvider>);
    await vi.waitFor(() => { expect(saved.size).toBe(2); });
    expect(saved.get("bob")).toBe(0);
    expect(saved.get("ann")).toBe(1000);
  });
});

describe("a chat left open while OM is out of sight", () => {
  it("is not marked read until OM is back on screen", async () => {
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      const saved: string[] = [];
      const draftSync = {
        load: () => Promise.resolve(new Map()), save: () => undefined,
        loadSeen: () => Promise.resolve(new Map([[asConversationId("ann"), 0], [asConversationId("bob"), 0]])), saveSeen: (id: string) => { saved.push(id); },
      };
      await mount([contact("ann", "Ann", "are you there?"), contact("bob", "Bob")], [], undefined, undefined, "/chats#ann", undefined, undefined, { draftSync });
      await screen.findAllByText("are you there?");
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      expect(saved).toEqual([]);
      state.mockReturnValue("visible");
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await vi.waitFor(() => { expect(saved).toEqual(["ann"]); });
    } finally { state.mockRestore(); }
  });
});

describe("message requests (ADR-0360)", () => {
  const viaAddress = (id: string, displayName: string) => ({ ...introduction(id, displayName), viaAddress: true });

  it("keeps invite-link requests on top and collects address requests on their own page, where ignoring can be taken back", async () => {
    const user = userEvent.setup();
    await mount([], [introduction("one", "Sam"), viaAddress("two", "Maria"), viaAddress("three", "Ana")]);
    expect(await screen.findAllByRole("region", { name: "Message request" })).toHaveLength(1);
    expect(screen.queryByText("Maria")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Message requests (2)" }));
    expect(window.location.pathname).toBe("/requests");
    const cards = await screen.findAllByRole("region", { name: "Message request" });
    expect(cards).toHaveLength(2);
    expect(within(cards[0] as HTMLElement).getByText(/From your public address/i)).toBeTruthy();
    await user.click(within(cards[0] as HTMLElement).getByRole("button", { name: "Ignore for now" }));
    expect(screen.getAllByRole("region", { name: "Message request" })).toHaveLength(1);
    await user.click(screen.getByText("Ignored (1)"));
    await user.click(screen.getByRole("button", { name: "Show again" }));
    expect(screen.getAllByRole("region", { name: "Message request" })).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Back to chats" }));
    expect(await screen.findByRole("button", { name: "Message requests (2)" })).toBeTruthy();
  });

  it("blocks at once, with the way back where the card was and on the requests page (ADR-0362)", async () => {
    const user = userEvent.setup();
    await mount([], [introduction("one", "Sam")]);
    const block = async (): Promise<void> => {
      await user.click(within(await screen.findByRole("region", { name: "Message request" })).getByRole("button", { name: "Block" }));
    };
    await block();
    expect(await screen.findByText("Blocked Sam")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Message request" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("region", { name: "Message request" })).toBeTruthy();
    await block();
    await user.click(await screen.findByRole("button", { name: "Message requests" }));
    await user.click(screen.getByText("Blocked (1)"));
    await user.click(screen.getByRole("button", { name: "Unblock" }));
    await user.click(screen.getByRole("button", { name: "Back to chats" }));
    expect(await screen.findByRole("region", { name: "Message request" })).toBeTruthy();
  });
});

describe("name cues", () => {
  it("warns about exact and similar names among pending introductions before acceptance", async () => {
    await mount([], [introduction("one", "Sam"), introduction("two", "SAM"), introduction("three", "Maria"), introduction("four", lookalike), introduction("five", "Ana")]);
    const requests = await screen.findAllByRole("region", { name: "Message request" });
    expect(requests).toHaveLength(5);
    expect(screen.getAllByText(/people here are named Sam/i)).toHaveLength(2);
    expect(screen.getAllByText(/names that look similar to/i)).toHaveLength(2);
    expect(requests.every((r) => !within(r).getByRole<HTMLButtonElement>("button", { name: "Accept" }).disabled)).toBe(true);
    expect(requests[4]?.querySelector("[data-samename]")).toBeNull();
  });

  it("announces exact and similar names on local chat and message search results", async () => {
    await mount([contact("1", "Sam", "first message"), contact("2", "SAM"), contact("3", "Maria", "second message"), contact("4", lookalike), contact("5", "Sam", "third message", "Annie")]);
    await screen.findByRole("option", { name: /Annie/ });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Omnibar/ }));
    const box = screen.getByRole("combobox", { name: "Omnibar" });
    await user.type(box, "sam");
    const results = within(screen.getByRole("listbox", { name: "Results" }));
    expect(results.getAllByRole("option", { name: /Same name as another contact/i })).toHaveLength(2);
    await user.clear(box);
    await user.type(box, "message");
    expect(results.getByRole("option", { name: /first message.*same name as another contact/i })).toBeTruthy();
    expect(results.getByRole("option", { name: /second message.*similar to another contact/i })).toBeTruthy();
    expect(results.getByRole("option", { name: /third message/ }).textContent).not.toMatch(/another contact/i);
    const a11y = await axe.run(screen.getByRole("dialog", { name: "Omnibar" }), { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(a11y.violations).toEqual([]);
  });
});

describe("first run", () => {
  it("offers finding someone by address on the empty first screen (ADR-0290)", async () => {
    await mount([], [], bare());
    expect(await screen.findByText("Find someone by their address")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Their address" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Look up" })).toBeTruthy();
  });
});

describe("Settings pages from the engineering entry only (ADR-0299)", () => {
  const view = { pluginId: "p", name: "Note tools", publisher: "Example Studio", installation: null, releaseReview: null, send: null, outcome: null };
  const plugins: PluginsService = { state: () => Promise.resolve(view), change: () => Promise.resolve(view) };
  // Settings lays out by width; a wide window shows the menu and the page side by side.
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: /min-width/.test(q), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps Advanced (diagnostics, Edit all settings) without plugins, and shows no plugin settings there then", async () => {
    await mount([], [], undefined, undefined, "/settings");
    expect(await screen.findByRole("navigation", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Advanced/ })).toBeTruthy();
    cleanup();
    await mount([], [], undefined, undefined, "/settings/plugins");
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/settings/advanced"); });
    expect(await screen.findByRole("heading", { name: "Diagnostics" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Plugin settings" })).toBeNull();
  });

  it("puts Plugins under Advanced, and the old plugins address opens it there", async () => {
    await mount([], [], undefined, plugins, "/settings");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Advanced/ }));
    expect(await screen.findByRole("heading", { name: "Plugin settings" })).toBeTruthy();
    expect(await screen.findByText("Note tools")).toBeTruthy();
    expect(window.location.pathname).toBe("/settings/advanced");
    cleanup();
    await mount([], [], undefined, plugins, "/settings/plugins");
    expect(await screen.findByRole("heading", { name: "Plugin settings" })).toBeTruthy();
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/settings/advanced"); });
  });

  it("shows Import and export under Chats and storage only with a history service", async () => {
    const portability: PortabilityService = {
      state: () => Promise.resolve({ formats: { archive: "unsupported", readable: "unsupported" }, import: "unsupported" }),
      exportHistory: () => Promise.resolve({ status: "cancelled" }),
      chooseImportSource: () => Promise.resolve({ status: "cancelled" }),
      importHistory: () => Promise.resolve({ status: "cancelled" }),
    };
    await mount([], [], undefined, undefined, "/settings/storage/more");
    expect(await screen.findByRole("heading", { name: "Space used" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Import and export" })).toBeNull();
    cleanup();
    await mount([], [], undefined, undefined, "/settings", portability);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Chats and storage/ }));
    await user.click(await screen.findByRole("button", { name: "Import, export and space" }));
    expect(window.location.pathname).toBe("/settings/storage/more");
    expect(await screen.findByRole("heading", { name: "Import and export" })).toBeTruthy();
  });

  it("shows Appearance only when the app supplies display settings, and the old display address opens it", async () => {
    await mount([], [], undefined, undefined, "/settings");
    expect(await screen.findByRole("navigation", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Appearance/ })).toBeNull();
    cleanup();
    await mount([], [], undefined, undefined, "/settings/display");
    await vi.waitFor(() => { expect(window.location.pathname).not.toBe("/settings/display"); });
    expect(screen.queryByRole("heading", { name: "Appearance", level: 1 })).toBeNull();
    cleanup();
    await mount([], [], undefined, undefined, "/settings", undefined, { value: DEFAULT_DISPLAY, set: vi.fn() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Appearance/ }));
    expect(await screen.findByRole("heading", { name: "Appearance", level: 1 })).toBeTruthy();
    cleanup();
    await mount([], [], undefined, undefined, "/settings/display", undefined, { value: DEFAULT_DISPLAY, set: vi.fn() });
    expect(await screen.findByRole("heading", { name: "Appearance", level: 1 })).toBeTruthy();
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/settings/appearance"); });
  });
});

describe("Settings structure (ADR-UIUX-0019)", () => {
  const display: DisplayServices = { value: DEFAULT_DISPLAY, set: vi.fn() };
  const extra = { onAddProfile: vi.fn(), onIdentityClosed: () => Promise.resolve() };
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: /min-width/.test(q), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("opens on the profile card, then the main-list rows in order, with no Delete or Add identity on the list", async () => {
    await mount([], [], undefined, undefined, "/settings", undefined, display, extra);
    const nav = await screen.findByRole("navigation", { name: "Settings" });
    const rows = within(nav).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.querySelector(".om-menu__title")?.textContent ?? "");
    expect(rows[0]).toBe("Me No OM address yet, open your profile");
    expect(rows.slice(1)).toEqual(["Privacy and safety", "Chats and storage", "Devices", "Appearance", "Help and about", "Advanced"]);
    expect(within(nav).queryByRole("button", { name: /Delete/ })).toBeNull();
    expect(within(nav).queryByRole("button", { name: /Add identity|Add another profile/ })).toBeNull();
  });

  it("keeps Add another profile and, at the bottom, Delete this profile on the Profile page; the old delete address opens it", async () => {
    await mount([], [], undefined, undefined, "/settings", undefined, display, extra);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Me No OM address yet, open your profile" }));
    expect(window.location.pathname).toBe("/settings/profile");
    expect(await screen.findByRole("heading", { name: "Profile", level: 1 })).toBeTruthy();
    const sections = (): (string | null)[] => [...document.querySelectorAll("[data-settings-section]")].map((e) => e.getAttribute("data-settings-section"));
    expect(sections()).toEqual(["addProfile"]);
    await user.click(screen.getByRole("button", { name: /Add another profile/ }));
    expect(extra.onAddProfile).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete this profile" }));
    expect(window.location.pathname).toBe("/settings/profile/more");
    await vi.waitFor(() => { expect(sections()).toEqual(["delete"]); });
    cleanup();
    await mount([], [], undefined, undefined, "/settings/delete", undefined, display, extra);
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/settings/profile/more"); });
    expect(document.querySelector("[data-settings-section=delete]")).not.toBeNull();
  });

  it("finds every page by its new name and by the old names", async () => {
    // A phone: only there does Settings have its own search box (a wide window uses the top bar's).
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
    await mount([], [], undefined, undefined, "/settings", undefined, display, extra);
    const user = userEvent.setup();
    const box = await screen.findByRole("searchbox", { name: "Search settings" });
    const nav = screen.getByRole("navigation", { name: "Settings" });
    const finds = async (query: string, row: string): Promise<void> => {
      await user.clear(box);
      await user.type(box, query);
      expect(within(nav).getAllByRole("button").map((b) => b.querySelector(".om-menu__title")?.textContent), query).toContain(row);
    };
    for (const [query, row] of [
      ["privacy", "Privacy and safety"], ["lock", "Privacy and safety"], ["recovery", "Privacy and safety"], ["protection", "Privacy and safety"], ["safety code", "Privacy and safety"],
      ["devices", "Devices"], ["appearance", "Appearance"], ["display", "Appearance"], ["dark", "Appearance"],
      ["help", "Help and about"], ["feedback", "Help and about"], ["delete", "Profile"], ["add identity", "Profile"], ["profile", "Profile"],
    ] as const) await finds(query, row);
    await user.clear(box);
    await user.type(box, "zzzz");
    expect(screen.getByRole("status").textContent).toMatch(/Nothing matches/);
  });

  it("registers every setting and section it renders, on the page it is rendered on", async () => {
    const view = { pluginId: "p", name: "Note tools", publisher: "Example Studio", installation: null, releaseReview: null, send: null, outcome: null };
    const plugins: PluginsService = { state: () => Promise.resolve(view), change: () => Promise.resolve(view) };
    const portability: PortabilityService = {
      state: () => Promise.resolve({ formats: { archive: "unsupported", readable: "unsupported" }, import: "unsupported" }),
      exportHistory: () => Promise.resolve({ status: "cancelled" }), chooseImportSource: () => Promise.resolve({ status: "cancelled" }), importHistory: () => Promise.resolve({ status: "cancelled" }),
    };
    const seen = new Set<string>();
    for (const address of ["profile", "profile/more", "privacy", "privacy/more", "storage", "storage/more", "devices", "appearance", "appearance/more", "help", "help/more", "advanced"]) {
      const page = address.split("/")[0] ?? address;
      await mount([], [], undefined, plugins, `/settings/${address}`, portability, display, extra);
      await vi.waitFor(() => { expect(document.querySelector(`[data-settings-page="${page}"]`)).not.toBeNull(); });
      await new Promise((r) => setTimeout(r, 50));
      for (const el of document.querySelectorAll("[data-settings-section]")) {
        const section = el.getAttribute("data-settings-section") ?? "";
        expect(SECTION_PAGE[section as keyof typeof SECTION_PAGE], `section ${section}`).toBe(page);
      }
      for (const el of document.querySelectorAll("[data-setting]")) {
        const key = el.getAttribute("data-setting") ?? "";
        const entry = settingEntry(key);
        expect(entry, `rendered but not registered: ${key}`).toBeDefined();
        const section = el.closest("[data-settings-section]")?.getAttribute("data-settings-section");
        if (section !== undefined && section !== null) expect(entry?.section, key).toBe(section);
        seen.add(key);
      }
      cleanup();
    }
    expect([...seen].sort()).toEqual(expect.arrayContaining(["advanced.plugins", "appearance.theme", "devices.linked", "help.report", "privacy.linkPreviews", "privacy.protectionLevel", "privacy.recoveryKey", "profile.addProfile", "profile.delete", "storage.importExport"]));
  });
});

describe("tiers on each page (ADR-UIUX-0019, job 2)", () => {
  const extra = { onAddProfile: vi.fn(), onIdentityClosed: () => Promise.resolve() };
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: /min-width/.test(q), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("shows Tier 1 on a page and Tier 2 on the second screen its named row opens (ADR-UIUX-0024)", async () => {
    const display: DisplayServices = { value: DEFAULT_DISPLAY, set: vi.fn() };
    await mount([], [], undefined, undefined, "/settings/appearance", undefined, display, extra);
    await vi.waitFor(() => { expect(document.querySelector("[data-settings-page=appearance]")).not.toBeNull(); });
    const tiers = (tier: number): void => {
      for (const el of document.querySelectorAll("[data-settings-pass] [data-setting]")) {
        const entry = settingEntry(el.getAttribute("data-setting") ?? "");
        expect(entry?.tier, entry?.key).toBe(tier);
      }
    };
    tiers(1);
    expect(document.querySelector("[data-setting='appearance.theme']")).not.toBeNull();
    expect(document.querySelector("[data-setting='appearance.density']")).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Tabs, spacing, motion and wallpaper" }));
    expect(window.location.pathname).toBe("/settings/appearance/more");
    expect(await screen.findByRole("heading", { name: "Tabs, spacing, motion and wallpaper", level: 1 })).toBeTruthy();
    tiers(2);
    expect(document.querySelector("[data-setting='appearance.density']")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Back to Appearance" })).toBeTruthy();
  });

  it("goes back to the page from a second screen with nothing on it", async () => {
    await mount([], [], undefined, undefined, "/settings/devices/more", undefined, undefined, extra);
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/settings/devices"); });
  });

  it("opens one setting from Ctrl/Cmd+K, on the second screen when it lives there", async () => {
    const display: DisplayServices = { value: DEFAULT_DISPLAY, set: vi.fn() };
    await mount([contact("1", "Sam")], [], undefined, undefined, "/", undefined, display, extra);
    await screen.findByRole("option", { name: /Sam/ });
    const user = userEvent.setup();
    await user.keyboard("{Control>}k{/Control}");
    const box = await screen.findByRole("combobox", { name: "Omnibar" });
    await user.type(box, "spacing");
    await user.click(within(screen.getByRole("listbox", { name: "Results" })).getByRole("option", { name: /Spacing/ }));
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/settings/appearance/more"); });
    await vi.waitFor(() => { expect(document.querySelector("[data-settings-pass=more] [data-setting='appearance.density']")).not.toBeNull(); });
  });

  it("lists every offered setting in Edit all settings, resets a look choice, and sends the rest to its page", async () => {
    const set = vi.fn();
    const display: DisplayServices = { value: { ...DEFAULT_DISPLAY, appearance: "dark" }, set };
    await mount([], [], undefined, undefined, "/settings/advanced", undefined, display, extra);
    await screen.findAllByRole("region", { name: "Edit all settings" });
    await userEvent.click(screen.getByRole("button", { name: "I understand, show them" }));
    const editor = document.querySelector<HTMLElement>(".om-raw") ?? document.body;
    expect(within(editor).getByRole("note").textContent).toMatch(/only if you know what it does/);
    const keys = [...editor.querySelectorAll("[data-raw-key]")].map((e) => e.getAttribute("data-raw-key"));
    expect(keys).toEqual(expect.arrayContaining(["appearance.theme", "privacy.protectionLevel", "profile.delete", "advanced.editAll"]));
    expect(keys).not.toContain("advanced.plugins"); // this host offers no plugins
    const theme = editor.querySelector("[data-raw-key='appearance.theme']") as HTMLElement;
    const user = userEvent.setup();
    await user.click(within(theme).getByRole("button", { name: "Reset to default" }));
    expect(set).toHaveBeenCalledWith({ ...DEFAULT_DISPLAY, appearance: "auto" });
    await user.type(within(editor).getByRole("searchbox", { name: "Search all settings" }), "protection");
    const level = editor.querySelector("[data-raw-key='privacy.protectionLevel']") as HTMLElement;
    expect(within(level).queryByRole("button", { name: "Reset to default" })).toBeNull();
    await user.click(within(level).getByRole("button", { name: "Open its page" }));
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/settings/privacy"); });
  });

  it("shows diagnostics on the screen with no names or addresses in them", async () => {
    await mount([], [], undefined, undefined, "/settings/advanced", undefined, undefined, extra);
    const block = await screen.findByLabelText("Diagnostics", { selector: "pre" });
    expect(block.textContent).toMatch(/^Version: /);
    expect(block.textContent).not.toMatch(/Me\b|@|https?:/);
  });
});

describe("archive (ADR-0316)", () => {
  it("lists archived chats apart, brings back a chat with a newer message, and archives from the contact sheet", async () => {
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations: [contact("bob", "Bob"), contact("ann", "Ann", "hello"), contact("cy", "Cy")] });
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    const saved: [string, number | null][] = [];
    const draftSync = {
      load: () => Promise.resolve(new Map()), save: () => undefined, loadSeen: () => Promise.resolve(new Map()), saveSeen: () => undefined,
      // Bob was archived with no messages; Ann was archived before her latest message.
      loadArchived: () => Promise.resolve(new Map([[asConversationId("bob"), -1], [asConversationId("ann"), -1]])),
      saveArchived: (id: string, mark: number | null) => { saved.push([id, mark]); },
    };
    const store = createProfileScopedState(createMemoryKeyValue());
    window.history.replaceState(null, "", "/");
    render(<ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} draftSync={draftSync} /></ProfileProvider>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Archived (1)" }));
    const archivedList = screen.getByRole("listbox", { name: "Archived chats" });
    expect(within(archivedList).getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("Bob")]);
    expect(saved).toEqual([["ann", null]]); // a newer message brought Ann back
    await user.click(screen.getByRole("button", { name: "Back to chats" }));
    const chats = screen.getByRole("listbox", { name: "Conversations" });
    expect(within(chats).queryByRole("option", { name: /Bob/ })).toBeNull();
    expect(within(chats).getByRole("option", { name: /Ann/ })).toBeTruthy();
  });
});

describe("pin and mark unread (ADR-0384)", () => {
  it("shows the stored marks, clears unread when the chat is opened, and pins from the row menu", async () => {
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations: [contact("ann", "Ann"), contact("bob", "Bob")] });
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    const saved: string[] = [];
    const draftSync = {
      load: () => Promise.resolve(new Map()), save: () => undefined,
      loadPinned: () => Promise.resolve(new Set([asConversationId("bob")])), savePinned: (id: string, on: boolean) => { saved.push(`pin ${id} ${String(on)}`); },
      loadUnread: () => Promise.resolve(new Set([asConversationId("bob")])), saveUnread: (id: string, on: boolean) => { saved.push(`unread ${id} ${String(on)}`); },
    };
    const store = createProfileScopedState(createMemoryKeyValue());
    window.history.replaceState(null, "", "/");
    render(<ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} draftSync={draftSync} /></ProfileProvider>);
    const user = userEvent.setup();
    const bob = await screen.findByRole("option", { name: /Bob.*Marked as unread/ });
    const chats = screen.getByRole("listbox", { name: "Conversations" });
    expect(within(chats).getAllByRole("option")[0]).toBe(bob);
    fireEvent.contextMenu(within(chats).getByRole("option", { name: /Ann/ }));
    await user.click(within(screen.getByRole("dialog", { name: "Ann" })).getByRole("button", { name: "Pin" }));
    expect(saved).toEqual(["pin ann true"]);
    await user.click(within(chats).getByRole("option", { name: /Bob/ }));
    await vi.waitFor(() => { expect(screen.queryByText("Marked as unread")).toBeNull(); });
    expect(saved).toContain("unread bob false");
  });
});

describe("folders (ADR-0386)", () => {
  it("shows nothing until a folder is made, then switches the chat list", async () => {
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations: [contact("ann", "Ann"), contact("bob", "Bob")] });
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    const saved: string[] = [];
    const draftSync = {
      load: () => Promise.resolve(new Map()), save: () => undefined,
      loadPinned: () => Promise.resolve(new Set<never>()), savePinned: () => undefined,
      loadUnread: () => Promise.resolve(new Set<never>()), saveUnread: () => undefined,
      loadFolders: () => Promise.resolve([]), saveFolders: (folders: readonly { name: string; chats: readonly string[] }[]) => { saved.push(folders.map((f) => `${f.name}:${f.chats.join()}`).join()); },
    };
    const store = createProfileScopedState(createMemoryKeyValue());
    window.history.replaceState(null, "", "/");
    render(<ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} draftSync={draftSync} /></ProfileProvider>);
    const user = userEvent.setup();
    const ann = await screen.findByRole("option", { name: /Ann/ });
    expect(screen.queryByRole("group", { name: "Folders" })).toBeNull();
    fireEvent.contextMenu(ann);
    await user.click(within(screen.getByRole("dialog", { name: "Ann" })).getByRole("button", { name: "Folders" }));
    const sheet = screen.getByRole("dialog", { name: "Folders for Ann" });
    await user.type(within(sheet).getByRole("textbox", { name: "New folder name" }), "Work{Enter}");
    expect(saved).toEqual(["Work:ann"]);
    await user.keyboard("{Escape}");
    await user.click(within(screen.getByRole("group", { name: "Folders" })).getByRole("button", { name: "Work" }));
    const chats = screen.getByRole("listbox", { name: "Conversations" });
    expect(within(chats).getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("Ann")]);
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(within(screen.getByRole("listbox", { name: "Conversations" })).getAllByRole("option")).toHaveLength(2);
  });
});

describe("starred messages (ADR-0385)", () => {
  it("lists a stored star and opens the chat it is in", async () => {
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations: [contact("bob", "Bob", "see you at six")] });
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    const view = await client.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: asConversationId("bob") });
    const draftSync = {
      load: () => Promise.resolve(new Map()), save: () => undefined,
      loadStarred: () => Promise.resolve(new Set([`bob\n${String(view.timeline[0]?.messageId)}`])), saveStarred: () => undefined,
    };
    const store = createProfileScopedState(createMemoryKeyValue());
    window.history.replaceState(null, "", "/");
    render(<ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} draftSync={draftSync} /></ProfileProvider>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Starred messages" }));
    await user.click(await screen.findByRole("button", { name: /Bob.*see you at six/ }));
    expect(await screen.findByRole("log", { name: "Messages" })).toBeTruthy();
  });
});

describe("a message found by search", () => {
  it("is shown again when the same result is chosen a second time in the open chat", async () => {
    await mount([contact("bob", "Bob", "see you at six")]);
    const user = userEvent.setup();
    const shown = vi.fn();
    const real = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Element.prototype.scrollIntoView = function scroll(this: Element) { if (this.id.startsWith("om-msg-")) shown(); };
    try {
      const find = async (): Promise<void> => {
        await user.keyboard("{Control>}k{/Control}");
        await user.type(await screen.findByRole("combobox", { name: "Omnibar" }), "six");
        await user.click(await within(await screen.findByRole("listbox", { name: "Results" })).findByRole("option", { name: /see you at six/ }));
      };
      await screen.findByRole("option", { name: /Bob/ });
      await find();
      await vi.waitFor(() => { expect(shown).toHaveBeenCalledTimes(1); });
      await find();
      await vi.waitFor(() => { expect(shown).toHaveBeenCalledTimes(2); });
    } finally {
      if (real === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView"); else Object.defineProperty(Element.prototype, "scrollIntoView", real);
    }
  });
});

describe("sharing into OM (ADR-0364)", () => {
  it("asks for a chat, fills that chat's composer and sends nothing", async () => {
    const user = userEvent.setup();
    const file = { name: "note.txt", size: 2, mimeType: "text/plain", bytes: () => Promise.resolve(new Uint8Array([1, 2])) };
    const shareStore = createShareStore({ take: () => Promise.resolve({ text: "look at this", files: [file], skipped: 0 }), subscribe: () => () => undefined });
    await mount([contact("bob", "Bob", "hello")], [], undefined, undefined, "/chats#bob", undefined, undefined, { shareStore });
    expect(await screen.findByRole("heading", { name: "Choose a chat to share to" })).toBeTruthy();
    // The chat that happened to be open is not taken as the choice.
    expect(window.location.pathname).toBe("/");
    await user.click(within(screen.getByRole("listbox", { name: "Conversations" })).getByRole("option", { name: /Bob/ }));
    expect((await screen.findByRole<HTMLTextAreaElement>("textbox")).value).toBe("look at this");
    expect(await screen.findByText("note.txt")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Choose a chat to share to" })).toBeNull();
    expect(screen.getAllByText("hello").length).toBeGreaterThan(0);
  });
});

describe("the New chat shortcut", () => {
  it("opens the new-chat sheet once and tidies the address", async () => {
    await mount([contact("bob", "Bob", "hello")], [], bare(), undefined, "/?new=chat");
    expect(await screen.findByRole("dialog", { name: "New conversation" })).toBeTruthy();
    expect(window.location.search).toBe("");
  });
});

describe("settings pages for a screen reader", () => {
  const rules = { "color-contrast": { enabled: false }, region: { enabled: false } };
  it.each(["/", "/settings", "/settings/profile", "/settings/privacy", "/settings/notifications", "/settings/devices", "/settings/recovery", "/settings/protection", "/settings/display", "/settings/storage", "/settings/backup", "/settings/advanced", "/settings/help", "/settings/about", "/settings/appearance", "/settings/beacon", "/settings/delivery", "/settings/lock", "/settings/alerts"])("%s passes the checker", async (path) => {
    await mount([contact("a", "Sam")], [], undefined, undefined, path);
    await new Promise((r) => setTimeout(r, 100));
    const found = (await axe.run(document.body, { rules })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(" | ")}`);
    expect(found).toEqual([]);
    // The checker only warns on some skips, and only for what it can see: walk every heading, the folded "More" included.
    document.querySelectorAll("details").forEach((d) => { d.open = true; });
    let level = 0;
    for (const h of document.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
      const at = Number(h.tagName[1]);
      expect(`${String(at - level > 1)} ${h.textContent}`).toBe(`false ${h.textContent}`);
      level = at;
    }
  });
});

describe("typed words stay in the message box", () => {
  it("keeps focus and text while the chat list changes, and keeps the text when the box is taken away and put back", async () => {
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations: [contact("bob", "Bob"), contact("ann", "Ann")] });
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    const store = createProfileScopedState(createMemoryKeyValue());
    window.history.replaceState(null, "", "/");
    render(<ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} /></ProfileProvider>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("option", { name: /Bob/ }));
    const box = await screen.findByRole("textbox");
    await user.type(box, "half a sentence");
    await act(async () => { await client.dispatch({ kind: "SetContactNickname", ctx: services.ctx, operationId: asOperationId("nick"), conversationId: asConversationId("ann"), nickname: "Annie" }); });
    expect(document.activeElement).toBe(box);
    expect((box as HTMLTextAreaElement).value).toBe("half a sentence");
    act(() => { window.history.pushState(null, "", "/settings"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(box.isConnected).toBe(false);
    act(() => { window.history.replaceState(null, "", "/chats#bob"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect((await screen.findByRole<HTMLTextAreaElement>("textbox")).value).toBe("half a sentence");
  });
});

describe("what was typed and picked in New group stays", () => {
  async function newGroup() {
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations: [contact("bob", "Bob"), contact("ann", "Ann")] });
    const query = client.query.bind(client);
    const reads = { fail: false };
    client.query = ((q) => (reads.fail && q.kind === "GetConversationList" ? Promise.reject(new Error("busy")) : query(q)));
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    const store = createProfileScopedState(createMemoryKeyValue());
    window.history.replaceState(null, "", "/");
    render(<ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} /></ProfileProvider>);
    const user = userEvent.setup();
    const open = async (): Promise<HTMLElement> => {
      await user.click(await screen.findByRole("button", { name: "New group" }));
      return screen.findByRole("dialog", { name: "New group" });
    };
    const sheet = await open();
    await user.type(within(sheet).getByRole("textbox", { name: /Group name/ }), "Trio");
    await user.click(within(sheet).getByRole("checkbox", { name: /Bob/ }));
    return { client, services, reads, user, open, sheet };
  }
  const values = (sheet: HTMLElement) => ({
    name: within(sheet).getByRole<HTMLInputElement>("textbox", { name: /Group name/ }).value,
    bob: within(sheet).getByRole<HTMLInputElement>("checkbox", { name: /Bob/ }).checked,
  });

  it("keeps the form in place when a re-read of the chat list fails", async () => {
    const { client, services, reads, sheet } = await newGroup();
    const box = within(sheet).getByRole("textbox", { name: /Group name/ });
    reads.fail = true;
    await act(async () => { await client.dispatch({ kind: "SetContactNickname", ctx: services.ctx, operationId: asOperationId("nick"), conversationId: asConversationId("ann"), nickname: "Annie" }); });
    expect(box.isConnected).toBe(true);
    expect(values(sheet)).toEqual({ name: "Trio", bob: true });
  });

  it("gives them back when the form is drawn again, and forgets them once the sheet is closed", async () => {
    const { user, open, sheet } = await newGroup();
    act(() => { window.history.pushState(null, "", "/settings"); window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(sheet.isConnected).toBe(false);
    act(() => { window.history.replaceState(null, "", "/"); window.dispatchEvent(new PopStateEvent("popstate")); });
    const again = await screen.findByRole("dialog", { name: "New group" });
    expect(values(again)).toEqual({ name: "Trio", bob: true });
    await user.click(within(again).getByRole("button", { name: "Close" }));
    expect(values(await open())).toEqual({ name: "", bob: false });
  });
});

describe("tabs: Calls, People and Files (ADR-0159, ADR-0432)", () => {
  function WithDisplay({ start, children }: { readonly start: DisplayServices["value"]; readonly children: ReactNode }) {
    const [value, set] = useState(start);
    return <DisplayContext.Provider value={{ value, set }}>{children}</DisplayContext.Provider>;
  }
  const run = (tabs: DisplayServices["value"]["tabs"], path = "/") => {
    window.history.replaceState(null, "", path);
    const profileId = asProfileId("me");
    const client = createHarness({ env: {}, clock: () => 1000 });
    client.seedProfile({ profileId, label: "Me", conversations: [contact("zoe", "Zoe", "see you"), contact("ann", "Ann", "hello")] });
    const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
    const store = createProfileScopedState(createMemoryKeyValue());
    render(<WithDisplay start={{ ...DEFAULT_DISPLAY, tabs }}><ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} /></ProfileProvider></WithDisplay>);
    return userEvent.setup();
  };

  it("shows People and Files after Chats until the person changes them", async () => {
    run(DEFAULT_DISPLAY.tabs);
    const bar = await screen.findByRole("tablist");
    // Calls is there too wherever the build makes calls; this Shell has no call driver.
    expect(within(bar).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Chats", "People", "Files"]);
  });

  it("has no tab bar once every tab is taken off", async () => {
    run([]);
    await screen.findByRole("heading", { name: "Chats", level: 1 });
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("shows the chosen tabs after Chats in the chosen order, and People opens a chat and comes back", async () => {
    const user = run(["files", "people"]);
    const bar = await screen.findByRole("tablist");
    expect(within(bar).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Chats", "Files", "People"]);
    await user.click(within(bar).getByRole("tab", { name: "People" }));
    expect(window.location.pathname).toBe("/people");
    expect(await screen.findByRole("heading", { name: "People", level: 1 })).toBeTruthy();
    const rows = await screen.findAllByRole("button", { name: /^(Ann|Zoe)$/ });
    expect(rows.map((r) => r.querySelector("bdi")?.textContent)).toEqual(["Ann", "Zoe"]);
    await user.click(within(screen.getByRole("tablist")).getByRole("tab", { name: "Files" }));
    expect(await screen.findByText(/No files yet/)).toBeTruthy();
    await user.click(within(screen.getByRole("tablist")).getByRole("tab", { name: "Chats" }));
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/"); });
  });

  it("reaches a destination that is not a tab by its address, with a way back to Chats", async () => {
    const user = run([], "/people");
    expect(await screen.findByRole("heading", { name: "People", level: 1 })).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back to chats" }));
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/"); });
  });

  it("offers no Calls where this build makes no calls", async () => {
    run(["calls"], "/calls");
    await vi.waitFor(() => { expect(window.location.pathname).toBe("/"); });
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("adds, orders and removes tabs in Appearance", async () => {
    const user = run([], "/settings/appearance/more");
    await user.click(await screen.findByRole("checkbox", { name: "People" }));
    await user.click(screen.getByRole("checkbox", { name: "Files" }));
    await user.click(screen.getByRole("button", { name: "Move Files earlier" }));
    const boxes = () => screen.getAllByRole("checkbox").map((b) => b.closest("label")?.textContent);
    expect(boxes().slice(0, 2)).toEqual(["Files", "People"]);
    await user.click(screen.getByRole("checkbox", { name: "Files" }));
    expect(screen.queryByRole("button", { name: /^Move / })).toBeNull();
  });
});
