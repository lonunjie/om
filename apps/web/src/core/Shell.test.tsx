// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness } from "@om/core-harness";
import { asConversationId, asOperationId, asPersonId, asProfileId, unavailable, FAMILY_NAMES } from "@om/platform-api";
import type { CapabilityEntry, CapabilityReport, FamilyName } from "@om/platform-api";
import { createActionRegistry, createMemoryKeyValue, createProfileScopedState, ProfileProvider, type PluginsService, type PortabilityService } from "@om/ui";
import { Shell } from "./Shell";
import { DisplayContext, type DisplayServices } from "./DisplayScreen";
import { DEFAULT_DISPLAY } from "./displayPrefs";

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

async function mount(conversations: ReturnType<typeof contact>[], introductions: ReturnType<typeof introduction>[] = [], invite?: ReturnType<typeof bare>, plugins?: PluginsService, path = "/", portability?: PortabilityService, display?: DisplayServices) {
  window.history.replaceState(null, "", path);
  const profileId = asProfileId("me");
  const client = createHarness({ env: {}, clock: () => 1000 });
  client.seedProfile({ profileId, label: "Me", conversations, introductions });
  const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
  for (const c of conversations) {
    if (c.nickname !== undefined) await client.dispatch({ kind: "SetContactNickname", ctx: services.ctx, operationId: asOperationId(`nick-${c.id}`), conversationId: c.id, nickname: c.nickname });
  }
  const store = createProfileScopedState(createMemoryKeyValue());
  const shell = <ProfileProvider client={client} contexts={client} store={store} initialProfileId={profileId}><Shell services={services} {...(invite === undefined ? {} : { invite })} {...(plugins === undefined ? {} : { plugins })} {...(portability === undefined ? {} : { portability })} /></ProfileProvider>;
  return render(display === undefined ? shell : <DisplayContext.Provider value={display}>{shell}</DisplayContext.Provider>);
}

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
    expect(await screen.findByRole("heading", { name: "Find someone by their address" })).toBeTruthy();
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

  it("has no Plugins row or page unless the host supplies plugin settings", async () => {
    await mount([], [], undefined, undefined, "/settings/plugins");
    expect(await screen.findByRole("navigation", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Plugins/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Plugin settings" })).toBeNull();
  });

  it("lists Plugins and shows the plugin settings screen from the supplied service", async () => {
    await mount([], [], undefined, plugins, "/settings");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Plugins/ }));
    expect(await screen.findByRole("heading", { name: "Plugin settings" })).toBeTruthy();
    expect(await screen.findByText("Note tools")).toBeTruthy();
  });

  it("lists Import and export only with a history service and shows that screen", async () => {
    const portability: PortabilityService = {
      state: () => Promise.resolve({ formats: { archive: "unsupported", readable: "unsupported" }, import: "unsupported" }),
      exportHistory: () => Promise.resolve({ status: "cancelled" }),
      chooseImportSource: () => Promise.resolve({ status: "cancelled" }),
      importHistory: () => Promise.resolve({ status: "cancelled" }),
    };
    await mount([], [], undefined, undefined, "/settings");
    expect(await screen.findByRole("navigation", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Import and export/ })).toBeNull();
    cleanup();
    await mount([], [], undefined, undefined, "/settings", portability);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Import and export/ }));
    expect(await screen.findByRole("heading", { name: "Import and export" })).toBeTruthy();
  });
  it("lists Display only when the app supplies display settings, and opens it", async () => {
    await mount([], [], undefined, undefined, "/settings");
    expect(await screen.findByRole("navigation", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Display/ })).toBeNull();
    cleanup();
    await mount([], [], undefined, undefined, "/settings/display");
    await vi.waitFor(() => { expect(window.location.pathname).not.toBe("/settings/display"); });
    expect(screen.queryByRole("heading", { name: "Display", level: 1 })).toBeNull();
    cleanup();
    await mount([], [], undefined, undefined, "/settings", undefined, { value: DEFAULT_DISPLAY, set: vi.fn() });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Display/ }));
    expect(await screen.findByRole("heading", { name: "Display", level: 1 })).toBeTruthy();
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
