// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { iosPasteCopy } from "../copy/en";
import { fragmentFromPaste, isOmFragment } from "./openedLink";
import { PasteInvite } from "./PasteInvite";
import { isIosInAppBrowser, isIosTooOld } from "./useInstall";

afterEach(() => { cleanup(); window.location.hash = ""; });

const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const MESSENGER = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/500]";
const WEBVIEW = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

describe("iPhone browsers (ADR-UIUX-0029)", () => {
  it("tells Safari from a browser inside another app", () => {
    expect(isIosInAppBrowser(SAFARI)).toBe(false);
    expect(isIosInAppBrowser(MESSENGER)).toBe(true);
    expect(isIosInAppBrowser(WEBVIEW)).toBe(true);
  });
  it("knows an iOS too old for a Home Screen app that notifies", () => {
    expect(isIosTooOld(SAFARI)).toBe(false);
    expect(isIosTooOld(SAFARI.replace("18_6", "16_4"))).toBe(false);
    expect(isIosTooOld(SAFARI.replace("18_6", "16_3"))).toBe(true);
    expect(isIosTooOld(SAFARI.replace("18_6", "15_8"))).toBe(true);
  });
});

describe("carrying an invitation to the Home Screen app", () => {
  const token = "A".repeat(64);
  it("finds the OM link in what was pasted, and nothing else", () => {
    expect(isOmFragment(`#invite/${token}`)).toBe(true);
    expect(fragmentFromPaste(`Chat with me on OM https://om.example/#invite/${token}`)).toBe(`#invite/${token}`);
    expect(fragmentFromPaste("https://om.example/#about")).toBeNull();
    expect(fragmentFromPaste("hello")).toBeNull();
  });

  it("opens the copied invite on one tap", async () => {
    const onOpened = vi.fn();
    render(createElement(PasteInvite, { onOpened, read: () => Promise.resolve(`https://om.example/#invite/${token}`) }));
    await userEvent.click(screen.getByRole("button", { name: iosPasteCopy.button }));
    await vi.waitFor(() => { expect(onOpened).toHaveBeenCalledTimes(1); });
    expect(window.location.hash).toBe(`#invite/${token}`);
  });

  it("offers a box where the clipboard can't be read, and says when the words hold no invite", async () => {
    const onOpened = vi.fn();
    render(createElement(PasteInvite, { onOpened, read: () => Promise.reject(new Error("denied")) }));
    await userEvent.click(screen.getByRole("button", { name: iosPasteCopy.button }));
    const box = await screen.findByLabelText(iosPasteCopy.label);
    await userEvent.type(box, "not a link");
    await userEvent.click(screen.getByRole("button", { name: iosPasteCopy.open }));
    expect(screen.getByRole("alert").textContent).toBe(iosPasteCopy.bad);
    await userEvent.clear(box);
    await userEvent.type(box, `https://om.example/#invite/${token}`);
    await userEvent.click(screen.getByRole("button", { name: iosPasteCopy.open }));
    expect(onOpened).toHaveBeenCalledTimes(1);
  });
});
