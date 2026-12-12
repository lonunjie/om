#!/usr/bin/env python3
"""ADR-0305 om.media.sfu.v1 Home bodies: test vectors. Feasibility evidence, not product code.

Written independently of the TypeScript codec (packages/om-home-wire/src/media-sfu.ts), with the V-005 canonical CBOR
encoder. Each vector names its CDDL root (spec/cddl/media-sfu.cddl), the verdict both CDDL tools must give (`cddl`) and
the verdict the codec must give (`codec`: accept or reject). Semantic cases are CDDL-valid but refused by the codec.

gen_media_sfu_vectors.py OUT.json
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "verification/prototypes/v005-encoding/gen"))
from gen_vectors import raw  # noqa: E402

NOW = 1_800_000_000  # POSIX seconds every vector is checked against
HOUR = 3600


def det(label: str, n: int) -> bytes:
    out, i = b"", 0
    while len(out) < n:
        out += hashlib.sha256(f"OM-MEDIA-SFU-VECTOR|{label}|{i}".encode()).digest(); i += 1
    return out[:n]


def B(b: bytes) -> dict:
    return {"$bytes": b.hex()}


def M(*pairs) -> dict:
    return {"$map": [list(p) for p in pairs]}


ROOM = B(det("room", 16))
REQ = B(det("request", 16))
OFFER = "v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\n"
ANSWER = "v=0\r\no=- 3 4 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\n"


def caps(n: int, label: str = "cap") -> list:
    return [B(det(f"{label}{i}", 32)) for i in range(n)]


def tid(index: int, serial: int) -> dict:
    return M((0, index), (1, serial))


vectors: list[dict] = []


def vec(vid: str, root: str, value, cddl: str, codec: str, raw_hex: str | None = None):
    vectors.append({"id": vid, "root": root, "hex": raw_hex or raw(value).hex(), "cddl": cddl, "codec": codec})


def ok(vid, root, value):
    vec(vid, root, value, "valid", "accept")


def semantic(vid, root, value):
    vec(vid, root, value, "valid", "reject")


def bad(vid, root, value):
    vec(vid, root, value, "invalid", "reject")


# ---- owner ----
R = "media-sfu-room-request"
ok("room-request/min", R, M((0, 1), (1, REQ), (2, 2)))
ok("room-request/max", R, M((0, 1), (1, REQ), (2, 64)))
bad("room-request/one-seat", R, M((0, 1), (1, REQ), (2, 1)))
bad("room-request/65-seats", R, M((0, 1), (1, REQ), (2, 65)))
bad("room-request/version-2", R, M((0, 2), (1, REQ), (2, 4)))
bad("room-request/short-id", R, M((0, 1), (1, B(det("request", 15))), (2, 4)))
bad("room-request/unknown-key", R, M((0, 1), (1, REQ), (2, 4), (3, 0)))
bad("room-request/missing-seats", R, M((0, 1), (1, REQ)))
vec("room-request/non-canonical-order", R, None, "valid", "reject",
    raw({"$rawmap": [[1, REQ], [0, 1], [2, 4]]}).hex())
vec("room-request/non-minimal-seats", R, None, "valid", "reject",
    raw({"$rawmap": [[0, 1], [1, REQ], [2, {"$nonmin": 4, "w": 2}]]}).hex())

R = "media-sfu-room"
ok("room/two", R, M((0, 1), (1, ROOM), (2, caps(2)), (3, NOW + HOUR)))
ok("room/sixty-four-twelve-hours", R, M((0, 1), (1, ROOM), (2, caps(64)), (3, NOW + 12 * HOUR)))
semantic("room/expired", R, M((0, 1), (1, ROOM), (2, caps(2)), (3, NOW)))
semantic("room/over-twelve-hours", R, M((0, 1), (1, ROOM), (2, caps(2)), (3, NOW + 12 * HOUR + 1)))
semantic("room/repeated-capability", R, M((0, 1), (1, ROOM), (2, caps(1) + caps(1)), (3, NOW + HOUR)))
bad("room/one-capability", R, M((0, 1), (1, ROOM), (2, caps(1)), (3, NOW + HOUR)))
bad("room/65-capabilities", R, M((0, 1), (1, ROOM), (2, caps(65)), (3, NOW + HOUR)))
bad("room/short-capability", R, M((0, 1), (1, ROOM), (2, [B(det("c", 31)), B(det("d", 32))]), (3, NOW + HOUR)))

R = "media-sfu-revoke"
ok("revoke/one", R, M((0, 1), (1, ROOM), (2, [3])))
ok("revoke/many", R, M((0, 1), (1, ROOM), (2, [1, 2, 63])))
semantic("revoke/unsorted", R, M((0, 1), (1, ROOM), (2, [2, 1])))
semantic("revoke/repeated", R, M((0, 1), (1, ROOM), (2, [2, 2])))
bad("revoke/none", R, M((0, 1), (1, ROOM), (2, [])))
bad("revoke/index-64", R, M((0, 1), (1, ROOM), (2, [64])))

R = "media-sfu-add"
ok("add/one", R, M((0, 1), (1, ROOM), (2, 1)))
ok("add/62", R, M((0, 1), (1, ROOM), (2, 62)))
bad("add/zero", R, M((0, 1), (1, ROOM), (2, 0)))
bad("add/63", R, M((0, 1), (1, ROOM), (2, 63)))

R = "media-sfu-added"
ok("added/two-from-4", R, M((0, 1), (1, 4), (2, caps(2, "new"))))
semantic("added/past-64", R, M((0, 1), (1, 63), (2, caps(2, "new"))))
semantic("added/index-0", R, M((0, 1), (1, 0), (2, caps(1, "new"))))
bad("added/none", R, M((0, 1), (1, 4), (2, [])))

R = "media-sfu-room-ref"
ok("room-ref", R, M((0, 1), (1, ROOM)))
bad("room-ref/long-id", R, M((0, 1), (1, B(det("room", 17)))))

R = "media-sfu-expiry"
ok("expiry", R, M((0, 1), (1, NOW + 2 * HOUR)))
semantic("expiry/past", R, M((0, 1), (1, NOW - 1)))
semantic("expiry/over-twelve-hours", R, M((0, 1), (1, NOW + 13 * HOUR)))

# ---- participant ----
R = "media-sfu-session"
ok("session/listen-only", R, M((0, 1), (1, OFFER), (2, [])))
ok("session/audio-video", R, M((0, 1), (1, OFFER), (2, [M((0, "0"), (1, 1)), M((0, "1"), (1, 2))])))
semantic("session/repeated-mid", R, M((0, 1), (1, OFFER), (2, [M((0, "0"), (1, 1)), M((0, "0"), (1, 2))])))
bad("session/empty-sdp", R, M((0, 1), (1, ""), (2, [])))
bad("session/long-sdp", R, M((0, 1), (1, "v" * 16385), (2, [])))
bad("session/kind-3", R, M((0, 1), (1, OFFER), (2, [M((0, "0"), (1, 3))])))
bad("session/long-mid", R, M((0, 1), (1, OFFER), (2, [M((0, "m" * 17), (1, 1))])))
bad("session/nine-tracks", R, M((0, 1), (1, OFFER), (2, [M((0, str(i)), (1, 1)) for i in range(9)])))

R = "media-sfu-session-reply"
ok("session-reply/two", R, M((0, 1), (1, ANSWER), (2, [M((0, "0"), (1, tid(5, 0))), M((0, "1"), (1, tid(5, 1)))])))
semantic("session-reply/repeated-track", R, M((0, 1), (1, ANSWER), (2, [M((0, "0"), (1, tid(5, 0))), M((0, "1"), (1, tid(5, 0)))])))
semantic("session-reply/mixed-index", R, M((0, 1), (1, ANSWER), (2, [M((0, "0"), (1, tid(5, 0))), M((0, "1"), (1, tid(6, 1)))])))
bad("session-reply/serial-65536", R, M((0, 1), (1, ANSWER), (2, [M((0, "0"), (1, tid(5, 65536)))])))

R = "media-sfu-tracks"
ok("tracks/empty", R, M((0, 1), (1, [])))
ok("tracks/three", R, M((0, 1), (1, [M((0, tid(0, 0)), (1, 1)), M((0, tid(0, 1)), (1, 2)), M((0, tid(2, 0)), (1, 1))])))
semantic("tracks/repeated", R, M((0, 1), (1, [M((0, tid(0, 0)), (1, 1)), M((0, tid(0, 0)), (1, 2))])))
bad("tracks/index-64", R, M((0, 1), (1, [M((0, tid(64, 0)), (1, 1))])))

R = "media-sfu-pull"
ok("pull/audio", R, M((0, 1), (1, [M((0, tid(0, 0)))])))
ok("pull/video-720p", R, M((0, 1), (1, [M((0, tid(0, 1)), (1, 2))])))
ok("pull/sixteen", R, M((0, 1), (1, [M((0, tid(i, 0)), (1, 1)) for i in range(16)])))
semantic("pull/repeated", R, M((0, 1), (1, [M((0, tid(0, 1)), (1, 1)), M((0, tid(0, 1)), (1, 2))])))
bad("pull/none", R, M((0, 1), (1, [])))
bad("pull/seventeen", R, M((0, 1), (1, [M((0, tid(i, 0))) for i in range(17)])))
bad("pull/layer-3", R, M((0, 1), (1, [M((0, tid(0, 1)), (1, 3))])))

R = "media-sfu-pull-reply"
ok("pull-reply/no-sdp", R, M((0, 1), (1, [M((0, tid(0, 0)), (1, "2"))])))
ok("pull-reply/with-offer", R, M((0, 1), (1, [M((0, tid(0, 0)), (1, "2")), M((0, tid(0, 1)), (1, "3"))]), (2, OFFER)))
semantic("pull-reply/repeated-mid", R, M((0, 1), (1, [M((0, tid(0, 0)), (1, "2")), M((0, tid(0, 1)), (1, "2"))])))
bad("pull-reply/none", R, M((0, 1), (1, [])))

R = "media-sfu-renegotiate"
ok("renegotiate", R, M((0, 1), (1, ANSWER)))
bad("renegotiate/missing-sdp", R, M((0, 1)))

R = "media-sfu-close"
ok("close/two", R, M((0, 1), (1, ["0", "1"])))
semantic("close/repeated", R, M((0, 1), (1, ["0", "0"])))
bad("close/none", R, M((0, 1), (1, [])))

R = "media-sfu-ok"
ok("ok", R, M((0, 1)))
bad("ok/extra", R, M((0, 1), (1, 0)))

doc = {"description": "ADR-0305 om.media.sfu.v1 Home bodies (spec/cddl/media-sfu.cddl)", "now": NOW, "vectors": vectors}
Path(sys.argv[1]).write_text(json.dumps(doc, indent=1, sort_keys=True) + "\n")
print(f"{len(vectors)} vectors", file=sys.stderr)
