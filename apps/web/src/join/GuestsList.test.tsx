// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { guestsListCopy as c } from "../copy/en";
import { GuestsList } from "./GuestsList";

afterEach(cleanup);
const remove = () => Promise.resolve(true);

describe("People using your Beacon", () => {
  it("shows nothing where this device cannot ask or the Beacon takes no guests", async () => {
    const { container } = render(<GuestsList services={{ list: () => Promise.resolve("unavailable"), remove }} />);
    await waitFor(() => { expect(container.textContent).toBe(""); });
  });

  it("says so when the Beacon could not be asked", async () => {
    render(<GuestsList services={{ list: () => Promise.resolve(null), remove }} />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", c.loadFailed);
  });
});
