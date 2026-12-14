// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import {
  ADMISSION_HEADER, HomeError, MEDIA_SFU_PATHS, MEDIA_SFU_ROOM_HEADER, decodeSfuRevoke, decodeSfuRoomRequest, encodeHomeError, encodeSfuOk, encodeSfuPullReply,
  encodeSfuRoom, encodeSfuTracks, toBase64Url,
} from "@om/home-wire";
import { createSfuOwnerClient, createSfuParticipantClient, isPrivateOrigin, SfuError } from "./media-sfu";

const HOME = "https://home.example";
const room = new Uint8Array(16).fill(4);
const seat = new Uint8Array(32).fill(6);

describe("forwarding seat client (ADR-0305 rule 2)", () => {
  it("refuses a Home on this computer or a private network (call review C-2, second guard)", () => {
    for (const origin of ["https://localhost", "https://printer.local", "https://router.lan", "https://10.0.0.1", "https://127.0.0.1",
      "https://172.20.1.1", "https://192.168.1.1", "https://169.254.169.254", "https://100.64.0.1", "https://0.0.0.0", "https://[::1]",
      "https://[fd00::1]", "https://[fe80::1]", "https://[::ffff:10.0.0.1]", "not a url"]) {
      expect(isPrivateOrigin(origin), origin).toBe(true);
    }
    for (const origin of ["https://home.example", "https://8.8.8.8", "https://172.32.0.1", "https://[2606:4700::1]"]) {
      expect(isPrivateOrigin(origin), origin).toBe(false);
    }
    const http = { fetch: () => Promise.reject(new Error("never")), timeoutMs: 1000 };
    expect(createSfuParticipantClient("https://192.168.1.1", room, seat, http)).toBeUndefined();
    expect(createSfuParticipantClient("http://home.example", room, seat, http)).toBeUndefined();
    expect(createSfuParticipantClient("https://home.example/path", room, seat, http)).toBeUndefined();
  });

  it("sends the seat as the bearer header and the room in its own header, never in the URL and never the admission secret", async () => {
    const seen: Request[] = [];
    const client = createSfuParticipantClient(HOME, room, seat, {
      timeoutMs: 1000,
      admission: new Uint8Array(32).fill(9),
      fetch: (i, init) => {
        const req = new Request(i, init);
        seen.push(req);
        const path = new URL(req.url).pathname;
        const body = path === MEDIA_SFU_PATHS.tracks ? encodeSfuTracks([{ track: { index: 1, serial: 2 }, kind: 1 }]) : encodeSfuPullReply({ pulled: [{ track: { index: 1, serial: 2 }, mid: "1" }] });
        return Promise.resolve(new Response(body as Uint8Array<ArrayBuffer>, { headers: { "content-type": "application/cbor" } }));
      },
    });
    seat.fill(0); // the caller clears Core's copy; the client keeps its own
    expect(await client?.tracks()).toEqual([{ track: { index: 1, serial: 2 }, kind: 1 }]);
    expect(await client?.pull([{ track: { index: 1, serial: 2 } }])).toEqual({ pulled: [{ track: { index: 1, serial: 2 }, mid: "1" }] });
    for (const req of seen) {
      expect(req.headers.get("authorization")).toBe(`Bearer ${toBase64Url(new Uint8Array(32).fill(6))}`);
      expect(req.headers.get(MEDIA_SFU_ROOM_HEADER)).toBe(toBase64Url(room));
      expect(req.headers.get(ADMISSION_HEADER)).toBeNull();
      expect(new URL(req.url).search).toBe("");
    }
  });

  it("says when the host's allowance is spent", async () => {
    const client = createSfuParticipantClient(HOME, room, new Uint8Array(32).fill(1), {
      timeoutMs: 1000,
      fetch: () => Promise.resolve(new Response(encodeHomeError(new HomeError("quota")) as Uint8Array<ArrayBuffer>, { status: 429, headers: { "content-type": "application/cbor" } })),
    });
    await expect(client?.pull([{ track: { index: 1, serial: 2 } }])).rejects.toEqual(new SfuError("quota"));
  });
});

describe("forwarding room owner client (ADR-0305 rule 1)", () => {
  const admission = new Uint8Array(32).fill(9);
  const never = { fetch: () => Promise.reject(new Error("never")), timeoutMs: 1000 };

  it("exists only with the admission secret, for an https origin on the public internet", () => {
    expect(createSfuOwnerClient(HOME, never)).toBeUndefined();
    expect(createSfuOwnerClient("https://192.168.1.1", { ...never, admission })).toBeUndefined();
    expect(createSfuOwnerClient("http://home.example", { ...never, admission })).toBeUndefined();
    expect(createSfuOwnerClient(HOME, { ...never, admission })?.home).toBe(HOME);
  });

  it("creates and revokes with owner admission, and maps a spent allowance to quota", async () => {
    const seen: Request[] = [];
    let quota = false;
    const now = Math.floor(Date.now() / 1000);
    const client = createSfuOwnerClient(HOME, {
      timeoutMs: 1000, admission,
      fetch: async (i, init) => {
        const req = new Request(i, init);
        seen.push(req);
        const body = new Uint8Array(await req.clone().arrayBuffer());
        if (quota) return new Response(encodeHomeError(new HomeError("quota")) as Uint8Array<ArrayBuffer>, { status: 429, headers: { "content-type": "application/cbor" } });
        if (new URL(req.url).pathname === MEDIA_SFU_PATHS.rooms) {
          const { seats } = decodeSfuRoomRequest(body);
          const capabilities = Array.from({ length: seats }, (_, k) => new Uint8Array(32).fill(k + 1));
          return new Response(encodeSfuRoom({ roomId: room, capabilities, expiresAt: now + 3600 }, now) as Uint8Array<ArrayBuffer>, { headers: { "content-type": "application/cbor" } });
        }
        expect(decodeSfuRevoke(body).indexes).toEqual([1, 3]);
        return new Response(encodeSfuOk() as Uint8Array<ArrayBuffer>, { headers: { "content-type": "application/cbor" } });
      },
    });
    const created = await client?.create(3);
    expect(created?.capabilities.length).toBe(3);
    expect(created?.expiresAt).toBe(now + 3600);
    await client?.revoke(room, [3, 1]);
    for (const req of seen) {
      expect(req.headers.get(ADMISSION_HEADER)).toBe(toBase64Url(admission));
      expect(req.headers.get("authorization")).toBeNull();
    }
    quota = true;
    await expect(client?.create(2)).rejects.toEqual(new SfuError("quota"));
  });
});
