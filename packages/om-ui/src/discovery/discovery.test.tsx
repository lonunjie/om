// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { asProfileId, available, unavailable } from "@om/platform-api";
import type { AddressCheckView, AddressLookupView, AddressView, CoreClient, CoreIntent, OperationId, OutcomeClass, ProfileExecutionContext } from "@om/platform-api";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import type { OnboardingPlatform } from "../onboarding/platform";
import { testCopy } from "./__fixtures__/copy";
import { FindByAddress } from "./FindByAddress";
import { MyAddress } from "./MyAddress";

afterEach(() => { cleanup(); });

const ctx = Object.freeze({ profileId: asProfileId("me"), generation: "g1" }) as unknown as ProfileExecutionContext;

interface Fake {
  readonly services: ConversationServices;
  readonly sent: CoreIntent[];
  readonly queries: string[];
  outcome: (intent: CoreIntent) => OutcomeClass;
  lookup: AddressLookupView | null;
  addresses: AddressView[];
  readonly publishAddresses: (v: AddressView[]) => void;
}

/** A Core stand-in: records intents and queries, answers with what each test sets. The real flows are tested in Rust and in om-core-wasm. */
function fake(): Fake {
  const subs = new Set<(v: readonly AddressView[]) => void>();
  const f: Fake = {
    sent: [], queries: [], outcome: () => ({ kind: "Committed" }), lookup: null, addresses: [],
    publishAddresses: (v) => { f.addresses = v; for (const s of subs) s(v); },
    services: undefined as unknown as ConversationServices,
  };
  const outcomes = new Map<string, OutcomeClass>();
  const check = (text: string): AddressCheckView => {
    const t = text.trim().toLowerCase();
    if (t === "") return { error: "empty" };
    if (!t.includes("@")) return { error: "no_domain" };
    if (/[^a-z0-9._@-]/.test(t)) return { error: "name_character" };
    return { address: t };
  };
  const client: CoreClient = {
    dispatch: (intent) => { f.sent.push(intent); outcomes.set(intent.operationId, f.outcome(intent)); return Promise.resolve({ profileId: ctx.profileId, operationId: intent.operationId }); },
    observe: (_c, op, l) => { l(outcomes.get(op) ?? { kind: "PendingNetwork" }); return () => undefined; },
    query: ((q: { kind: string; text?: string }) => {
      f.queries.push(q.kind);
      if (q.kind === "CheckAddress") return Promise.resolve(check(q.text ?? ""));
      if (q.kind === "GetAddressLookup") return Promise.resolve(f.lookup);
      if (q.kind === "GetAddresses") return Promise.resolve(f.addresses);
      return Promise.resolve(null);
    }) as CoreClient["query"],
    subscribe: ((q: { kind: string }, l: (v: readonly AddressView[]) => void) => { if (q.kind === "GetAddresses") subs.add(l); return () => { subs.delete(l); }; }) as CoreClient["subscribe"],
    pendingOperations: () => Promise.resolve([]),
  };
  let n = 0;
  (f as { services: ConversationServices }).services = { client, ctx, registry: createActionRegistry({ newOperationId: () => `op-${String(++n)}` as OperationId }) };
  return f;
}

const found: AddressLookupView = { operationId: "op-1" as OperationId, address: "alice@example.org", label: "Alice", introService: "https://home.example", keyChanged: false };
const axeViolations = async (el: Element): Promise<string[]> => (await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id);

describe("find by address (ADR-0290)", () => {
  it("says who learns of a lookup before any, checks the text locally, then sends only after the person chose Send", async () => {
    const f = fake();
    f.lookup = found;
    let requested = 0;
    const { container } = render(<FindByAddress services={f.services} copy={testCopy.find} onRequested={() => { requested++; }} />);
    expect(screen.getByText("privacy-note")).toBeTruthy();
    expect(screen.getByLabelText("Address").getAttribute("aria-describedby")).toBe("om-disc-find-privacy");
    await userEvent.type(screen.getByLabelText("Address"), "alice");
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect((await screen.findByRole("alert")).textContent).toBe("invalid:no_domain");
    expect(f.sent).toEqual([]); // a typo never reaches a domain
    await userEvent.type(screen.getByLabelText("Address"), "@Example.org");
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));
    await screen.findByText("Alice");
    expect(f.sent.map((i) => i.kind)).toEqual(["FindAddress"]);
    expect(f.sent[0]).toMatchObject({ address: "alice@example.org" });
    expect(screen.getByText("label-note")).toBeTruthy();
    expect(requested).toBe(0);
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => { expect(requested).toBe(1); });
    expect(f.sent[1]).toMatchObject({ kind: "RequestContactByAddress", lookupOperationId: "op-1" });
    expect(screen.getByRole("status").textContent).toBe("sent");
  });

  it("puts a changed key and a look-alike in front of the Send button", async () => {
    const f = fake();
    f.lookup = { ...found, keyChanged: true, looksLike: "alice@examp1e.org" };
    render(<FindByAddress services={f.services} copy={testCopy.find} />);
    await userEvent.type(screen.getByLabelText("Address"), "alice@example.org");
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual(["key-changed", "looks-like:alice@examp1e.org"]);
  });

  it("maps a missing name, an unreachable domain, the person's own address and a repeated request to their own words", async () => {
    const f = fake();
    render(<FindByAddress services={f.services} copy={testCopy.find} />);
    const input = screen.getByLabelText("Address");
    for (const [reason, text] of [["not_found", "not-found"], ["unavailable", "unreachable"], ["invalid", "own-address"]] as const) {
      f.outcome = () => ({ kind: "Rejected", reason });
      await userEvent.clear(input);
      await userEvent.type(input, "bob@example.org");
      await userEvent.click(screen.getByRole("button", { name: "Look up" }));
      await waitFor(() => { expect(screen.getByRole("alert").textContent).toBe(text); });
    }
    f.outcome = (i) => (i.kind === "RequestContactByAddress" ? { kind: "Rejected", reason: "conflict" } : { kind: "Committed" });
    f.lookup = found;
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));
    await userEvent.click(await screen.findByRole("button", { name: "Send request" }));
    await waitFor(() => { expect(screen.getByRole("alert").textContent).toBe("already-asked"); });
  });
});

describe("my address (ADR-0290)", () => {
  const platform = (written: string[]): OnboardingPlatform => ({
    clipboard: () => available({ write: (t: string) => { written.push(t); return Promise.resolve("written" as const); } }),
    share: () => unavailable<never>(), camera: () => unavailable<never>(),
  } as unknown as OnboardingPlatform);

  it("publishes only on the person's choice, shows the address, the document for another domain, and takes it down after a second press", async () => {
    const f = fake();
    const written: string[] = [];
    const { container } = render(<MyAddress services={f.services} platform={platform(written)} copy={testCopy.mine} />);
    expect(f.sent).toEqual([]);
    await userEvent.type(screen.getByLabelText("Name"), "alice");
    await userEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => { expect(f.sent.map((i) => i.kind)).toEqual(["PublishAddress"]); });
    expect(f.sent[0]).toMatchObject({ name: "alice" });
    expect("domain" in (f.sent[0] as object)).toBe(false);

    f.publishAddresses([{ operationId: "op-1" as OperationId, address: "alice@example.org", directory: "https://home.example", wellKnown: "{\"om_discovery\":1}", renewsBy: 0 }]);
    await screen.findByText("alice@example.org");
    expect(screen.getByText("well-known:example.org")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(written).toEqual(["alice@example.org"]);

    await userEvent.click(screen.getByRole("button", { name: "Take down" }));
    expect(f.sent).toHaveLength(1); // the first press only asks
    await userEvent.click(screen.getByRole("button", { name: "Confirm take down" }));
    await waitFor(() => { expect(f.sent[1]).toMatchObject({ kind: "RevokeInvite", inviteId: "op-1" }); });
  });

  it("explains a bad name before anything is sent and maps a taken name and the cap", async () => {
    const f = fake();
    render(<MyAddress services={f.services} platform={platform([])} copy={testCopy.mine} />);
    await userEvent.type(screen.getByLabelText("Name"), "al ice");
    await userEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect((await screen.findByRole("alert")).textContent).toBe("invalid:name_character");
    expect(f.sent).toEqual([]);
    for (const [reason, text] of [["conflict", "taken"], ["quota", "quota"]] as const) {
      f.outcome = () => ({ kind: "Rejected", reason });
      await userEvent.clear(screen.getByLabelText("Name"));
      await userEvent.type(screen.getByLabelText("Name"), "alice");
      await userEvent.click(screen.getByRole("button", { name: "Publish" }));
      await waitFor(() => { expect(screen.getByRole("alert").textContent).toBe(text); });
    }
  });
});
