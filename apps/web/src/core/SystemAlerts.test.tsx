// @vitest-environment jsdom
import axe from "axe-core";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BeaconUpdateServices, FreeUseServices, FreeUseView } from "@om/ui";
import { beaconUpdateCopy, freeUseCopy, systemAlertsCopy as c } from "../copy/en";
import { SystemAlerts } from "./SystemAlerts";
import { resetSystemAlertsForTest } from "./systemAlerts";

afterEach(cleanup);
beforeEach(() => { globalThis.localStorage.clear(); resetSystemAlertsForTest(); });

const view = (percent: number, state: FreeUseView["state"]): FreeUseView => ({ percent, state, metrics: [], resetsAt: 4_000_000_000 });
const use = (v: FreeUseView, reads: number[] = []): FreeUseServices => ({ read: () => { reads.push(1); return Promise.resolve({ kind: "ok", view: v }); } });
const update = (answer: () => boolean): BeaconUpdateServices => ({
  available: () => Promise.resolve(answer()),
  signIn: { start: () => Promise.resolve(), isReturn: () => false, finish: () => Promise.resolve({ kind: "connected", revokeFailed: false }), check: () => Promise.resolve({ kind: "connected", revokeFailed: false }) } as unknown as BeaconUpdateServices["signIn"],
});
const passes = async (el: Element) => (await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations;

describe("the alerts area", () => {
  it("says who is waiting to join a group, as one entry with a way there", async () => {
    let opened = 0;
    const { container } = render(<SystemAlerts onUpdate={() => undefined} joins={{ count: 2, group: "Family", occurrence: "a,b", open: () => { opened += 1; } }} />);
    expect(screen.getByText(c.joinLine(2, "Family"))).toBeTruthy();
    screen.getByRole("button", { name: c.joinAction }).click();
    expect(opened).toBe(1);
    expect(await passes(container)).toEqual([]);
  });

  it("calls a member's other device a device, not a person (ADR-0380)", () => {
    render(<SystemAlerts onUpdate={() => undefined} joins={{ count: 1, devices: true, group: "Family", occurrence: "d", open: () => undefined }} />);
    expect(screen.getByText(c.joinDeviceLine("Family"))).toBeTruthy();
  });

  it("says nothing when nothing is true", async () => {
    const { container } = render(<SystemAlerts onUpdate={() => undefined} freeUse={use(view(10, "healthy"))} update={update(() => false)} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.firstChild).toBeNull();
  });

  it("shows one at a time with one button, details behind the info button, and the next once put away", async () => {
    let opened = 0;
    const { container } = render(<SystemAlerts onUpdate={() => { opened += 1; }} update={update(() => true)} guest={{ closing: false, occurrence: "setup", body: <p>guest bar</p> }} />);
    await userEvent.click(await screen.findByRole("button", { name: c.updateAction }));
    expect(opened).toBe(1);
    expect(screen.queryByText("guest bar")).toBeNull();
    expect(await passes(container)).toEqual([]);
    const info = screen.getByRole("button", { name: c.more });
    expect(info.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(info);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: c.later }));
    expect(await screen.findByText("guest bar")).toBeTruthy();
  });

  it("keeps what the update's sign-in asks for behind the info button, since the button opens the sign-in", async () => {
    render(<SystemAlerts onUpdate={() => undefined} update={update(() => true)} />);
    await screen.findByRole("button", { name: c.updateAction });
    for (const text of [beaconUpdateCopy.body, beaconUpdateCopy.signIn.intro, beaconUpdateCopy.signIn.permission, beaconUpdateCopy.signIn.account]) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText(beaconUpdateCopy.signIn.calls)).toBeNull(); // this sign-in does not ask for help for calls
  });

  it("says the Beacon is unusually busy, offers the move, and keeps the waiting notice once put away", async () => {
    let moved = 0;
    const freeUse = use({ ...view(98, "hard"), resetsAt: 86_400 });
    const { container } = render(<SystemAlerts onUpdate={() => undefined} onMove={() => { moved += 1; }} freeUse={freeUse} now={() => 6 * 60 * 60 * 1000} />);
    await userEvent.click(await screen.findByRole("button", { name: c.busyAction }));
    expect(moved).toBe(1);
    expect(screen.getByText(c.busyLine)).toBeTruthy();
    expect(await passes(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: c.later }));
    expect(await screen.findByText(freeUseCopy.fullTitle)).toBeTruthy();
  });

  it("says when stored data is what is full, without a time to wait for", async () => {
    render(<SystemAlerts onUpdate={() => undefined} freeUse={use({ ...view(5, "hard"), metrics: [{ name: "stored", used: 99, ceiling: 100 }] })} />);
    expect(await screen.findByText(freeUseCopy.storedFullTitle)).toBeTruthy();
    expect(screen.queryByText(freeUseCopy.fullTitle)).toBeNull();
  });

  it("raises nothing while there is still free use left and nothing has stopped working", async () => {
    const said: boolean[] = [];
    const { container } = render(<SystemAlerts onUpdate={() => undefined} freeUse={use(view(82, "soft"))} onShowing={(x) => { said.push(x); }} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.firstChild).toBeNull();
    expect(said).not.toContain(true);
  });

  it("cannot put away the step where new messages wait", async () => {
    render(<SystemAlerts onUpdate={() => undefined} freeUse={use(view(98, "hard"))} update={update(() => true)} />);
    expect(await screen.findByText(freeUseCopy.fullTitle)).toBeTruthy();
    expect(screen.queryByRole("button", { name: c.later })).toBeNull();
    expect(screen.queryByRole("button", { name: c.updateAction })).toBeNull();
  });

  it("does not ask the Beacon again on each visit, but does ask whether an offered update is still needed", async () => {
    const reads: number[] = [];
    const freeUse = use(view(10, "healthy"), reads);
    let ready = true;
    const up = update(() => ready);
    let now = 1_000;
    const first = render(<SystemAlerts onUpdate={() => undefined} freeUse={freeUse} update={up} now={() => now} />);
    await screen.findByRole("button", { name: c.updateAction });
    first.unmount();
    ready = false;
    now += 60_000;
    render(<SystemAlerts onUpdate={() => undefined} freeUse={freeUse} update={up} now={() => now} />);
    await waitFor(() => { expect(screen.queryByRole("button", { name: c.updateAction })).toBeNull(); });
    expect(reads).toHaveLength(1);
  });

  it("offers a repair only after two missed checks in a row, minutes apart", async () => {
    let asked = 0;
    let down = true;
    const repair = update(() => { asked += 1; return down; });
    let now = 1_000;
    let opened = 0;
    const show = () => render(<SystemAlerts onUpdate={() => undefined} repair={repair} onRepair={() => { opened += 1; }} now={() => now} />);
    let r = show();
    await waitFor(() => { expect(asked).toBe(1); });
    r.unmount(); now += 60_000; r = show();
    await new Promise((d) => setTimeout(d, 20));
    expect(asked).toBe(1);
    expect(screen.queryByText(c.repairLine)).toBeNull();
    r.unmount(); now += 120_000; r = show();
    await userEvent.click(await screen.findByRole("button", { name: c.repairAction }));
    expect(opened).toBe(1);
    down = false;
    r.unmount(); now += 60_000; show();
    await waitFor(() => { expect(screen.queryByText(c.repairLine)).toBeNull(); });
  });

  it("says the free day has probably run out, not that the Beacon needs repair, when it was nearly used before it went silent", async () => {
    let now = 1_000;
    const repair = update(() => true);
    const freeUse: FreeUseServices = { read: () => Promise.resolve({ kind: "failed" }), last: () => view(93, "soft") };
    const show = () => render(<SystemAlerts onUpdate={() => undefined} repair={repair} onRepair={() => undefined} freeUse={freeUse} now={() => now} />);
    const first = show();
    await new Promise((r) => setTimeout(r, 20));
    first.unmount(); now += 180_000; show();
    expect(await screen.findByText(c.spentLine)).toBeTruthy();
    expect(screen.queryByRole("button", { name: c.repairAction })).toBeNull();
  });

  it("gives a guest their bar, which can be put away until the next launch", async () => {
    render(<SystemAlerts onUpdate={() => undefined} guest={{ closing: false, occurrence: "setup", body: <p>guest bar</p> }} />);
    await userEvent.click(screen.getByRole("button", { name: c.later }));
    expect(screen.queryByText("guest bar")).toBeNull();
  });
});
