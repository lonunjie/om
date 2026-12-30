// @vitest-environment jsdom
// The channel screens in the shell at phone size (no wide layout, no hover), over the in-memory channel store.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness } from "@om/core-harness";
import { asProfileId, available, unavailable, FAMILY_NAMES } from "@om/platform-api";
import type { CapabilityEntry, CapabilityReport, FamilyName } from "@om/platform-api";
import { createActionRegistry, createMemoryKeyValue, createProfileScopedState, ProfileProvider } from "@om/ui";
import { onboardingCopy } from "../copy/en";
import { Shell } from "../core/Shell";
import { channelRowId, useChannelSurface, type ChannelGroup } from "./screens";
import { createFakeChannelStore, fakeChannel, type FakeChannelStore } from "./fake";
import { captureChannelFromAddress, setPendingChannel } from "./pendingChannel";
import { webPosterLink } from "./link";

const scanned = vi.hoisted(() => ({ text: "" }));
vi.mock("@om/web-platform", async (original) => ({ ...(await original<Record<string, unknown>>()), scanLoop: () => Promise.resolve(scanned.text) }));

const phone = (query: string) => ({ matches: query === "(hover: none)", media: query, addEventListener: () => undefined, removeEventListener: () => undefined });
beforeEach(() => { vi.stubGlobal("matchMedia", phone); });
afterEach(() => { cleanup(); setPendingChannel(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); Reflect.deleteProperty(navigator, "mediaDevices"); });

function platform(): NonNullable<Parameters<typeof Shell>[0]["invite"]> {
  const families = Object.fromEntries(FAMILY_NAMES.map((f) => [f, { state: "unavailable" }])) as Record<FamilyName, CapabilityEntry>;
  const report: CapabilityReport = { families, backgroundPush: "none", localDiscovery: "manual_known_endpoint", localContacts: "unavailable", callSystemIntegration: false };
  return { platform: { capabilities: () => report, share: () => unavailable<never>(), camera: () => unavailable<never>(), clipboard: () => unavailable<never>() }, renderQr: (payload) => <span data-testid="qr">{payload}</span> };
}

function camera(): ReturnType<typeof platform> {
  const base = platform();
  const granted = available({ requestAccess: () => Promise.resolve("granted" as const) });
  return { ...base, platform: { ...base.platform, camera: () => granted } };
}

function mount(channels: FakeChannelStore, path = "/", invite = platform()) {
  window.history.replaceState(null, "", path);
  const profileId = asProfileId("me");
  const client = createHarness({ env: {}, clock: () => 1000 });
  client.seedProfile({ profileId, label: "Me", conversations: [], introductions: [] });
  const services = { client, registry: createActionRegistry(), ctx: client.contextFor(profileId) };
  const state = createProfileScopedState(createMemoryKeyValue());
  return render(<ProfileProvider client={client} contexts={client} store={state} initialProfileId={profileId}><Shell services={services} invite={invite} channels={channels} /></ProfileProvider>);
}

/** "New channel" and "Open a channel link" live in the New conversation sheet, reached here through search. */
async function newConversation(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
  await user.keyboard("{Control>}k{/Control}");
  await user.click(await screen.findByRole("option", { name: /Invite someone to chat/ }));
  await user.click(within(await screen.findByRole("dialog", { name: "New conversation" })).getByRole("button", { name }));
}

const post = (n: number, text: string, mine = true) => ({ postId: String(n), timeMs: n * 1000, edited: false, retracted: false, text, writer: mine ? null : "cd".repeat(32), mine });

describe("channels at phone size (ADR-0365)", () => {
  it("shows a post's photo, and offers adding one only to a new post (ADR-0452)", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:photo");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    const user = userEvent.setup();
    const photo = { ref: "00", log: "11".repeat(32), mediaType: "image/jpeg", size: 3, width: 40, height: 30 };
    const posts = [{ ...post(1, ""), photos: [photo] }];
    const id = "ab".repeat(32);
    mount(createFakeChannelStore([fakeChannel({ id, own: true, posts, lastPost: posts[0] })]));
    await user.click(await screen.findByRole("option", { name: /News/ }));
    expect((await screen.findByRole("img", { name: "Photo" })).getAttribute("src")).toBe("blob:photo");
    expect(screen.getByRole("button", { name: "Add a photo" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.queryByRole("button", { name: "Add a photo" })).toBeNull();
    // A photo post may be saved with no words.
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" }).disabled).toBe(false);
  });

  it("creates a channel after saying that posts are public, then posts, edits and takes back", async () => {
    const user = userEvent.setup();
    const store = createFakeChannelStore();
    mount(store);
    await screen.findByRole("group", { name: onboardingCopy.invite.heading });
    expect(screen.queryByRole("button", { name: "New channel" })).toBeNull(); // the first-time list shows the invitation only
    expect(screen.queryByRole("button", { name: "Open a channel link" })).toBeNull();
    await newConversation(user, "New channel");
    const sheet = screen.getByRole("dialog", { name: "New channel" });
    expect(within(sheet).getByText(/Posts are public/)).toBeTruthy();
    expect(within(sheet).getByText(/copies others kept/)).toBeTruthy();
    expect(within(sheet).getByText(/contacts may guess it's yours/)).toBeTruthy();
    await user.type(within(sheet).getByLabelText("Name"), "Garden news");
    await user.click(within(sheet).getByRole("button", { name: "Create channel" }));

    expect(await screen.findByRole("heading", { name: "Garden news" })).toBeTruthy();
    expect(screen.getByText(/Posts are public: anyone with the link can read them/)).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: "New post" }), "Seeds are in");
    await user.click(screen.getByRole("button", { name: "Post" }));
    const log = screen.getByRole("log", { name: "Posts" });
    expect(await within(log).findByText("Seeds are in")).toBeTruthy();

    // A tap on the post opens its actions on a screen with no hover.
    await user.pointer({ keys: "[TouchA]", target: within(log).getByText("Seeds are in") });
    await user.click(within(screen.getByRole("dialog", { name: "Post" })).getByRole("button", { name: "Edit" }));
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "New post" });
    expect(box.value).toBe("Seeds are in");
    expect(document.activeElement).toBe(box);
    await user.clear(box);
    await user.type(box, "Seeds are sown");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await within(log).findByText("Seeds are sown")).toBeTruthy();
    expect(within(log).getByText("Edited")).toBeTruthy();

    await user.click(within(log).getByRole("button", { name: "Take back" }));
    await user.click(within(screen.getByRole("dialog", { name: "Take back this post?" })).getByRole("button", { name: "Take back post" }));
    expect(await within(log).findByText("Taken back by the channel")).toBeTruthy();
    expect(within(log).getByText("Copies may remain")).toBeTruthy();
    expect(within(log).queryByText("Seeds are sown")).toBeNull();
    // The button that asked is gone with the post's text: the post itself takes focus and says what happened.
    await waitFor(() => { expect(document.activeElement?.textContent).toContain("Taken back by the channel"); });
    expect(document.activeElement?.tagName).toBe("LI");
    expect((await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations).toEqual([]);
  });

  it("keeps words typed while a post or a change is still being sent", async () => {
    const user = userEvent.setup();
    const store = createFakeChannelStore([fakeChannel({ name: "Garden news", own: true, posts: [post(1, "Seeds")], lastPost: post(1, "Seeds") })]);
    const answers: (() => void)[] = [];
    const held = <A extends unknown[], R>(run: (...a: A) => Promise<R>) => (...a: A): Promise<R> => new Promise((resolve) => { answers.push(() => { void run(...a).then(resolve); }); });
    mount({ ...store, post: held((id: string, text: string) => store.post(id, text)), edit: held((id: string, postId: string, text: string) => store.edit(id, postId, text)) });
    await user.click(await screen.findByRole("option", { name: /Garden news/ }));
    const box = (): HTMLTextAreaElement => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "New post" });
    const log = screen.getByRole("log", { name: "Posts" });
    await user.type(box(), "First");
    await user.click(screen.getByRole("button", { name: "Post" }));
    await user.type(box(), " and more");
    answers.shift()?.();
    expect(await within(log).findByText("First")).toBeTruthy();
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>("button", { name: "Post" }).disabled).toBe(false); });
    expect(box().value).toBe("First and more");

    await user.click(within(within(log).getAllByRole("listitem")[0] ?? log).getByRole("button", { name: "Edit" }));
    await user.type(box(), " in");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await user.type(box(), " today");
    answers.shift()?.();
    expect(await within(log).findByText("Seeds in")).toBeTruthy();
    expect(box().value).toBe("Seeds in today");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeTruthy();
  });

  it("marks a missing channel name on the field and goes back to it", async () => {
    const user = userEvent.setup();
    mount(createFakeChannelStore());
    await screen.findByRole("group", { name: onboardingCopy.invite.heading });
    await newConversation(user, "New channel");
    const sheet = screen.getByRole("dialog", { name: "New channel" });
    await user.click(within(sheet).getByRole("button", { name: "Create channel" }));
    const name = within(sheet).getByRole("textbox", { name: "Name" });
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(within(sheet).getByRole("alert").textContent).toBe("Give the channel a name");
  });

  it("comes back to the writing box after posting and after an edit, where there is a keyboard", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const user = userEvent.setup();
    mount(createFakeChannelStore([fakeChannel({ own: true, name: "Garden news" })]));
    await user.click(await screen.findByRole("option", { name: /Garden news/ }));
    const box = screen.getByRole("textbox", { name: "New post" });
    await user.type(box, "Seeds are in");
    await user.click(screen.getByRole("button", { name: "Post" }));
    const log = screen.getByRole("log", { name: "Posts" });
    await within(log).findByText("Seeds are in");
    await waitFor(() => { expect(document.activeElement).toBe(box); });
    await user.click(within(log).getByRole("button", { name: "Edit" }));
    expect(document.activeElement).toBe(box);
    await user.click(screen.getByRole("button", { name: "Cancel editing" }));
    expect(document.activeElement).toBe(box);
  });

  it("keeps the typed text and says why when nothing could be posted", async () => {
    const user = userEvent.setup();
    const store = createFakeChannelStore([fakeChannel({ own: true, name: "Garden news" })]);
    mount(store);
    await user.click(await screen.findByRole("option", { name: /Garden news/ }));
    await user.type(screen.getByRole("textbox", { name: "New post" }), "One more");
    store.fail = "full";
    await user.click(screen.getByRole("button", { name: "Post" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "This channel is full");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "New post" }).value).toBe("One more");
  });

  it("shows a followed channel in the chat list with its unread posts, reads it, shares it and unfollows", async () => {
    const user = userEvent.setup();
    const posts = [post(1, "First"), post(2, "Second")];
    const store = createFakeChannelStore([fakeChannel({ name: "Town hall", posts, lastPost: posts[1], unread: 2, link: "https://app.example.test/#channel/x" })]);
    const marked = vi.spyOn(store, "markRead");
    mount(store);
    const row = await screen.findByRole("option", { name: /Channel.*Town hall.*Second.*2/ });
    await user.click(row);
    expect(await screen.findByRole("heading", { name: "Town hall" })).toBeTruthy();
    await waitFor(() => { expect(marked).toHaveBeenCalled(); });
    expect(screen.queryByRole("textbox", { name: "New post" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Take back" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Share channel" }));
    const share = screen.getByRole("dialog", { name: "Share channel" });
    expect(within(share).getByTestId("qr").textContent).toBe("https://app.example.test/#channel/x");
    await user.click(within(share).getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: "About this channel" }));
    await user.click(within(screen.getByRole("dialog", { name: "Town hall" })).getByRole("button", { name: "Unfollow" }));
    await waitFor(() => { expect(screen.queryByRole("option", { name: /Town hall/ })).toBeNull(); });
  });

  it("tells a browser guest to finish setting up instead of offering channel alerts", async () => {
    const user = userEvent.setup();
    const store = createFakeChannelStore([fakeChannel({ name: "Town hall" })]);
    vi.spyOn(store, "watchState").mockResolvedValue("unfinished");
    mount(store);
    await user.click(await screen.findByRole("option", { name: /Town hall/ }));
    await user.click(await screen.findByRole("button", { name: "About this channel" }));
    const about = screen.getByRole("dialog", { name: "Town hall" });
    expect(await within(about).findByText("Finish setting up first to get these")).toBeTruthy();
    expect(within(about).queryByRole("combobox", { name: "Alerts for new posts" })).toBeNull();
  });

  it("deletes a channel only after the plain warning", async () => {
    const user = userEvent.setup();
    const store = createFakeChannelStore([fakeChannel({ own: true, name: "Garden news" })]);
    mount(store);
    await user.click(await screen.findByRole("option", { name: /Garden news/ }));
    await user.click(screen.getByRole("button", { name: "About this channel" }));
    await user.click(screen.getByRole("button", { name: "Delete channel" }));
    const warning = screen.getByRole("dialog", { name: "Delete this channel?" });
    expect(within(warning).getByText(/cannot be undone/)).toBeTruthy();
    expect(store.getSnapshot().channels).toHaveLength(1);
    await user.click(within(warning).getByRole("button", { name: "Delete channel" }));
    await waitFor(() => { expect(screen.queryByRole("option", { name: /Garden news/ })).toBeNull(); });
    expect(store.getSnapshot().channels).toHaveLength(0);
  });

  it("opens a link from the address bar, says what following tells the service, and follows", async () => {
    const user = userEvent.setup();
    const token = `${"A".repeat(43)}~${"B".repeat(43)}~aHR0cHM6Ly94LnRlc3Q`;
    window.history.replaceState(null, "", `/#channel/${token}`);
    expect(captureChannelFromAddress()).toBe(true);
    expect(window.location.hash).toBe("");
    const store = createFakeChannelStore();
    store.linked = fakeChannel({ name: "Town hall", description: "Notices", posts: [post(1, "First")] });
    const previewed = vi.spyOn(store, "preview");
    mount(store);
    const sheet = await screen.findByRole("dialog", { name: "Town hall" });
    expect(previewed).toHaveBeenCalledWith(`om:channel/${token}`);
    expect(within(sheet).getByText(/sees your network address and the time of each check/)).toBeTruthy();
    expect(within(sheet).getByText(/Alerts are off unless you turn them on/)).toBeTruthy();
    await waitFor(() => { expect(document.activeElement).toBe(within(sheet).getByRole("group", { name: "Town hall" })); });
    await user.click(within(sheet).getByRole("button", { name: "Follow" }));
    expect(await screen.findByRole("heading", { name: "Town hall", level: 2 })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers no new channel where the delivery service is too old, and still opens links", async () => {
    const store = createFakeChannelStore();
    store.fail = "beacon_old";
    mount(store);
    const user = userEvent.setup();
    await screen.findByRole("group", { name: onboardingCopy.invite.heading });
    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: /Invite someone to chat/ }));
    const sheet = await screen.findByRole("dialog", { name: "New conversation" });
    expect(within(sheet).getByRole("button", { name: "Open a channel link" })).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "New channel" })).toBeNull();
  });

  it("opens a scanned channel code in the same follow sheet as a link", async () => {
    // The scanner's fake camera (qr/qr-ui.test.tsx), with a canvas and a decoder that reads a channel code.
    const stop = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }) } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
    const link = `https://app.example.test/#channel/${"A".repeat(43)}~${"A".repeat(43)}~aHR0cHM6Ly94LnRlc3Q`;
    scanned.text = link;
    const store = createFakeChannelStore();
    store.linked = fakeChannel({ name: "Town hall", posts: [post(1, "First")] });
    const previewed = vi.spyOn(store, "preview");
    mount(store, "/", camera());
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: onboardingCopy.invite.scan }));
    const sheet = await screen.findByRole("dialog", { name: "Town hall" });
    expect(previewed).toHaveBeenCalledWith(link);
    expect(within(sheet).getByRole("button", { name: "Follow" })).toBeTruthy();
    expect(screen.queryByText(onboardingCopy.invite.scanNothing)).toBeNull();
    expect(stop).toHaveBeenCalled();
  });
});

describe("a channel's discussion group (ADR-0439)", () => {
  const group = { id: "07".repeat(32), name: "Gardeners" };
  function Surface({ store, list, opened }: { readonly store: FakeChannelStore; readonly list: readonly ChannelGroup[]; readonly opened: (id: string) => void }) {
    const surface = useChannelSurface({
      store, selected: channelRowId(fakeChannel().id), groups: { list, open: opened },
      sharing: { renderQr: () => null, copyText: () => Promise.resolve(true) },
      onSelect: () => undefined, onBack: () => undefined, pendingLink: null, onPendingTaken: () => undefined,
    });
    return <>{surface.detail}{surface.sheets}</>;
  }

  it("is chosen, changed and removed by the owner, who is told what readers can learn", async () => {
    const user = userEvent.setup();
    const store = createFakeChannelStore([fakeChannel({ own: true })]);
    const opened = vi.fn();
    render(<Surface store={store} list={[group]} opened={opened} />);
    await user.click(screen.getByRole("button", { name: "About this channel" }));
    await user.click(screen.getByRole("button", { name: "Add a discussion group" }));
    const sheet = screen.getByRole("dialog", { name: "Discussion group" });
    expect(within(sheet).getByText(/Readers can't see the group's name or members/)).toBeTruthy();
    expect(within(sheet).getByText(/may guess the channel is yours/)).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Gardeners" }));
    await user.click(await screen.findByRole("button", { name: "Discussion: Gardeners" }));
    expect(opened).toHaveBeenCalledWith(group.id);

    await user.click(screen.getByRole("button", { name: "About this channel" }));
    expect(screen.getByText("Linked to Gardeners")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Change group" }));
    await user.click(screen.getByRole("button", { name: "Remove discussion group" }));
    await waitFor(() => { expect(store.getSnapshot().channels[0]?.discussion).toBeUndefined(); });
    expect(screen.queryByRole("button", { name: "Discussion: Gardeners" })).toBeNull();
  });

  it("is offered to a reader only when they are in it already", async () => {
    const user = userEvent.setup();
    const store = createFakeChannelStore([fakeChannel({ discussion: group.id })]);
    const view = render(<Surface store={store} list={[]} opened={() => undefined} />);
    expect(screen.queryByRole("button", { name: /^Discussion/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "About this channel" }));
    expect(screen.getByText(/a discussion group you're not in/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Change group" })).toBeNull();
    view.rerender(<Surface store={store} list={[group]} opened={() => undefined} />);
    expect(screen.getByRole("button", { name: "Discussion: Gardeners" })).toBeTruthy();
    expect(screen.queryByText(/a discussion group you're not in/)).toBeNull();
  });
});

describe("several people posting, at phone size (ADR-0444)", () => {
  it("says what others will see, then gives a follower a link to send the owner", async () => {
    const user = userEvent.setup();
    const store = createFakeChannelStore([fakeChannel({ name: "Town hall" })]);
    mount(store);
    await user.click(await screen.findByRole("option", { name: /Town hall/ }));
    await user.click(screen.getByRole("button", { name: "About this channel" }));
    await user.click(screen.getByRole("button", { name: "Ask to post" }));
    const sheet = screen.getByRole("dialog", { name: "Ask to post here" });
    expect(within(sheet).getByText(/Readers can see its address and which posts came from it/)).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Make my request link" }));
    expect((await within(sheet).findByTestId("qr")).textContent).toContain("#channel-poster/");
    expect(within(sheet).getByText("Send this link to the channel's owner in a chat")).toBeTruthy();
    expect((await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations).toEqual([]);
  });

  it("lets the owner add someone from their link only after confirming, and remove them", async () => {
    const id = "ab".repeat(32);
    const link = webPosterLink({ id, keyRef: "cd".repeat(32), beacon: "https://ana.example.com" }, "https://app.example.test");
    const user = userEvent.setup();
    const store = createFakeChannelStore([fakeChannel({ id, own: true, name: "Town hall", posters: [{ keyRef: "ef".repeat(32), label: "Ben", beacon: "https://ben.example" }] })]);
    captureChannelFromAddress({ location: { hash: new URL(link).hash, pathname: "/", search: "" } as Location, history: window.history });
    mount(store);
    const sheet = await screen.findByRole("dialog", { name: "Let someone post in Town hall?" });
    expect(within(sheet).getByText(/Readers can see the address of their delivery service/)).toBeTruthy();
    expect(store.posterCalls).toEqual([]);
    await user.type(within(sheet).getByLabelText(/^Name/), "Ana");
    await user.click(within(sheet).getByRole("button", { name: "Let them post" }));
    await waitFor(() => { expect(store.posterCalls).toHaveLength(1); });
    expect(store.posterCalls[0]).toMatch(/^add om:channel-poster\/.* Ana$/);

    await user.click(await screen.findByRole("button", { name: "About this channel" }));
    await user.click(screen.getByRole("button", { name: "Remove Ben" }));
    await user.click(within(screen.getByRole("dialog", { name: "Remove Ben?" })).getByRole("button", { name: "Stop them posting" }));
    await waitFor(() => { expect(store.posterCalls[1]).toBe(`remove ${"ef".repeat(32)}`); });
  });

  it("asks before a poster stops sharing their posts", async () => {
    const id = "ab".repeat(32);
    const user = userEvent.setup();
    const store = createFakeChannelStore([fakeChannel({ id, name: "Town hall", posting: "listed" })]);
    mount(store);
    await user.click(await screen.findByRole("option", { name: /Town hall/ }));
    await user.click(await screen.findByRole("button", { name: "About this channel" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop sharing my posts" }));
    expect(store.posterCalls).toEqual([]);
    await user.click(within(screen.getByRole("dialog", { name: "Stop sharing your posts?" })).getByRole("button", { name: "Stop sharing" }));
    await waitFor(() => { expect(store.posterCalls).toEqual([`stop ${id}`]); });
  });

  it("gives a poster the writing box, and changes only for their own posts", async () => {
    const user = userEvent.setup();
    const posts = [post(1, "Owner's words", false), post(2, "My words")];
    mount(createFakeChannelStore([fakeChannel({ name: "Town hall", posting: "listed", posts, lastPost: posts[1] })]));
    await user.click(await screen.findByRole("option", { name: /Town hall/ }));
    expect(screen.getByRole("textbox", { name: "New post" })).toBeTruthy();
    const log = screen.getByRole("log", { name: "Posts" });
    expect(within(log).getAllByRole("button", { name: "Edit" })).toHaveLength(1);
    expect(within(log).getAllByRole("button", { name: "Take back" })).toHaveLength(1);
    await user.click(within(log).getByText("Owner's words"));
    expect(screen.queryByRole("dialog", { name: "Post" })).toBeNull();
  });

  it("lets the owner take back a poster's post and not rewrite it", async () => {
    const user = userEvent.setup();
    const posts = [{ ...post(1, "From Ana", false), by: "Ana" }];
    mount(createFakeChannelStore([fakeChannel({ own: true, name: "Town hall", posts, lastPost: posts[0] })]));
    await user.click(await screen.findByRole("option", { name: /Town hall/ }));
    const log = screen.getByRole("log", { name: "Posts" });
    expect(within(log).getByText("Posted by Ana")).toBeTruthy();
    expect(within(log).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(log).getByRole("button", { name: "Take back" })).toBeTruthy();
  });
});
