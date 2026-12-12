#!/usr/bin/env python3
"""ADR-0218 call-signal wire vectors, with the ADR-0293 group kinds 7 and 8 and the ADR-0300 kind 9 (frozen 2026-12-12). Feasibility evidence, not product code.

Positive and negative vectors for CallSignal (object type 44, W2) and, in a separate "structs" list, for the nested
CallKeyPackage. It reuses the V-005 generator as a module (positive bytes from the unmodified canonical encoder, negatives
from the same raw emitter). "Semantic" vectors are wire-valid signals that break a per-kind cross-field rule or a
receiver-state rule (call.cddl header); they carry a semantic_rule field and are positives for the codecs.

Usage: gen_call_vectors.py OUT.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(REPO / "verification/prototypes/v005-encoding/gen"))
import gen_vectors as g  # noqa: E402
from gen_vectors import B, M, det, mdel, mset, raw  # noqa: E402

for _t in json.loads((REPO / "spec/registries/om-object-types.json").read_text())["types"]:
    g.TYPES.setdefault(_t["name"], _t)
mget = g.mget
NAME = "CallSignal"
CALL = B(det("call-session", 16))
SECRET = B(det("call-secret", 32))
SDP = B(b"v=0\r\no=- 46117317 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n")
KEYPKG = M([0, SECRET], [1, 1])


def sig(*pairs):
    return g.top(NAME, *sorted(pairs, key=lambda p: p[0]))


def base(kind, seq=0, *extra):
    return sig([2, kind], [3, CALL], [4, seq], *extra)


OFFER = base(1, 0, [5, 1], [6, SDP], [7, KEYPKG])
ANSWER = base(2, 1, [6, SDP], [9, 1])
REJECT = base(3, 1, [8, 1])
END = base(4, 7, [8, 6])
ICE = base(5, 9, [6, SDP])
MEDIA = base(6, 10, [9, 3])
POSITIVES = {
    "offer-voice": OFFER,
    "offer-video": base(1, 0, [5, 2], [6, SDP], [7, KEYPKG]),
    "answer-audio": ANSWER,
    "answer-audio-video": base(2, 1, [6, SDP], [9, 3]),
    "answer-no-media": base(2, 1, [6, SDP], [9, 0]),
    "reject-declined": REJECT,
    "reject-busy": base(3, 1, [8, 2]),
    "end-hangup": END,
    "end-answered-elsewhere": base(4, 2, [8, 3]),
    "end-timeout": base(4, 1, [8, 4]),
    "end-failed": base(4, 3, [8, 5]),
    "end-canceled": base(4, 1, [8, 7]),
    "ice-update": ICE,
    "media-update-video-on": MEDIA,
    "media-update-all-off": base(6, 11, [9, 0]),
    "seq-max": base(6, 4294967295, [9, 1]),
    "sdp-1-byte": base(5, 2, [6, B(b"v")]),
    "sdp-16384-bytes": base(5, 2, [6, B(b"a" * 16384)]),
}
MIN = END

# Group kinds (ADR-0293). The sender is device "a"; its identity comes from the Room MLS message, not the signal.
DEV = {d: det(f"call-device-{d}", 16) for d in "abcdefghijklmnopqrstuvwxyz"}
DEV.update({f"x{i}": det(f"call-device-x{i}", 16) for i in range(64)})
EPOCH = 7
JOIN_KEY = B(det("join-key", 1216))  # OM-Crypto-v1 MLKEM768-X25519 public key length
SALT = B(det("epoch-salt", 32))


def member(d, j=1):
    return M([0, B(DEV[d])], [1, j])


def wrap(d, j=1, enc=False, wk=None):
    pairs = [[0, B(DEV[d])], [1, j], [2, B(wk if wk is not None else det(f"wrap-{d}", 48))]]
    if enc:
        pairs.append([3, B(enc if isinstance(enc, bytes) else det(f"enc-{d}", 1120))])
    return M(*pairs)


def members(*ds):
    return g.setof([member(d) for d in ds])


MEMBERS = g.setof([member("a"), member("b"), member("c", 2)])
KEYEP = M([0, SALT], [1, MEMBERS], [2, [wrap("b", 1, True), wrap("c", 2)]])
JOIN = base(7, 1, [10, 1], [11, JOIN_KEY], [12, 1], [15, EPOCH])
LEAVE = base(7, 5, [10, 1], [12, 2], [15, EPOCH])
KEY = base(8, 2, [10, 1], [13, 1], [14, KEYEP], [15, EPOCH])
BIG_IDS = ["a"] + [f"x{i}" for i in range(24)]
BIG = base(8, 3, [10, 1], [13, 2], [14, M([0, SALT], [1, g.setof([member(d) for d in BIG_IDS])],
                                          [2, [wrap(d, 1, True) for d in BIG_IDS[1:]]])], [15, 2**64 - 1])
# The same 24 wraps with the largest enc the schema allows pass the field checks but not the 32,768-byte limit:
# a sender splits a key_epoch by encoded size, not only by wrap count (ADR-0293 wire freeze).
OVERSIZE = base(8, 3, [10, 1], [13, 2], [14, M([0, SALT], [1, g.setof([member(d) for d in BIG_IDS])],
                                               [2, [wrap(d, 1, det(f"enc-{d}", 2048)) for d in BIG_IDS[1:]]])], [15, EPOCH])
FULL_IDS = ["a"] + [f"x{i}" for i in range(63)]
FULL = base(8, 4, [10, 1], [13, 3], [14, M([0, SALT], [1, g.setof([member(d) for d in FULL_IDS])],
                                           [2, [wrap(d) for d in FULL_IDS[1:25]]])], [15, EPOCH])
POSITIVES.update({
    "participant-update-joined": JOIN,
    "participant-update-joined-with-media": base(7, 1, [9, 3], [10, 1], [11, JOIN_KEY], [12, 1], [15, EPOCH]),
    "participant-update-left": LEAVE,
    "participant-update-rejoin-255": base(7, 9, [10, 255], [11, JOIN_KEY], [12, 1], [15, 0]),
    "participant-update-join-key-32-bytes": base(7, 1, [10, 1], [11, B(det("k", 32))], [12, 1], [15, EPOCH]),
    "participant-update-join-key-2048-bytes": base(7, 1, [10, 1], [11, B(det("k", 2048))], [12, 1], [15, EPOCH]),
    "key-epoch": KEY,
    "key-epoch-no-enc": base(8, 3, [10, 1], [13, 2], [14, M([0, SALT], [1, MEMBERS], [2, [wrap("b"), wrap("c", 2)]])], [15, EPOCH]),
    "key-epoch-generation-max": base(8, 3, [10, 1], [13, 4294967295], [14, KEYEP], [15, EPOCH]),
    "key-epoch-24-wraps-largest-enc-near-size-limit": BIG,
    "key-epoch-64-members": FULL,
    "key-epoch-two-members": base(8, 2, [10, 1], [13, 1], [14, M([0, SALT], [1, members("a", "b")], [2, [wrap("b", 1, True)]])], [15, EPOCH]),
})

# Kind 9 (ADR-0300): one sealed offer, answer or ICE update for one recipient participation. The sealed bytes here are
# deterministic filler; the HPKE known answers live in verification/prototypes/group-call-keys.
PAIR_ENC = B(det("pair-enc", 1120))  # OM-Crypto-v1 MLKEM768-X25519 encapsulation length
PAIR_CT = B(det("pair-ct", 400))


def pair(seq=3, dk=1, recipient=None, enc=PAIR_ENC, ct=PAIR_CT, *extra):
    return base(9, seq, [10, 1], [15, EPOCH], [16, recipient if recipient is not None else member("b")], [17, dk],
                [18, enc], [19, ct], *extra)


PAIR = pair()
POSITIVES.update({
    "pair-description-offer": PAIR,
    "pair-description-answer": pair(4, 2, member("c", 2)),
    "pair-description-ice-update": pair(5, 3),
    "pair-description-enc-32-bytes": pair(6, 3, None, B(det("pair-enc", 32))),
    "pair-description-enc-2048-bytes": pair(6, 3, None, B(det("pair-enc", 2048))),
    "pair-description-sealed-17-bytes": pair(6, 3, None, PAIR_ENC, B(det("pair-ct", 17))),
    "pair-description-sealed-16400-bytes": pair(6, 1, None, PAIR_ENC, B(det("pair-ct", 16400))),
    "pair-description-forward-grant": pair(7, 4, member("c", 2)),
})

LOWER = next(d for d in "bcdefghijklmnopqrstuvwxyz" if DEV[d] < DEV["a"])
HIGHER = next(d for d in "bcdefghijklmnopqrstuvwxyz" if DEV[d] > DEV["a"])

# wire-valid, refused by a one-to-one receiver
SEMANTIC = {
    "offer-without-sdp": (base(1, 0, [5, 1], [7, KEYPKG]), "an offer needs sdp, call_kind and key_package: drop"),
    "offer-without-key-package": (base(1, 0, [5, 1], [6, SDP]), "an offer without a key_package cannot start media: drop"),
    "offer-without-call-kind": (base(1, 0, [6, SDP], [7, KEYPKG]), "an offer needs call_kind: drop"),
    "offer-with-reason": (base(1, 0, [5, 1], [6, SDP], [7, KEYPKG], [8, 1]), "an offer carries no reason: drop"),
    "offer-with-media-flags": (base(1, 0, [5, 1], [6, SDP], [7, KEYPKG], [9, 1]), "an offer carries no media_flags: drop"),
    "answer-without-media-flags": (base(2, 1, [6, SDP]), "an answer needs sdp and media_flags: drop"),
    "answer-with-key-package": (base(2, 1, [6, SDP], [9, 1], [7, KEYPKG]), "the callee never sends a call secret: drop"),
    "reject-with-reason-hangup": (base(3, 1, [8, 6]), "a reject carries declined or busy only: drop"),
    "reject-without-reason": (base(3, 1), "a reject needs a reason: drop"),
    "end-without-reason": (base(4, 1), "an end needs a reason: drop"),
    "end-with-reason-declined": (base(4, 1, [8, 1]), "an end never carries declined or busy: drop"),
    "end-with-sdp": (base(4, 1, [8, 6], [6, SDP]), "an end carries no sdp: drop"),
    "ice-update-without-sdp": (base(5, 2), "an ICE restart needs sdp: drop"),
    "media-update-without-flags": (base(6, 2), "a media_update needs media_flags: drop"),
    "participant-update-in-one-to-one-session": (JOIN, "kinds 7 and 8 travel only as Room MLS application messages: a one-to-one receiver refuses them"),
    "key-epoch-in-one-to-one-session": (KEY, "kinds 7 and 8 travel only as Room MLS application messages: a one-to-one receiver refuses them"),
    "participant-update-without-fields": (base(7, 2), "a participant_update needs join_number, participation and mls_epoch: drop"),
    "key-epoch-without-fields": (base(8, 2), "a key_epoch needs join_number, generation, key_epoch and mls_epoch: drop"),
    "joined-without-join-key": (base(7, 1, [10, 1], [12, 1], [15, EPOCH]), "a participant_update that joins needs join_key: drop"),
    "left-with-join-key": (base(7, 5, [10, 1], [11, JOIN_KEY], [12, 2], [15, EPOCH]), "a participant_update that leaves carries no join_key: drop"),
    "participant-update-with-generation": (base(7, 1, [10, 1], [11, JOIN_KEY], [12, 1], [13, 1], [15, EPOCH]), "a participant_update carries no generation or key_epoch: drop"),
    "participant-update-with-sdp": (base(7, 1, [6, SDP], [10, 1], [11, JOIN_KEY], [12, 1], [15, EPOCH]), "a participant_update carries no sdp: drop"),
    "key-epoch-without-mls-epoch": (base(8, 2, [10, 1], [13, 1], [14, KEYEP]), "a key_epoch needs mls_epoch: drop"),
    "key-epoch-with-participation": (base(8, 2, [10, 1], [12, 1], [13, 1], [14, KEYEP], [15, EPOCH]), "a key_epoch carries no participation or join_key: drop"),
    "key-epoch-mls-epoch-mismatch": (base(8, 2, [10, 1], [13, 1], [14, KEYEP], [15, EPOCH + 1]), "mls_epoch differs from the epoch of the Room message that carried it (epoch 7): drop"),
    "key-epoch-sender-not-in-members": (base(8, 2, [10, 1], [13, 1], [14, M([0, SALT], [1, members("b", "c")], [2, [wrap("b"), wrap("c")]])], [15, EPOCH]), "the sender (device a, join 1) is not in members: drop"),
    "key-epoch-wrap-to-sender": (base(8, 2, [10, 1], [13, 1], [14, M([0, SALT], [1, MEMBERS], [2, [wrap("a"), wrap("b")]])], [15, EPOCH]), "a wrap is addressed to the sender itself: drop"),
    "key-epoch-wrap-recipient-not-member": (base(8, 2, [10, 1], [13, 1], [14, M([0, SALT], [1, MEMBERS], [2, [wrap("b"), wrap("d")]])], [15, EPOCH]), "a wrap's recipient is not in members: drop"),
    "key-epoch-wrap-join-number-not-member": (base(8, 2, [10, 1], [13, 1], [14, M([0, SALT], [1, MEMBERS], [2, [wrap("b"), wrap("c", 1)]])], [15, EPOCH]), "a wrap names a participation (device c, join 1) that is not in members (c is there with join 2): drop"),
    "key-epoch-two-wraps-one-recipient": (base(8, 2, [10, 1], [13, 1], [14, M([0, SALT], [1, MEMBERS], [2, [wrap("b"), wrap("b", 1, False, det("other", 48))]])], [15, EPOCH]), "two wraps share a recipient: drop"),
    "key-epoch-generation-not-higher": (base(8, 6, [10, 1], [13, 1], [14, KEYEP], [15, EPOCH]), "a generation equal to or below the last accepted from this participation (1): drop, no effect"),
    "key-epoch-names-unknown-join": (base(8, 2, [10, 1], [13, 1], [14, M([0, SALT], [1, members("a", "b", "e")], [2, [wrap("b"), wrap("e")]])], [15, EPOCH]), "members name a participation (device e) whose participant_update has not arrived: hold for up to 5 seconds, then drop"),
    "kind-1-to-6-with-group-field": (base(6, 2, [9, 1], [15, EPOCH]), "kinds 1 to 6 forbid keys 10 to 19: drop"),
    "kind-1-to-6-with-pair-field": (base(5, 2, [6, SDP], [17, 3]), "kinds 1 to 6 forbid keys 10 to 19: drop"),
    "participant-update-with-recipient": (base(7, 1, [10, 1], [11, JOIN_KEY], [12, 1], [15, EPOCH], [16, member("b")]), "kinds 7 and 8 forbid keys 16 to 19: drop"),
    "key-epoch-with-sealed-description": (base(8, 2, [10, 1], [13, 1], [14, KEYEP], [15, EPOCH], [19, PAIR_CT]), "kinds 7 and 8 forbid keys 16 to 19: drop"),
    "pair-description-in-one-to-one-session": (PAIR, "kinds 7, 8 and 9 travel only as Room MLS application messages: a one-to-one receiver refuses them"),
    "pair-description-without-fields": (base(9, 2), "a pair_description needs join_number, mls_epoch, recipient, description_kind, description_enc and sealed_description: drop"),
    "pair-description-without-recipient": (base(9, 3, [10, 1], [15, EPOCH], [17, 1], [18, PAIR_ENC], [19, PAIR_CT]), "a pair_description needs a recipient: drop"),
    "pair-description-without-enc": (base(9, 3, [10, 1], [15, EPOCH], [16, member("b")], [17, 1], [19, PAIR_CT]), "a pair_description needs description_enc: drop"),
    "pair-description-without-mls-epoch": (base(9, 3, [10, 1], [16, member("b")], [17, 1], [18, PAIR_ENC], [19, PAIR_CT]), "a pair_description needs mls_epoch: drop"),
    "pair-description-with-sdp": (pair(3, 1, None, PAIR_ENC, PAIR_CT, [6, SDP]), "a pair_description carries its description sealed, never in sdp: drop"),
    "pair-description-with-media-flags": (pair(3, 1, None, PAIR_ENC, PAIR_CT, [9, 1]), "a pair_description carries no media_flags: drop"),
    "pair-description-with-join-key": (pair(3, 1, None, PAIR_ENC, PAIR_CT, [11, JOIN_KEY]), "a pair_description carries no join_key: drop"),
    "pair-description-to-sender": (pair(3, 1, member("a")), "the recipient is the sender's own participation (device a, join 1): drop"),
    "pair-description-to-unknown-participation": (pair(3, 1, member("e")), "the recipient (device e) has no joined participation in this call: drop"),
    "pair-description-mls-epoch-mismatch": (base(9, 3, [10, 1], [15, EPOCH + 1], [16, member("b")], [17, 1], [18, PAIR_ENC], [19, PAIR_CT]), "mls_epoch differs from the epoch of the Room message that carried it (epoch 7): drop"),
    "pair-description-offer-to-lower-device-id": (pair(3, 1, member(LOWER)), f"the recipient (device {LOWER}) has the lower DeviceID, so it offers and the sender (device a) only answers: drop"),
    "pair-description-answer-to-higher-device-id": (pair(3, 2, member(HIGHER)), f"the sender (device a) has the lower DeviceID, so it offers to device {HIGHER} and never answers: drop"),
    "pair-description-does-not-open": (pair(3, 1), "the sealed description does not open under the recipient's join key with this info and aad (filler bytes): drop, no effect"),
    "offer-seq-not-zero": (base(1, 5, [5, 1], [6, SDP], [7, KEYPKG]), "the first signal of a call has seq 0: drop"),
    "replayed-seq": (base(4, 0, [8, 6]), "a seq equal to or below the highest accepted seq of that sender in that call: drop, no effect"),
    "unknown-call-session": (sig([2, 2], [3, B(det("other-call", 16))], [4, 1], [6, SDP], [9, 1]), "no call with this id and the signal is not an offer: drop"),
}


def seat(i, d, j=1):
    return M([0, i], [1, member(d, j)])


ROSTER = g.setof([seat(0, "a"), seat(1, "b"), seat(2, "c", 2)])
GRANT = M([0, "https://om-home.example.workers.dev"], [1, B(det("forward-room", 16))], [2, B(det("seat-cap-b", 32))],
          [3, 1], [4, ROSTER])


def struct_vectors():
    out = []

    def add(suffix, expect, error, value, cddl, struct="CallKeyPackage", note=""):
        b = raw(value) if not isinstance(value, bytes) else value
        out.append({"id": f"{struct}/{suffix}", "struct": struct, "expect": expect, "error": error,
                    "cddl": cddl, "hex": b.hex(), "note": note})

    add("typical", "accept", None, KEYPKG, "valid")
    add("neg/secret-missing", "reject", "missing_field", mdel(KEYPKG, 0), "invalid")
    add("neg/suite-missing", "reject", "missing_field", mdel(KEYPKG, 1), "invalid")
    add("neg/secret-31-bytes", "reject", "value_range", mset(KEYPKG, 0, B(det("x", 31))), "invalid")
    add("neg/secret-33-bytes", "reject", "value_range", mset(KEYPKG, 0, B(det("x", 33))), "invalid")
    add("neg/suite-0", "reject", "value_range", mset(KEYPKG, 1, 0), "invalid")
    add("neg/suite-2", "reject", "value_range", mset(KEYPKG, 1, 2), "invalid")
    add("neg/unknown-key-2", "reject", "unknown_field", mset(KEYPKG, 2, 1), "invalid")
    add("neg/secret-text", "reject", "wrong_type", mset(KEYPKG, 0, "secret"), "invalid")
    add("neg/null-secret", "reject", "null_forbidden", mset(KEYPKG, 0, None), "invalid")
    add("neg/unsorted-keys", "reject", "unsorted_keys", {"$rawmap": [KEYPKG["$map"][1], KEYPKG["$map"][0]]}, "n/a")
    add("neg/trailing-bytes", "reject", "trailing_bytes", raw(KEYPKG) + b"\x00", "n/a")

    # CallForwardGrant (ADR-0305): the sealed plaintext of a pair_description with description_kind 4.
    def fg(suffix, expect, error, value, cddl=None, note=""):
        if cddl is None:
            cddl = "valid" if expect == "accept" else "invalid"
        add(suffix, expect, error, value, cddl, "CallForwardGrant", note)

    fg("typical", "accept", None, GRANT)
    fg("roster-64-seats", "accept", None, mset(GRANT, 4, g.setof([seat(0, "a")] + [seat(i + 1, f"x{i}") for i in range(63)])))
    fg("home-256-chars", "accept", None, mset(GRANT, 0, "https://" + "h" * 236 + ".example.org"))
    fg("index-63", "accept", None, mset(GRANT, 3, 63))
    fg("semantic/home-not-https", "accept", None, mset(GRANT, 0, "http://om-home.example.workers.dev"), "valid",
       "semantic: home must be an https origin with no user, path, query or fragment: drop the grant")
    fg("semantic/home-with-path", "accept", None, mset(GRANT, 0, "https://om-home.example.workers.dev/x"), "valid",
       "semantic: home must be an https origin with no user, path, query or fragment: drop the grant")
    fg("semantic/index-not-in-roster", "accept", None, mset(GRANT, 3, 9), "valid",
       "semantic: the recipient's own index must be a seat in the roster, holding the recipient's participation: drop the grant")
    fg("semantic/two-seats-one-index", "accept", None, mset(GRANT, 4, g.setof([seat(0, "a"), seat(1, "b"), seat(1, "c", 2)])), "valid",
       "semantic: no two seats share an index: drop the grant")
    fg("semantic/one-participation-two-seats", "accept", None, mset(GRANT, 4, g.setof([seat(0, "a"), seat(1, "b"), seat(2, "b")])), "valid",
       "semantic: no participation holds two seats: drop the grant")
    fg("semantic/sender-not-seat-0", "accept", None, mset(GRANT, 4, g.setof([seat(0, "c", 2), seat(1, "b"), seat(2, "a")])), "valid",
       "semantic: seat 0 is the host, the sender of the grant (device a): drop the grant")
    for key, name in ((0, "home"), (1, "room-id"), (2, "capability"), (3, "index"), (4, "roster")):
        fg(f"neg/{name}-missing", "reject", "missing_field", mdel(GRANT, key))
    fg("neg/home-11-chars", "reject", "value_range", mset(GRANT, 0, "https://a.b"))
    fg("neg/home-257-chars", "reject", "value_range", mset(GRANT, 0, "https://" + "h" * 237 + ".example.org"))
    fg("neg/home-bytes", "reject", "wrong_type", mset(GRANT, 0, B(b"https://om-home.example")))
    fg("neg/room-id-15-bytes", "reject", "value_range", mset(GRANT, 1, B(det("r", 15))))
    fg("neg/capability-31-bytes", "reject", "value_range", mset(GRANT, 2, B(det("c", 31))))
    fg("neg/capability-33-bytes", "reject", "value_range", mset(GRANT, 2, B(det("c", 33))))
    fg("neg/index-64", "reject", "value_range", mset(GRANT, 3, 64))
    fg("neg/roster-one-seat", "reject", "value_range", mset(GRANT, 4, [seat(0, "a")]))
    fg("neg/roster-65-seats", "reject", "value_range", mset(GRANT, 4, g.setof([seat(i % 64, f"x{i}") for i in range(63)] + [seat(0, "a"), seat(1, "b")])))
    fg("neg/roster-unsorted", "reject", "set_order", mset(GRANT, 4, list(reversed(ROSTER))), "valid")
    fg("neg/seat-index-64", "reject", "value_range", mset(GRANT, 4, g.setof([seat(0, "a"), seat(64, "b")])))
    fg("neg/seat-member-join-0", "reject", "value_range", mset(GRANT, 4, g.setof([seat(0, "a"), M([0, 1], [1, member("b", 0)])])))
    fg("neg/seat-unknown-key", "reject", "unknown_field", mset(GRANT, 4, g.setof([seat(0, "a"), mset(seat(1, "b"), 2, 1)])))
    fg("neg/unknown-key-5", "reject", "unknown_field", mset(GRANT, 5, 1))
    fg("neg/null-capability", "reject", "null_forbidden", mset(GRANT, 2, None))
    fg("neg/trailing-bytes", "reject", "trailing_bytes", raw(GRANT) + b"\x00", "n/a")
    return out


def gen():
    g.VECTORS.clear()
    for k, v in POSITIVES.items():
        g.emit_positive(NAME, k, v, None, k == "offer-voice")
    ext = mset(MIN, 23, M(["org.example.nice-to-have", M([0, False], [1, M(["hint", "x"])])]))
    g.emit_positive(NAME, "noncritical-extension-preserved", ext, None, False)
    for suffix, err, mut, cddl in g.body_mutations(NAME, MIN):
        if suffix == "nonminimal-int":
            mut = mset(MIN, 0, {"$nonmin": mget(MIN, 0), "w": 3})
        g.emit_negative(NAME, suffix, err, g.wrap_top(NAME, mut), cddl)
    g.emit_negative(NAME, "trailing-bytes", "trailing_bytes", raw(MIN) + b"\x00")
    g.emit_negative(NAME, "truncated", "truncated", raw(MIN)[:-1])
    pad = lambda: M([0, False], [1, B(b"\x00" * 65000)])
    g.emit_negative(NAME, "over-size-limit", "size_limit", raw(mset(MIN, 23, M(["org.example.padding-a", pad()]))))

    def neg(suffix, err, mutated, cddl="invalid"):
        g.emit_negative(NAME, suffix, err, raw(mutated), cddl)

    for k, label in ((20, "unassigned-20"), (22, "unassigned-22"), (24, "above-the-extension-key")):
        neg(f"unknown-key-{k}-{label}", "unknown_field", mset(OFFER, k, 1))
    neg("unknown-key-time-field", "unknown_field", mset(OFFER, 21, g.T0))
    neg("object-type-is-request", "wrong_object_type", mset(MIN, 0, 4))
    for key, name in ((2, "kind"), (3, "call-session-id"), (4, "seq")):
        neg(f"{name}-missing", "missing_field", mdel(MIN, key))
        neg(f"{name}-null", "null_forbidden", mset(MIN, key, None))
    neg("kind-0", "value_range", mset(MIN, 2, 0))
    neg("kind-10", "value_range", mset(MIN, 2, 10))
    neg("kind-text", "wrong_type", mset(MIN, 2, "offer"))
    neg("call-session-id-15-bytes", "value_range", mset(MIN, 3, B(det("c", 15))))
    neg("call-session-id-17-bytes", "value_range", mset(MIN, 3, B(det("c", 17))))
    neg("call-session-id-text", "wrong_type", mset(MIN, 3, "call"))
    neg("seq-4294967296", "value_range", mset(MIN, 4, 4294967296))
    neg("seq-negative", "wrong_type", mset(MIN, 4, -1))
    neg("seq-text", "wrong_type", mset(MIN, 4, "1"))
    neg("call-kind-0", "value_range", mset(OFFER, 5, 0))
    neg("call-kind-3", "value_range", mset(OFFER, 5, 3))
    neg("call-kind-null", "null_forbidden", mset(OFFER, 5, None))
    neg("sdp-empty", "value_range", mset(OFFER, 6, B(b"")))
    neg("sdp-16385-bytes", "value_range", mset(OFFER, 6, B(b"a" * 16385)))
    neg("sdp-text", "wrong_type", mset(OFFER, 6, "v=0"))
    neg("sdp-null", "null_forbidden", mset(OFFER, 6, None))
    neg("key-package-not-a-map", "wrong_type", mset(OFFER, 7, SECRET))
    neg("key-package-null", "null_forbidden", mset(OFFER, 7, None))
    neg("key-package-secret-missing", "missing_field", mset(OFFER, 7, mdel(KEYPKG, 0)))
    neg("key-package-suite-missing", "missing_field", mset(OFFER, 7, mdel(KEYPKG, 1)))
    neg("key-package-secret-31-bytes", "value_range", mset(OFFER, 7, mset(KEYPKG, 0, B(det("x", 31)))))
    neg("key-package-suite-2", "value_range", mset(OFFER, 7, mset(KEYPKG, 1, 2)))
    neg("key-package-unknown-key", "unknown_field", mset(OFFER, 7, mset(KEYPKG, 2, 1)))
    neg("reason-0", "value_range", mset(END, 8, 0))
    neg("reason-8", "value_range", mset(END, 8, 8))
    neg("reason-null", "null_forbidden", mset(END, 8, None))
    neg("media-flags-4", "value_range", mset(MEDIA, 9, 4))
    neg("media-flags-negative", "wrong_type", mset(MEDIA, 9, -1))
    neg("media-flags-null", "null_forbidden", mset(MEDIA, 9, None))
    neg("extensions-key-23-not-a-map", "wrong_type", mset(MIN, 23, [1]))

    # Group kinds (ADR-0293)
    neg("join-number-0", "value_range", mset(JOIN, 10, 0))
    neg("join-number-256", "value_range", mset(JOIN, 10, 256))
    neg("join-number-null", "null_forbidden", mset(JOIN, 10, None))
    neg("join-key-31-bytes", "value_range", mset(JOIN, 11, B(det("k", 31))))
    neg("join-key-2049-bytes", "value_range", mset(JOIN, 11, B(det("k", 2049))))
    neg("join-key-text", "wrong_type", mset(JOIN, 11, "key"))
    neg("participation-0", "value_range", mset(JOIN, 12, 0))
    neg("participation-3", "value_range", mset(JOIN, 12, 3))
    neg("generation-0", "value_range", mset(KEY, 13, 0))
    neg("generation-4294967296", "value_range", mset(KEY, 13, 4294967296))
    neg("mls-epoch-negative", "wrong_type", mset(KEY, 15, -1))
    neg("mls-epoch-null", "null_forbidden", mset(KEY, 15, None))
    neg("key-epoch-not-a-map", "wrong_type", mset(KEY, 14, [1]))
    neg("key-epoch-null", "null_forbidden", mset(KEY, 14, None))
    for key, name in ((0, "salt"), (1, "members"), (2, "wraps")):
        neg(f"key-epoch-{name}-missing", "missing_field", mset(KEY, 14, mdel(KEYEP, key)))
    neg("key-epoch-salt-31-bytes", "value_range", mset(KEY, 14, mset(KEYEP, 0, B(det("s", 31)))))
    neg("key-epoch-salt-33-bytes", "value_range", mset(KEY, 14, mset(KEYEP, 0, B(det("s", 33)))))
    neg("key-epoch-unknown-key-3", "unknown_field", mset(KEY, 14, mset(KEYEP, 3, 1)))
    neg("key-epoch-one-member", "value_range", mset(KEY, 14, mset(KEYEP, 1, [member("a")])))
    neg("key-epoch-65-members", "value_range", mset(KEY, 14, mset(KEYEP, 1, g.setof([member(d) for d in ["a", "b"] + [f"x{i}" for i in range(63)]]))))
    unsorted = list(reversed(MEMBERS))
    neg("key-epoch-members-unsorted", "set_order", mset(KEY, 14, mset(KEYEP, 1, unsorted)), "valid")
    neg("key-epoch-members-duplicate", "set_order", mset(KEY, 14, mset(KEYEP, 1, g.setof([member("a"), member("b")]) + [member("b")])), "valid")
    neg("key-epoch-no-wraps", "value_range", mset(KEY, 14, mset(KEYEP, 2, [])))
    neg("key-epoch-25-wraps", "value_range", mset(KEY, 14, mset(KEYEP, 2, [wrap(f"x{i}") for i in range(25)])))
    neg("member-device-15-bytes", "value_range", mset(KEY, 14, mset(KEYEP, 1, g.setof([member("a"), M([0, B(DEV["b"][:15])], [1, 1])]))))
    neg("member-join-number-0", "value_range", mset(KEY, 14, mset(KEYEP, 1, g.setof([member("a"), member("b", 0)]))))
    neg("member-unknown-key", "unknown_field", mset(KEY, 14, mset(KEYEP, 1, g.setof([member("a"), mset(member("b"), 2, 1)]))))
    neg("wrap-recipient-17-bytes", "value_range", mset(KEY, 14, mset(KEYEP, 2, [M([0, B(det("r", 17))], [1, 1], [2, B(det("w", 48))])])))
    neg("wrap-key-47-bytes", "value_range", mset(KEY, 14, mset(KEYEP, 2, [wrap("b", 1, False, det("w", 47))])))
    neg("wrap-key-49-bytes", "value_range", mset(KEY, 14, mset(KEYEP, 2, [wrap("b", 1, False, det("w", 49))])))
    neg("wrap-key-missing", "missing_field", mset(KEY, 14, mset(KEYEP, 2, [mdel(wrap("b"), 2)])))
    neg("wrap-enc-31-bytes", "value_range", mset(KEY, 14, mset(KEYEP, 2, [wrap("b", 1, det("e", 31))])))
    neg("wrap-enc-2049-bytes", "value_range", mset(KEY, 14, mset(KEYEP, 2, [wrap("b", 1, det("e", 2049))])))
    neg("wrap-unknown-key-4", "unknown_field", mset(KEY, 14, mset(KEYEP, 2, [mset(wrap("b"), 4, 1)])))
    g.emit_negative(NAME, "key-epoch-24-wraps-largest-enc-over-size-limit", "size_limit", raw(OVERSIZE))
    neg("wrap-recipient-join-number-256", "value_range", mset(KEY, 14, mset(KEYEP, 2, [wrap("b", 256)])))

    # Kind 9 (ADR-0300)
    neg("recipient-not-a-map", "wrong_type", mset(PAIR, 16, B(DEV["b"])))
    neg("recipient-null", "null_forbidden", mset(PAIR, 16, None))
    neg("recipient-device-missing", "missing_field", mset(PAIR, 16, mdel(member("b"), 0)))
    neg("recipient-join-number-0", "value_range", mset(PAIR, 16, member("b", 0)))
    neg("recipient-unknown-key", "unknown_field", mset(PAIR, 16, mset(member("b"), 2, 1)))
    neg("description-kind-0", "value_range", mset(PAIR, 17, 0))
    neg("description-kind-5", "value_range", mset(PAIR, 17, 5))
    neg("description-kind-text", "wrong_type", mset(PAIR, 17, "offer"))
    neg("description-enc-31-bytes", "value_range", mset(PAIR, 18, B(det("pair-enc", 31))))
    neg("description-enc-2049-bytes", "value_range", mset(PAIR, 18, B(det("pair-enc", 2049))))
    neg("description-enc-null", "null_forbidden", mset(PAIR, 18, None))
    neg("sealed-description-16-bytes", "value_range", mset(PAIR, 19, B(det("pair-ct", 16))))
    neg("sealed-description-16401-bytes", "value_range", mset(PAIR, 19, B(det("pair-ct", 16401))))
    neg("sealed-description-text", "wrong_type", mset(PAIR, 19, "sealed"))

    for key, (obj, rule) in SEMANTIC.items():
        before = len(g.VECTORS)
        g.emit_positive(NAME, "semantic-" + key, obj, None, False)
        g.VECTORS[-1]["semantic_rule"] = rule
        assert len(g.VECTORS) == before + 1
    return g.VECTORS


def main(out):
    vs = [v for v in gen() if v is not None]
    ids = [v["id"] for v in vs]
    assert len(ids) == len(set(ids)), "duplicate vector ids"
    structs = struct_vectors()
    Path(out).write_text(json.dumps({"vectors": vs, "structs": structs}, indent=1) + "\n")
    pos = sum(v["expect"] == "accept" for v in vs)
    print(f"wrote {len(vs)} vectors ({pos} positive, {len(vs) - pos} negative) and {len(structs)} struct vectors to {out}", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1])
