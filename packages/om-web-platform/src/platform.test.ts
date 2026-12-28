import { describe, expect, it, vi } from "vitest";
import { degrade, describeLimits, requireCapability } from "@om/platform-api";
import type { CapabilityState } from "@om/platform-api";
import type { FileLike, RegistrationLike, WebEnv } from "./env";
import { createWebPlatform, mapHrefFor } from "./platform";

const { decodeExpressiveAsset } = vi.hoisted(() => ({ decodeExpressiveAsset: vi.fn() }));
vi.mock("./expressive/driver", () => ({ decodeExpressiveAsset }));

const spies = () => ({
  requestPermission: vi.fn(() => Promise.resolve("granted" as const)),
  getUserMedia: vi.fn(() => Promise.resolve({ getTracks: () => [] })),
  select: vi.fn(() => Promise.resolve([])),
  showOpenFilePicker: vi.fn(() => Promise.resolve([])),
  share: vi.fn(() => Promise.resolve()),
  writeText: vi.fn(() => Promise.resolve()),
  vibrate: vi.fn(() => true),
  subscribe: vi.fn(),
  getNotifications: vi.fn(() => Promise.resolve([])),
});

interface Opts {
  push?: boolean; share?: boolean; picker?: boolean; input?: boolean; getNotifications?: boolean;
  media?: boolean; contacts?: boolean; vibrate?: boolean;
}

function fakeEnv(o: Opts, s = spies()): WebEnv {
  const reg: RegistrationLike = { pushManager: { subscribe: s.subscribe, getSubscription: () => Promise.resolve(null) } };
  return {
    navigator: {
      onLine: true,
      ...(o.share ? { share: s.share } : {}),
      ...(o.vibrate ? { vibrate: s.vibrate } : {}),
      clipboard: { writeText: s.writeText },
      ...(o.media ? { mediaDevices: { getUserMedia: s.getUserMedia } } : {}),
      ...(o.push || o.getNotifications ? { serviceWorker: { ready: Promise.resolve(reg) } } : {}),
      ...(o.contacts ? { contacts: { select: s.select } } : {}),
    },
    ...(o.push ? { PushManager: {}, Notification: { permission: "default" as const, requestPermission: s.requestPermission } } : {}),
    ...(o.getNotifications ? { ServiceWorkerRegistration: { prototype: { getNotifications: s.getNotifications } } } : {}),
    ...(o.picker ? { showOpenFilePicker: s.showOpenFilePicker } : {}),
    ...(o.input ? { document: { visibilityState: "visible", createElement: () => { throw new Error("not called while probing"); } } } : {}),
    indexedDB: {},
    crypto: { subtle: {} },
  };
}

describe("UI-02: missing APIs", () => {
  const platform = createWebPlatform({});
  it("reports unavailable without throwing and degrades explicitly", () => {
    const report = platform.capabilities();
    for (const f of ["push", "share", "files", "camera", "microphone", "notificationRemoval", "haptics", "contactsLocal"] as const) {
      expect(report.families[f].state).toBe("unavailable");
      expect(requireCapability(report, f)).toMatchObject({ ok: false });
      expect(platform[f]().state).toBe("unavailable");
    }
    expect(report.backgroundPush).toBe("none");
    expect(report.localContacts).toBe("unavailable");
    expect(degrade(report, "share", { available: () => "native", unavailable: () => "none" })).toBe("none");
  });
  it("sensitive clipboard writes fail closed", async () => {
    const p = createWebPlatform(fakeEnv({}));
    const c = p.clipboard();
    expect(c.state).toBe("partial");
    if (c.state === "unavailable") throw new Error("expected api");
    expect(await c.api.write("secret", { sensitive: true })).toBe("sensitive_unsupported");
  });
  it("keeps expressive media off by default", () => {
    expect(platform.capabilities().families.expressiveMedia).toEqual({ state: "unavailable", detail: "feature_disabled" });
    expect(platform.expressiveMedia()).toEqual({ state: "unavailable", detail: "feature_disabled" });
  });
  it("probes without invoking the decoder and applies system Reduced Motion at decode", async () => {
    vi.stubGlobal("Worker", vi.fn());
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    try {
      const enabled = createWebPlatform({}, { expressiveMedia: true });
      expect(enabled.capabilities().families.expressiveMedia.state).toBe("partial");
      const capability = enabled.expressiveMedia();
      if (capability.state === "unavailable") throw new Error("expected decoder capability");
      expect(decodeExpressiveAsset).not.toHaveBeenCalled();
      const asset = {
        kind: "sticker" as const, mediaProfileId: "om.expressive.webp-v1", bytes: new Uint8Array(26),
        facts: { width: 1, height: 1, frames: 1, durationMs: null, encodedSize: 26, totalPixels: 1 },
      };
      decodeExpressiveAsset.mockRejectedValueOnce(new Error("decoder unavailable"));
      expect(await capability.api.decode(asset, { reducedMotion: false })).toEqual({ state: "fallback", reason: "unavailable" });
      expect(decodeExpressiveAsset).toHaveBeenCalledExactlyOnceWith(asset, true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

type Row = [string, Opts, { push: CapabilityState; share: CapabilityState; files: CapabilityState; notificationRemoval: CapabilityState }];
const rows: Row[] = [
  ["macOS Chrome", { push: true, share: true, picker: true, input: true, getNotifications: true, media: true }, { push: "available", share: "available", files: "available", notificationRemoval: "partial" }],
  ["macOS Safari", { push: true, share: true, input: true, getNotifications: true, media: true }, { push: "available", share: "available", files: "partial", notificationRemoval: "partial" }],
  ["macOS Firefox", { push: true, input: true, getNotifications: true, media: true }, { push: "available", share: "unavailable", files: "partial", notificationRemoval: "partial" }],
  ["iOS Safari (tab)", { share: true, input: true, media: true, vibrate: false }, { push: "unavailable", share: "available", files: "partial", notificationRemoval: "unavailable" }],
  ["Android Chrome", { push: true, share: true, input: true, getNotifications: true, media: true, contacts: true, vibrate: true }, { push: "available", share: "available", files: "partial", notificationRemoval: "partial" }],
];

describe("probe table", () => {
  it.each(rows)("%s", (_name, opts, want) => {
    const report = createWebPlatform(fakeEnv(opts)).capabilities();
    expect(report.families.push.state).toBe(want.push);
    expect(report.families.share.state).toBe(want.share);
    expect(report.families.files.state).toBe(want.files);
    expect(report.families.notificationRemoval.state).toBe(want.notificationRemoval);
    expect(report.families.secureSurface.state).toBe("unavailable");
    expect(report.families.backupExclusion.state).toBe("unavailable");
    expect(report.families.inputPrivacy.state).toBe("partial");
    expect(report.backgroundPush).toBe(want.push === "available" ? "webpush" : "none");
    expect(report.localDiscovery).toBe("manual_known_endpoint");
    expect(report.families.externalTransport.state).toBe("unavailable");
    expect(describeLimits(report)).toEqual(expect.arrayContaining(["secure_surface_unavailable", "backup_exclusion_unavailable", "clipboard_sensitive_unsupported"]));
  });
});

describe("probing is side-effect free", () => {
  it("never calls permission-requesting or user-gesture APIs", () => {
    const s = spies();
    const p = createWebPlatform(fakeEnv({ push: true, share: true, picker: true, input: true, getNotifications: true, media: true, contacts: true, vibrate: true }, s));
    p.capabilities();
    for (const k of Object.keys(p) as (keyof typeof p)[]) if (k !== "capabilities") p[k]();
    for (const spy of Object.values(s)) expect(spy).not.toHaveBeenCalled();
  });
});

describe("choosing files through an input", () => {
  it("keeps the input in the page until the person has chosen", async () => {
    const handlers = new Map<string, () => void>();
    let inPage = false;
    const input = {
      type: "", multiple: false, accept: "", hidden: false, files: null as FileLike[] | null,
      click: () => undefined, remove: () => { inPage = false; },
      addEventListener: (e: "change" | "cancel", h: () => void) => { handlers.set(e, h); },
    };
    const files = createWebPlatform({ document: { createElement: () => input, body: { append: () => { inPage = true; } } } }).files();
    if (files.state === "unavailable") throw new Error("expected api");
    const picked = files.api.pick({ multiple: true });
    await Promise.resolve();
    expect(inPage).toBe(true);
    expect(input.hidden).toBe(true);
    input.files = [{ name: "a.jpg", size: 1, type: "image/jpeg", arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)) }];
    handlers.get("change")?.();
    expect((await picked).map((f) => f.name)).toEqual(["a.jpg"]);
    expect(inPage).toBe(false);
  });
});

describe("voice-note recording and one-shot location", () => {
  const stream = () => { const stops: string[] = []; return { stops, s: { getTracks: () => [{ stop: () => { stops.push("t"); } }] } }; };
  class FakeRecorder {
    mimeType = "audio/webm;codecs=opus";
    ondataavailable: ((e: { data: { size: number; type: string; arrayBuffer(): Promise<ArrayBuffer> } }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    static isTypeSupported = (t: string): boolean => t === "audio/webm;codecs=opus";
    start(): void { /* recording */ }
    stop(): void {
      this.ondataavailable?.({ data: { size: 3, type: this.mimeType, arrayBuffer: () => Promise.resolve(Uint8Array.of(1, 2, 3).buffer) } });
      this.onstop?.();
    }
  }
  const env = (st: ReturnType<typeof stream>, over: Partial<WebEnv> = {}): WebEnv => ({ navigator: { mediaDevices: { getUserMedia: () => Promise.resolve(st.s) } }, MediaRecorder: FakeRecorder, ...over });

  it("asks for the microphone only when recording starts, returns the bytes and releases the microphone", async () => {
    const st = stream();
    const getUserMedia = vi.fn(() => Promise.resolve(st.s));
    const p = createWebPlatform({ navigator: { mediaDevices: { getUserMedia } }, MediaRecorder: FakeRecorder });
    const mic = p.microphone();
    if (mic.state === "unavailable") throw new Error("expected api");
    expect(getUserMedia).not.toHaveBeenCalled(); // probing never prompts
    const rec = await mic.api.startRecording();
    if (typeof rec === "string") throw new Error(rec);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    const out = await rec.stop();
    expect([...out.bytes]).toEqual([1, 2, 3]);
    expect(out.mimeType).toBe("audio/webm");
    expect(st.stops).toEqual(["t"]);
  });

  it("cancel drops the recording and releases the microphone; a refused prompt is `denied`", async () => {
    const st = stream();
    const mic = createWebPlatform(env(st)).microphone();
    if (mic.state === "unavailable") throw new Error("expected api");
    const rec = await mic.api.startRecording();
    if (typeof rec === "string") throw new Error(rec);
    rec.cancel();
    expect(st.stops).toEqual(["t"]);
    const denied = createWebPlatform({ navigator: { mediaDevices: { getUserMedia: () => Promise.reject(new Error("NotAllowedError")) } }, MediaRecorder: FakeRecorder }).microphone();
    if (denied.state === "unavailable") throw new Error("expected api");
    expect(await denied.api.startRecording()).toBe("denied");
  });

  it("keeps what was recorded when the browser ended the recording itself (a phone call took the microphone)", async () => {
    const st = stream();
    let takeMicrophone = (): void => undefined;
    class Interrupted extends FakeRecorder {
      over = false;
      constructor() { super(); takeMicrophone = () => { this.stop(); }; }
      override stop(): void { if (this.over) throw new Error("InvalidStateError"); this.over = true; super.stop(); }
    }
    const mic = createWebPlatform(env(st, { MediaRecorder: Interrupted })).microphone();
    if (mic.state === "unavailable") throw new Error("expected api");
    const rec = await mic.api.startRecording();
    if (typeof rec === "string") throw new Error(rec);
    takeMicrophone(); // the browser's own stop
    await (rec as { readonly ended?: Promise<void> }).ended;
    expect([...(await rec.stop()).bytes]).toEqual([1, 2, 3]);
    expect(st.stops).toEqual(["t"]);
  });

  it("a full minute of video, and minutes of speech, fit what a Beacon takes", async () => {
    const asked: { videoBitsPerSecond?: number; audioBitsPerSecond?: number }[] = [];
    class Counting extends FakeRecorder { constructor(_s: unknown, o: (typeof asked)[number] = {}) { super(); asked.push(o); } }
    const p = createWebPlatform(env(stream(), { MediaRecorder: Counting }));
    const [cam, mic] = [p.camera(), p.microphone()];
    if (cam.state === "unavailable" || mic.state === "unavailable") throw new Error("expected api");
    await cam.api.startRecording?.();
    await mic.api.startRecording();
    const size = (o: (typeof asked)[number] | undefined, seconds: number): number => (((o?.videoBitsPerSecond ?? 0) + (o?.audioBitsPerSecond ?? 128_000)) / 8) * seconds;
    expect(size(asked[0], 60)).toBeLessThan(4 * 1024 * 1024 * 0.9);
    expect(size(asked[1], 15 * 60)).toBeLessThan(4 * 1024 * 1024 * 0.9);
  });

  it("without a recorder the microphone family is partial and recording says it failed, honestly", async () => {
    const mic = createWebPlatform({ navigator: { mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [] }) } } }).microphone();
    expect(mic.state).toBe("partial");
    if (mic.state === "unavailable") throw new Error("expected api");
    expect(await mic.api.startRecording()).toBe("failed");
  });

  it("location is a single position in E7 degrees, never a watch; refusal is `denied`", async () => {
    const ok = createWebPlatform({ navigator: { geolocation: { getCurrentPosition: (f: (p: { coords: { latitude: number; longitude: number; accuracy: number } }) => void) => { f({ coords: { latitude: 14.3583, longitude: 121.0, accuracy: 24.6 } }); } } } }).location();
    if (ok.state === "unavailable") throw new Error("expected api");
    expect(await ok.api.current()).toEqual({ latE7: 143583000, lonE7: 1210000000, accuracyM: 25 });
    const no = createWebPlatform({ navigator: { geolocation: { getCurrentPosition: (_f: unknown, e: (x: { code: number }) => void) => { e({ code: 1 }); } } } }).location();
    if (no.state === "unavailable") throw new Error("expected api");
    expect(await no.api.current()).toBe("denied");
    expect(createWebPlatform({}).location().state).toBe("unavailable");
  });
});

describe("local delivery row", () => {
  const conn = (): RTCPeerConnection => { throw new Error("blocked"); };
  it("is unavailable without a peer connection and never constructs one while capabilities are read", () => {
    expect(createWebPlatform(fakeEnv({}), { lan: {} }).capabilities().families.localDelivery).toEqual({ state: "unavailable", detail: "no_peer_connection" });
    const peer = vi.fn(conn);
    const row = createWebPlatform(fakeEnv({}), { lan: { peer } }).capabilities().families.localDelivery;
    expect(row).toEqual({ state: "partial", detail: "not_probed" });
    expect(peer).not.toHaveBeenCalled();
  });

  it("follows the establish attempt: a runtime that cannot establish becomes unavailable and stays so", async () => {
    const platform = createWebPlatform(fakeEnv({}), { lan: { peer: conn } });
    const api = platform.localDelivery();
    if (api.state === "unavailable") throw new Error("expected a probe");
    expect(await api.api.probe()).toBe("unavailable");
    expect(platform.capabilities().families.localDelivery).toEqual({ state: "unavailable", detail: "establish_failed" });
  });
  it("never builds a peer connection when the host's security profile forbids the probe, and a later allowed attempt still runs", async () => {
    let allowed = true;
    const peer = vi.fn(conn);
    const platform = createWebPlatform(fakeEnv({}), { lan: { peer }, lanProbeAllowed: () => allowed });
    const api = platform.localDelivery();
    if (api.state === "unavailable") throw new Error("expected a probe");
    allowed = false;
    expect(platform.capabilities().families.localDelivery).toEqual({ state: "unavailable", detail: "off_by_policy" });
    expect(await api.api.probe()).toBe("unavailable");
    expect(peer).not.toHaveBeenCalled();
    allowed = true;
    expect(platform.capabilities().families.localDelivery).toEqual({ state: "partial", detail: "not_probed" });
    expect(await api.api.probe()).toBe("unavailable");
    expect(peer).toHaveBeenCalled();
  });
});

describe("handing a place to the maps app", () => {
  it("uses geo: on Android, Apple Maps on an iPhone or iPad, and nothing on a computer", () => {
    expect(mapHrefFor("Mozilla/5.0 (Linux; Android 16; Pixel 7)", 5, 145_000_000, 1_210_000_000)).toBe("geo:14.5000000,121.0000000?q=14.5000000,121.0000000");
    expect(mapHrefFor("Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)", 5, -145_000_000, 1)).toBe("maps://?ll=-14.5000000,0.0000001&q=-14.5000000,0.0000001");
    expect(mapHrefFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5, 0, 0)).toContain("maps://");
    expect(mapHrefFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0, 0, 0)).toBeUndefined();
    expect(mapHrefFor("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 0, 0, 0)).toBeUndefined();
  });
});
