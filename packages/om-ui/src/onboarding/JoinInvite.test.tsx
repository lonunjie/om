// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JoinInvite, type JoinInviteCopy, type JoinInviteProps } from "./JoinInvite";

const copy: JoinInviteCopy = {
  heading: (n) => (n === null ? "You're invited" : `${n} invited you`), nameLabel: "Your name", namePlaceholder: "Your name", nameMissing: "Type a name.",
  nameTooLong: () => "Too long.", join: "Join", infoLabel: "What can they see?", info: ["They see who and when, never what."], otherDevice: "Already use OM on another device?", useExisting: "Use my existing OM",
  joiningLabel: "Joining", joiningLines: () => ["Saying hi", "Making your keys"], full: (n) => `This invite can't take a new person right now. Ask ${n ?? "them"} for a new one.`,
  normalSetup: "Set up on my own instead", failed: "That didn't work.", retry: "Try again",
};
const frame = { brand: "OM", beta: "beta", step: (n: number, t: number) => `${String(n)} of ${String(t)}` } as unknown as JoinInviteProps["frame"];
const setup = (onJoin: JoinInviteProps["onJoin"]) => render(<JoinInvite copy={copy} frame={frame} inviter="Majal" onJoin={onJoin} onNormalSetup={() => undefined} />);

afterEach(cleanup);
describe("the invitee's join screen (ADR-0354)", () => {
  it("names the inviter, asks for a name, and joins with it", async () => {
    const onJoin = vi.fn(() => Promise.resolve("joined" as const));
    setup(onJoin);
    expect(screen.getByRole("heading", { name: "Majal invited you" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(screen.getByRole("alert").textContent).toBe("Type a name.");
    expect(onJoin).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Your name"), " Ana ");
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() => { expect(onJoin).toHaveBeenCalledWith("Ana"); });
    expect(screen.getByRole("status")).toBeTruthy(); // the loader
  });

  it("asks someone who has OM already first, and joins nothing when they say so", async () => {
    const onJoin = vi.fn(() => Promise.resolve("joined" as const)), onOther = vi.fn();
    render(<JoinInvite copy={copy} frame={frame} inviter="Majal" onJoin={onJoin} onNormalSetup={() => undefined} onOtherDevice={onOther} />);
    const ask = screen.getByText("Already use OM on another device?");
    expect(ask.compareDocumentPosition(screen.getByLabelText("Your name")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Use my existing OM" }));
    expect(onOther).toHaveBeenCalledOnce();
    expect(onJoin).not.toHaveBeenCalled();
  });

  it("a full inviter shows one plain line and a way to normal setup, never an error", async () => {
    setup(() => Promise.resolve("full"));
    await userEvent.type(screen.getByLabelText("Your name"), "Ana");
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(await screen.findByText("This invite can't take a new person right now. Ask Majal for a new one.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set up on my own instead" })).toBeTruthy();
  });

  it("a failed join comes back to the form with a retry", async () => {
    setup(() => Promise.resolve("failed"));
    await userEvent.type(screen.getByLabelText("Your name"), "Ana");
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
