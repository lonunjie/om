// @vitest-environment jsdom
// The guest bar's closing notice (R-266): said at once, with the day, in plain words; after that day, that new messages can't arrive.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { onboardingCopy, guestCopy } from "../copy/en";
import { GuestBar, closingDay, guestBarText } from "./GuestBar";

afterEach(cleanup);

describe("guest bar closing notice (R-266)", () => {
  const closesAt = Date.UTC(2027, 0, 20, 12) / 1000;
  const before = (closesAt - 86_400) * 1000;

  it("says nothing new without a notice", () => {
    expect(guestBarText("bar", undefined, before)).toEqual([guestCopy.bar]);
    expect(guestBarText("composer", undefined, before)).toEqual([guestCopy.waits]);
  });

  it("says by when to finish, and after that day that new messages can't arrive", () => {
    const day = closingDay(closesAt, "en-US");
    expect(day).toBe("January 20");
    expect(guestBarText("bar", closesAt, before)).toEqual([guestCopy.closing(closingDay(closesAt))]);
    expect(guestBarText("composer", closesAt, before)).toEqual([guestCopy.waits, guestCopy.closing(closingDay(closesAt))]);
    expect(guestBarText("bar", closesAt, closesAt * 1000)).toEqual([guestCopy.closed]);
    for (const line of [guestCopy.closing(day), guestCopy.closed]) expect(line).not.toMatch(/relay|worker|home|beacon|cloudflare|delivery service/i);
  });

  it("renders the notice", () => {
    render(<GuestBar variant="bar" signIn={undefined} copy={onboardingCopy.relay.cloudflare.signIn} onFinished={() => undefined} closesAt={closesAt} now={before} />);
    expect(screen.getByText(guestCopy.closing(closingDay(closesAt)))).toBeTruthy();
  });
});
