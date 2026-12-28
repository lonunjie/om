// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from "vitest";
import { driveProfile, driveReturn, handleDriveReturn, revokeDrive, signInDrive, type SignInPorts } from "./google";

const env = { VITE_OM_GOOGLE_CLIENT_ID: "client", VITE_OM_GOOGLE_AUTHORIZE_URL: "https://auth.example/a", VITE_OM_GOOGLE_REVOKE_URL: "https://auth.example/r", VITE_OM_GOOGLE_API_URL: "https://api.example" };
const made = driveProfile(env, "https://app.example");
if (!made) throw new Error("no profile");
const profile = made;

/** The two windows and the channel between them. */
function windows(answer: (state: string) => string | null): { ports: SignInPorts; opened: string[] } {
  const listeners: ((e: MessageEvent) => void)[] = [];
  const opened: string[] = [];
  const ports: SignInPorts = {
    now: () => 1000,
    channel: () => ({ addEventListener: (_: string, f: unknown) => { listeners.push(f as (e: MessageEvent) => void); }, close: () => undefined }),
    open: (url) => {
      opened.push(url);
      const back = answer(new URL(url).searchParams.get("state") ?? "");
      if (back === null) return null;
      queueMicrotask(() => {
        handleDriveReturn(back, () => undefined, () => ({ postMessage: (data: unknown) => { for (const f of listeners) f({ data } as MessageEvent); }, close: () => undefined }));
      });
      return {};
    },
  };
  return { ports, opened };
}

describe("signing in to Google for Drive", () => {
  it("is offered only with a client ID and every endpoint", () => {
    expect(profile.redirectUri).toBe("https://app.example/");
    expect(driveProfile({ ...env, VITE_OM_GOOGLE_CLIENT_ID: "" }, "https://app.example")).toBeUndefined();
    expect(driveProfile({ ...env, VITE_OM_GOOGLE_API_URL: "http://api.example" }, "https://app.example")).toBeUndefined();
  });

  it("asks for its own files only and takes the hour-long token from the other window", async () => {
    const w = windows((state) => `https://app.example/#state=${state}&access_token=tok&expires_in=3599&token_type=Bearer`);
    expect(await signInDrive(profile, w.ports)).toEqual({ token: "tok", expiresAt: 3_600_000 });
    const asked = new URL(w.opened[0] ?? "").searchParams;
    expect(asked.get("scope")).toMatch(/\/auth\/drive\.file$/);
    expect(asked.get("response_type")).toBe("token");
    expect(asked.get("redirect_uri")).toBe("https://app.example/");
  });

  it("gives nothing when the person says no or the window is blocked", async () => {
    expect(await signInDrive(profile, windows((state) => `https://app.example/#state=${state}&error=access_denied`).ports)).toBeNull();
    expect(await signInDrive(profile, windows(() => null).ports)).toBeNull();
  });

  it("takes the token out of the address at once, and leaves other addresses alone", () => {
    const replace = vi.fn();
    const posted: unknown[] = [];
    const channel = () => ({ postMessage: (d: unknown) => { posted.push(d); }, close: () => undefined });
    expect(handleDriveReturn("https://app.example/#state=drive~1&access_token=tok&expires_in=10", replace, channel)).toBe(true);
    expect(replace).toHaveBeenCalledWith("/");
    expect(posted).toHaveLength(1);
    for (const other of ["https://app.example/#invite=x", "https://app.example/#access_token=tok&state=other", "https://app.example/?state=drive~1&access_token=tok"]) {
      expect(driveReturn(other)).toBeNull();
    }
  });

  it("revokes without reading an answer, and a failure is not an error", async () => {
    const send = vi.fn().mockRejectedValue(new Error("offline"));
    await revokeDrive(profile, "tok", send);
    expect(send).toHaveBeenCalledWith("https://auth.example/r", expect.objectContaining({ method: "POST", mode: "no-cors" }));
  });
});
