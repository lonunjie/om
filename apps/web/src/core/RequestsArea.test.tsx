// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { IntroductionRequest } from "@om/platform-api";
import type { ConversationServices } from "@om/ui";
import { requestsCopy } from "../copy/en";
import { RequestsOnTop, RequestsPage, useRequests } from "./RequestsArea";

afterEach(() => { cleanup(); globalThis.localStorage.clear(); });

const request = { id: "r1", from: "p1", displayName: "Sam", verification: "unverified", receivedAt: 0, note: "hi" } as unknown as IntroductionRequest;
const items = [request];
const services = {
  ctx: { profileId: "p" },
  client: {
    subscribe: () => () => undefined,
    query: (q: { readonly kind: string }) => Promise.resolve(q.kind === "GetIntroductions" ? items : { throttled: false }),
  },
} as unknown as ConversationServices;

function Screen({ page }: { readonly page: boolean }) {
  const requests = useRequests(services);
  return page
    ? <RequestsPage services={services} requests={requests} contacts={[]} backLabel="Back" onBack={() => undefined} />
    : <RequestsOnTop services={services} requests={requests} contacts={[]} heading="Requests" onOpen={() => undefined} />;
}

describe("ignoring a request", () => {
  it("lands on the row that now holds it", async () => {
    render(<Screen page={false} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Ignore for now" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: new RegExp(requestsCopy.row(0)) }));
  });
  it("lands on the list of ignored ones on the requests page", async () => {
    const via = { ...request, viaAddress: true } as IntroductionRequest;
    items.splice(0, 1, via);
    render(<Screen page />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Ignore for now" }));
    expect(document.activeElement?.textContent).toBe(requestsCopy.ignored(1));
  });
});
