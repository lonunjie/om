// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CallView } from "@om/platform-api";
import type { HostBridge } from "@om/web-platform";
import { useHostCalls } from "./hostCalls";

const base = {
  callSessionId: "c1", conversationId: "x", media: "audio", state: "incoming", outgoing: false,
  reason: null, localMediaFlags: 0, peerMediaFlags: 0,
} as unknown as CallView;

function host() {
  const heard = new Map<string, () => void>();
  const request = vi.fn((op: string) => Promise.resolve<Record<string, unknown>>(
    op === "call.audio" ? { choice: true } : op === "call.action" ? { action: "answer", id: "c1" } : {},
  ));
  const bridge: HostBridge = { request, on: (event, listener) => { heard.set(event, listener); return () => { heard.delete(event); }; } };
  return { bridge, request, heard };
}

const calls = (view: CallView | null, holdsMedia = false) => ({ view, pending: false, holdsMedia, answer: vi.fn(), end: vi.fn() });

describe("useHostCalls", () => {
  it("rings the host for an incoming call, answers from the notification and reports a missed one", async () => {
    const h = host();
    const first = calls(base);
    const hook = renderHook(({ c }) => useHostCalls(c, "Alice", h.bridge), { initialProps: { c: first } });
    expect(h.request).toHaveBeenCalledWith("call.ring", expect.objectContaining({ id: "c1", name: "Alice" }));
    await act(async () => { h.heard.get("call")?.(); await Promise.resolve(); });
    expect(first.answer).toHaveBeenCalledWith("audio");
    hook.rerender({ c: calls({ ...base, state: "ended", reason: "canceled" }) });
    expect(h.request).toHaveBeenCalledWith("call.ringStop", expect.objectContaining({ missed: { title: expect.any(String) as string, text: expect.any(String) as string } }));
  });

  it("starts a voice call at the ear, a video call on the speaker, and lets the person change it", async () => {
    const h = host();
    const active = { ...base, state: "active", localMediaFlags: 1 } as CallView;
    const hook = renderHook(({ c }) => useHostCalls(c, "Alice", h.bridge), { initialProps: { c: calls(active, true) } });
    await waitFor(() => { expect(hook.result.current?.on).toBe(false); });
    act(() => { hook.result.current?.toggle(); });
    expect(h.request).toHaveBeenLastCalledWith("call.audio", { active: true, speaker: true });
    hook.rerender({ c: calls({ ...active, callSessionId: "c2", peerMediaFlags: 2 }, true) });
    await waitFor(() => { expect(h.request).toHaveBeenLastCalledWith("call.audio", { active: true, speaker: true }); });
    hook.rerender({ c: calls(null) });
    expect(h.request).toHaveBeenLastCalledWith("call.audio", { active: false });
  });

  it("does nothing without a host", () => {
    const hook = renderHook(() => useHostCalls(calls(base, true), "Alice", undefined));
    expect(hook.result.current).toBeUndefined();
  });
});
