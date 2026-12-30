import { hostBridge } from "./host/bridge";
import { hostSaver } from "./host/save";
import type {
  AudioRecording, LocationFix, BackgroundPush, Capability, CapabilityEntry, CapabilityReport, ClipboardWriteResult, FamilyApis,
  FamilyName, LocalContact, LocalContactsMode, LocalDiscoveryMode, PermissionState, PickedFile,
  PlatformAdapter,
} from "@om/platform-api";
import { FAMILY_NAMES, available, partial, unavailable } from "@om/platform-api";
import type { BlobLike, FileLike, MediaStreamLike, WebEnv } from "./env";
import { browserEnv } from "./env";
import { browserLanEnvironment, probeLanChannel } from "./lan/channel";
import type { LanChannelEnvironment } from "./lan/channel";

const isFn = (v: unknown): boolean => typeof v === "function";
const perm = (p: "granted" | "denied" | "default"): PermissionState => (p === "default" ? "prompt" : p);

/**
 * A `geo:` address on Android (the person picks the maps app), the `maps:` address of Apple Maps on an iPhone or iPad (which has no `geo:`
 * handler), and nothing anywhere else: a computer has no phone maps app to hand the point to. Neither is a web address, so no site is asked.
 */
export function mapHrefFor(userAgent: string, maxTouchPoints: number, latE7: number, lonE7: number): string | undefined {
  const at = `${(latE7 / 10_000_000).toFixed(7)},${(lonE7 / 10_000_000).toFixed(7)}`;
  if (/Android/i.test(userAgent)) return `geo:${at}?q=${at}`;
  // An iPad asks for desktop pages and calls itself a Mac; a Mac has no touch screen.
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return `maps://?ll=${at}&q=${at}`;
  return undefined;
}

const toPicked = (f: FileLike): PickedFile => ({
  name: f.name,
  size: f.size,
  mimeType: f.type,
  bytes: async () => new Uint8Array(await f.arrayBuffer()),
  ...(f.slice === undefined ? {} : { slice: async (start: number, end: number) => new Uint8Array(await (f.slice?.(start, end) ?? f).arrayBuffer()) }),
});

function pickViaInput(env: WebEnv, accept: string, multiple: boolean): Promise<readonly PickedFile[]> {
  const input = env.document?.createElement?.("input");
  if (input === undefined) return Promise.resolve([]);
  return new Promise((resolve) => {
    const finish = (picked: readonly PickedFile[]): void => { input.remove?.(); resolve(picked); };
    input.type = "file";
    input.multiple = multiple;
    input.accept = accept;
    input.addEventListener("change", () => { finish(Array.from(input.files ?? []).map(toPicked)); });
    input.addEventListener("cancel", () => { finish([]); });
    // In the page while the person chooses: a browser may let go of an input nothing holds, and then its answer never comes.
    input.hidden = true;
    env.document?.body?.append?.(input);
    input.click();
  });
}

async function mediaAccess(env: WebEnv, kind: "audio" | "video"): Promise<"granted" | "denied"> {
  const devices = env.navigator?.mediaDevices;
  if (devices?.getUserMedia === undefined) return "denied";
  try {
    const stream = await devices.getUserMedia(kind === "audio" ? { audio: true } : { video: true });
    for (const t of stream.getTracks()) t.stop();
    return "granted";
  } catch {
    return "denied";
  }
}

const RECORDER_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"] as const;
const VIDEO_TYPES = ["video/webm;codecs=vp8,opus", "video/mp4", "video/webm"] as const;
// A video message is small and square where the camera allows: a whole minute stays under the 4 MiB a Beacon takes, with room to spare.
const VIDEO_BITS = { videoBitsPerSecond: 440_000, audioBitsPerSecond: 32_000 };
// Speech needs little. A browser's own choice (often 128 kbit/s) passes the same 4 MiB after about four minutes.
const VOICE_BITS = { audioBitsPerSecond: 32_000 };

/** Starts a recording. The permission prompt happens here, at the moment of need, and every track is stopped on every exit path. */
async function startRecording(env: WebEnv, video = false): Promise<(AudioRecording & { readonly preview: unknown; /** Settles when capture is over, also when it ended by itself. */ readonly ended: Promise<void> }) | "denied" | "failed"> {
  const getUserMedia = env.navigator?.mediaDevices?.getUserMedia;
  const Recorder = env.MediaRecorder;
  if (getUserMedia === undefined || Recorder === undefined) return "failed";
  let stream: MediaStreamLike;
  try {
    stream = await getUserMedia.call(env.navigator?.mediaDevices, video ? { audio: true, video: { facingMode: "user", width: { ideal: 480 }, height: { ideal: 480 } } } : { audio: true });
  } catch {
    return "denied";
  }
  const release = (): void => { for (const t of stream.getTracks()) t.stop(); };
  try {
    const mimeType = (video ? VIDEO_TYPES : RECORDER_TYPES).find((t) => Recorder.isTypeSupported?.(t) === true);
    const options = { ...(mimeType === undefined ? {} : { mimeType }), ...(video ? VIDEO_BITS : VOICE_BITS) };
    const rec = new Recorder(stream, options);
    const chunks: BlobLike[] = [];
    let startedAt = Date.now();
    type Recorded = { readonly bytes: Uint8Array; readonly mimeType: string; readonly durationMs: number };
    // Settled once, whether the person stops it or it stops by itself (a phone call took the microphone, it was unplugged):
    // what was recorded until then is kept for `stop`.
    let settle: (r: Recorded | null) => void = () => undefined;
    const recorded = new Promise<Recorded | null>((resolve) => { settle = resolve; });
    let over = false;
    rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    rec.onstop = () => {
      over = true;
      release();
      const durationMs = Date.now() - startedAt;
      const fallback = video ? "video/webm" : "audio/webm";
      const type = (rec.mimeType !== "" ? rec.mimeType : (chunks[0]?.type ?? mimeType ?? fallback)).split(";")[0] ?? fallback;
      Promise.all(chunks.map((c) => c.arrayBuffer())).then((parts) => {
        const bytes = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
        let off = 0;
        for (const p of parts) { bytes.set(new Uint8Array(p), off); off += p.byteLength; }
        settle({ bytes, mimeType: type, durationMs });
      }, () => { settle(null); });
    };
    rec.onerror = () => { over = true; release(); settle(null); };
    startedAt = Date.now();
    rec.start();
    let ended = false;
    return {
      preview: video ? stream : null,
      ended: recorded.then(() => undefined),
      stop: async () => {
        if (ended) throw new Error("already ended");
        ended = true;
        if (!over) { try { rec.stop(); } catch { release(); throw new Error("could not stop"); } }
        const r = await recorded;
        if (r === null || r.bytes.length === 0) throw new Error("nothing recorded");
        return r;
      },
      cancel: () => {
        if (ended) return;
        ended = true;
        rec.ondataavailable = null; rec.onstop = null; rec.onerror = null;
        try { rec.stop(); } catch { /* already stopped */ }
        release();
      },
    };
  } catch {
    release();
    return "failed";
  }
}

const E7 = 10_000_000;

function currentPosition(env: WebEnv): Promise<LocationFix | "denied" | "unavailable"> {
  const geo = env.navigator?.geolocation;
  if (geo === undefined) return Promise.resolve("unavailable");
  return new Promise((resolve) => {
    geo.getCurrentPosition(
      (p) => {
        const fix = { latE7: Math.round(p.coords.latitude * E7), lonE7: Math.round(p.coords.longitude * E7) };
        resolve(Number.isFinite(p.coords.accuracy) && p.coords.accuracy >= 0 ? { ...fix, accuracyM: Math.round(p.coords.accuracy) } : fix);
      },
      (e) => { resolve(e.code === 1 ? "denied" : "unavailable"); },
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 0 },
    );
  });
}

type Builders = { [K in FamilyName]: (env: WebEnv) => Capability<FamilyApis[K]> };

const builders: Omit<Builders, "expressiveMedia" | "localDelivery"> = {
  secureStorage: (env) =>
    env.indexedDB !== undefined && env.crypto?.subtle !== undefined
      ? partial({ protection: "devicevault_wrapped" }, "not_at_rest_sealed_by_os")
      : unavailable("no_indexeddb_or_webcrypto"),

  biometrics: (env) => {
    const check = env.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable;
    return check === undefined
      ? unavailable("no_webauthn")
      : partial({ userVerifyingAvailable: () => env.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.() ?? Promise.resolve(false) });
  },

  push: (env) =>
    env.navigator?.serviceWorker !== undefined && env.PushManager !== undefined && env.Notification !== undefined
      ? available({
          subscribe: async (applicationServerKey) => {
            if (env.Notification?.requestPermission === undefined) return "denied";
            if ((await env.Notification.requestPermission()) !== "granted") return "denied";
            const reg = await env.navigator?.serviceWorker?.ready;
            const sub = await reg?.pushManager?.subscribe({ userVisibleOnly: true, applicationServerKey });
            const p256dh = sub?.getKey("p256dh");
            const auth = sub?.getKey("auth");
            if (sub === undefined || !p256dh || !auth) return "denied";
            return { endpoint: sub.endpoint, p256dh: new Uint8Array(p256dh), auth: new Uint8Array(auth) };
          },
          unsubscribe: async () => {
            const reg = await env.navigator?.serviceWorker?.ready;
            const sub = await reg?.pushManager?.getSubscription();
            return (await sub?.unsubscribe()) ?? false;
          },
        })
      : unavailable("no_serviceworker_pushmanager_or_notification"),

  notifications: (env) =>
    env.Notification === undefined
      ? unavailable("no_notification_api")
      : available({
          permission: () => perm(env.Notification?.permission ?? "denied"),
          requestPermission: async () => perm((await env.Notification?.requestPermission?.()) ?? "denied"),
        }),

  backgroundExecution: (env) =>
    env.navigator?.serviceWorker === undefined
      ? unavailable("no_serviceworker")
      : partial({ mechanism: "service_worker" }, "browser_lifecycle_only"),

  share: (env) => {
    const share = env.navigator?.share;
    // The Android app's WebView has no Web Share: its host opens the system share sheet instead.
    const host = share === undefined ? hostBridge(env) : undefined;
    if (host !== undefined) return available({ share: (content) => host.request("share.send", { ...content }).then(() => "shared" as const, () => "failed" as const) });
    return share === undefined
      ? unavailable("no_navigator_share")
      : available({
          share: async (content) => {
            try {
              await env.navigator?.share?.(content);
              return "shared";
            } catch (e) {
              return e instanceof Error && e.name === "AbortError" ? "cancelled" : "failed";
            }
          },
        });
  },

  openExternal: (env) =>
    env.open === undefined
      ? unavailable("no_window_open")
      : available({ open: (url) => { env.open?.(url, "_blank", "noopener,noreferrer"); } }),

  files: (env) => {
    const api = {
      pick: async (o?: { accept?: readonly string[]; multiple?: boolean }): Promise<readonly PickedFile[]> => {
        const multiple = o?.multiple ?? false;
        if (env.showOpenFilePicker !== undefined) {
          try {
            const handles = await env.showOpenFilePicker({ multiple });
            return await Promise.all(handles.map(async (h) => toPicked(await h.getFile())));
          } catch {
            return [];
          }
        }
        return pickViaInput(env, (o?.accept ?? []).join(","), multiple);
      },
    };
    const host = hostBridge(env);
    const hosted = host === undefined ? api : { ...api, save: hostSaver(host) };
    if (env.showOpenFilePicker !== undefined) return available(hosted);
    return env.document?.createElement === undefined ? unavailable("no_file_input") : partial(hosted, "input_element_fallback");
  },

  camera: (env) =>
    env.navigator?.mediaDevices?.getUserMedia === undefined
      ? unavailable("no_media_devices")
      : available({ requestAccess: () => mediaAccess(env, "video"), ...(env.MediaRecorder === undefined ? {} : { startRecording: () => startRecording(env, true) }) }),

  microphone: (env) =>
    env.navigator?.mediaDevices?.getUserMedia === undefined
      ? unavailable("no_media_devices")
      : env.MediaRecorder === undefined
        ? partial({ requestAccess: () => mediaAccess(env, "audio"), startRecording: () => Promise.resolve("failed" as const) }, "no_media_recorder")
        : available({ requestAccess: () => mediaAccess(env, "audio"), startRecording: () => startRecording(env) }),

  location: (env) =>
    env.navigator?.geolocation === undefined ? unavailable("no_geolocation") : available({ current: () => currentPosition(env) }),

  contactsLocal: (env) =>
    env.navigator?.contacts?.select === undefined
      ? unavailable("no_contact_picker")
      : partial({
          pick: async (): Promise<readonly LocalContact[]> => {
            const rows = (await env.navigator?.contacts?.select?.(["name", "tel"], { multiple: true })) ?? [];
            return rows.map((r) => (r.name?.[0] === undefined ? { tel: r.tel ?? [] } : { name: r.name[0], tel: r.tel ?? [] }));
          },
        }, "user_picked_only"),

  clipboard: (env) =>
    env.navigator?.clipboard?.writeText === undefined
      ? unavailable("no_async_clipboard")
      : partial({
          // Fail closed: a sensitive item is never written to a clipboard we cannot mark.
          write: async (text, options): Promise<ClipboardWriteResult> => {
            if (options.sensitive) return "sensitive_unsupported";
            try {
              await env.navigator?.clipboard?.writeText?.(text);
              return "written";
            } catch {
              return "failed";
            }
          },
        }, "sensitive_unsupported"),

  secureSurface: () => unavailable("web_cannot_block_capture"),
  backupExclusion: () => unavailable("web_cannot_exclude_backup"),

  inputPrivacy: () =>
    partial({
      fieldAttributes: () => ({ spellcheck: "false", autocomplete: "off", autocorrect: "off", autocapitalize: "off" }),
    }, "hints_only"),

  notificationRemoval: (env) =>
    env.ServiceWorkerRegistration !== undefined &&
    isFn((env.ServiceWorkerRegistration.prototype as { getNotifications?: unknown }).getNotifications) &&
    env.navigator?.serviceWorker !== undefined
      ? partial({
          remove: async (tag) => {
            const reg = await env.navigator?.serviceWorker?.ready;
            const list = (await reg?.getNotifications?.(tag === undefined ? undefined : { tag })) ?? [];
            for (const n of list) n.close();
            return list.length;
          },
        }, "os_history_not_cleared")
      : unavailable("no_get_notifications"),

  localDiscovery: () => partial({ mode: "manual_known_endpoint" }, "no_automatic_mdns"),
  callSystemIntegration: () => unavailable("no_native_call_ui"),

  networkHints: (env) =>
    typeof env.navigator?.onLine === "boolean"
      ? available({ isOnline: () => env.navigator?.onLine ?? false })
      : unavailable("no_online_hint"),

  windowSystem: (env) =>
    env.document?.visibilityState === undefined
      ? unavailable("no_visibility_state")
      : available({ visibility: () => (env.document?.visibilityState === "visible" ? "visible" : "hidden") }),

  haptics: (env) =>
    env.navigator?.vibrate === undefined
      ? unavailable("no_vibrate")
      : available({ vibrate: (p) => env.navigator?.vibrate?.(p) ?? false }),

  externalTransport: () => unavailable("web_has_no_sms_transport"),
};

/** Capabilities are decided by feature probes on `env`; never by user agent. Probing builds no persistent state; the local-delivery probe opens two loopback peers on this device, so it runs only on request, and the host decides whether a security profile allows it; `available` from it means this runtime can build the channel, not that another device is reachable. */
export function createWebPlatform(env: WebEnv = browserEnv(), options: { readonly expressiveMedia?: boolean; readonly lan?: LanChannelEnvironment; readonly lanProbeAllowed?: () => boolean } = {}): PlatformAdapter {
  // The local-delivery row comes from a real establish attempt (PLATFORM_CAPABILITY_MATRIX), run once on request and remembered:
  // before it runs the row is `partial` ("not_probed"); a runtime that cannot build a peer connection is `unavailable` at once.
  const lan = options.lan ?? browserLanEnvironment();
  let probed: Promise<"available" | "unavailable"> | undefined;
  let outcome: "available" | "unavailable" | undefined;
  // ADR-0268 decision 3: the host says whether the active security profile allows the probe (never under Hardened or Maximum).
  // When it does not, no peer connection is built and nothing is remembered, so a later allowed attempt still runs.
  const probeAllowed = (): boolean => options.lanProbeAllowed?.() !== false;
  const probe = (): Promise<"available" | "unavailable"> => {
    if (!probeAllowed()) return Promise.resolve("unavailable");
    probed ??= probeLanChannel(lan).then((r) => { outcome = r; return r; });
    return probed;
  };
  const localDelivery = (): Capability<FamilyApis["localDelivery"]> => {
    if (lan.peer === undefined) return unavailable("no_peer_connection");
    if (!probeAllowed()) return unavailable("off_by_policy");
    if (outcome === "unavailable") return unavailable("establish_failed");
    return outcome === "available" ? available({ probe }, "this_device_only") : partial({ probe }, "not_probed");
  };
  const expressiveMedia = (): Capability<FamilyApis["expressiveMedia"]> => {
    if (options.expressiveMedia !== true) return unavailable("feature_disabled");
    if (typeof Worker !== "function") return unavailable("no_media_worker");
    return partial({
      async decode(asset, { reducedMotion }) {
        try {
          const { decodeExpressiveAsset } = await import("./expressive/driver");
          const systemReducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
          return await decodeExpressiveAsset(asset, reducedMotion || systemReducedMotion);
        } catch {
          return { state: "fallback", reason: "unavailable" };
        }
      },
    }, "decoder_support_checked_in_worker");
  };
  const get = <K extends Exclude<FamilyName, "expressiveMedia" | "localDelivery">>(k: K): Capability<FamilyApis[K]> => builders[k](env);
  const entry = (k: FamilyName): CapabilityEntry => {
    const c = k === "expressiveMedia" ? expressiveMedia() : k === "localDelivery" ? localDelivery() : get(k);
    return c.detail === undefined ? { state: c.state } : { state: c.state, detail: c.detail };
  };
  const capabilities = (): CapabilityReport => {
    const families = Object.fromEntries(FAMILY_NAMES.map((k) => [k, entry(k)])) as Record<FamilyName, CapabilityEntry>;
    const backgroundPush: BackgroundPush = families.push.state === "available" ? "webpush" : "none";
    const localDiscovery: LocalDiscoveryMode = get("localDiscovery").state === "unavailable" ? "unavailable" : "manual_known_endpoint";
    const localContacts: LocalContactsMode = families.contactsLocal.state === "unavailable" ? "unavailable" : "read_optional";
    return { families, backgroundPush, localDiscovery, localContacts, callSystemIntegration: families.callSystemIntegration.state !== "unavailable" };
  };
  return {
    capabilities,
    secureStorage: () => get("secureStorage"),
    biometrics: () => get("biometrics"),
    push: () => get("push"),
    notifications: () => get("notifications"),
    backgroundExecution: () => get("backgroundExecution"),
    share: () => get("share"),
    openExternal: () => get("openExternal"),
    files: () => get("files"),
    camera: () => get("camera"),
    microphone: () => get("microphone"),
    location: () => get("location"),
    contactsLocal: () => get("contactsLocal"),
    clipboard: () => get("clipboard"),
    secureSurface: () => get("secureSurface"),
    backupExclusion: () => get("backupExclusion"),
    inputPrivacy: () => get("inputPrivacy"),
    notificationRemoval: () => get("notificationRemoval"),
    localDiscovery: () => get("localDiscovery"),
    localDelivery,
    callSystemIntegration: () => get("callSystemIntegration"),
    networkHints: () => get("networkHints"),
    windowSystem: () => get("windowSystem"),
    haptics: () => get("haptics"),
    externalTransport: () => get("externalTransport"),
    expressiveMedia,
  };
}
