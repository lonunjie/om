#!/usr/bin/env python3
"""ADR-0189 group carriage wire vectors. Feasibility evidence, not product code.

Generates positive and negative vectors for GroupRouteRecord (32), GroupTransportFrame (33) and the relationship-lane
ConversationEvent kinds 15 to 17 (group.invite, group.accept, group.decline). It reuses the V-005 generator as a module
(positive bytes from the unmodified verification/cbor/python_canonical.py encoder, negatives from the same raw emitter)
and the V-004 group objects (GroupControlState, GroupControlIntent, GroupCommitBinding) as frame-body ingredients.

The typed body of a GroupTransportFrame is a bstr in the registry (the codec schema has no cbor-in-bstr type), so the
frame bodies are exercised twice: the frame as an object, and the body structs as nested values inside the Accept event
(GroupRelease) and as the semantic fixtures below.

Usage: gen_group_transport_vectors.py OUT.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(REPO / "verification/prototypes/v005-encoding/gen"))
sys.path.insert(0, str(REPO / "verification/prototypes/v004-group-wire"))
import gen_vectors as g  # noqa: E402
from gen_vectors import B, M, det, mdel, mset, py_enc, raw, setof  # noqa: E402
import gen_group_vectors as v4  # noqa: E402  (module level only builds objects; widens g.TYPES to the W1 types)

for _t in json.loads((REPO / "spec/registries/om-object-types.json").read_text())["types"]:
    g.TYPES.setdefault(_t["name"], _t)
TYPES = g.TYPES
T0 = g.T0
mget = g.mget

# ------------------------------------------------------------------ route records
URI = "https://relay.bob-home.example"


def relay(n, uri=URI, prio=0, **kw):
    cap = det(f"group-route-cap-{n}", 32)
    pairs = [[0, uri], [1, B(cap)], [2, prio], [4, T0 + 30 * 86400]]
    for k, v in kw.items():
        pairs.append([int(k[1:]), v])
    return M(*sorted(pairs, key=lambda p: p[0])), cap, uri


def dkm(n, first_relay_uri, first_cap, expires=None):
    # ADR-0189 1.3: fresh per Room; route_binding is the ADR-0142 digest over the first relay entry
    return M([0, 1], [1, B(det(f"group-delivery-key-id-{n}", 16))], [2, B(det(f"group-delivery-pk-{n}", 1216))],
             [3, g.sealed_route_binding(first_relay_uri, first_cap)], [4, expires or T0 + 30 * 86400])


def route(n, dev, relays=1, expires=None, **extra):
    rs, first = [], None
    for i in range(relays):
        r, cap, uri = relay(f"{n}-{i}", uri=f"https://relay{i}.bob-home.example", prio=i)
        rs.append(r)
        first = first or (uri, cap)
    pairs = [[2, B(dev)], [3, dkm(n, *first, expires=expires)], [4, rs]]
    for k, v in extra.items():
        pairs.append([int(k[1:]), v])
    return g.top("GroupRouteRecord", *sorted(pairs, key=lambda p: p[0]))


ROUTES = {
    "typical": route("a", v4.DEV[3]),
    "four-relays": route("b", v4.DEV[3], relays=4),
    "short-lived": route("c", v4.DEV[4], expires=T0 + 3600),
}
ROUTE_MIN = ROUTES["typical"]


def route_env(r):
    env, _ = g.envelope("GroupRouteRecord", r, ["device"])
    return env


def route_bytes(r):
    return B(py_enc(route_env(r)))


# ------------------------------------------------------------------ nested signed pieces
def cred(dev):
    return g.top("DeviceCredential", [2, B(dev)], [3, B(v4.ACC_B)], [4, 1], [5, B(det(f"sign-pk-{dev.hex()}", 32))],
                 [6, B(det(f"kem-pk-{dev.hex()}", 32))], [7, 1], [8, setof(["om.msg"])], [9, T0])


def cred_bytes(dev):
    env, _ = g.envelope("DeviceCredential", cred(dev), ["device"])
    return B(py_enc(env))


HEAD = g.top("AccountControlHead", [2, B(v4.ACC_B)], [3, 1], [4, v4.fd("acs-bob")], [5, 7])
HEAD_ENV, _ = g.envelope("AccountControlHead", HEAD, ["controller"])
HEAD_BYTES = B(py_enc(HEAD_ENV))


def release(dev, route_rec=None, kp=None):
    rec = route_rec or (ROUTES["typical"] if dev == v4.DEV[3] else route(f"r-{dev.hex()[:6]}", dev))
    return M([0, B(dev)], [1, B(kp or det(f"key-package-{dev.hex()}", 600))], [2, cred_bytes(dev)], [3, route_bytes(rec)])


def evidence(dev):
    return M([0, B(dev)], [1, cred_bytes(dev)], [2, route_bytes(route(f"r-{dev.hex()[:6]}", dev))])


REL1 = release(v4.DEV[3])
REL2 = release(v4.DEV[4])
INVITE_ID = B(det("invite-id-1", 16))

# ------------------------------------------------------------------ frames
GCI_ENV, _ = g.envelope("GroupControlIntent", v4.INTENTS["member-admit"], ["device"])
GCI_LEAVE_ENV, _ = g.envelope("GroupControlIntent", v4.INTENTS["member-leave"], ["device"])
GCB_ENV, _ = g.envelope("GroupCommitBinding", v4.BINDINGS["coordinator-sequenced"], ["device"])
GCS_ENV, _ = g.envelope("GroupControlState", v4.GCS_TYPICAL, ["device"])

BODY_COMMIT = M([0, B(py_enc(GCI_ENV))], [1, B(py_enc(GCB_ENV))], [2, B(det("mls-commit", 900))], [3, [evidence(v4.DEV[3])]])
BODY_COMMIT_MIN = M([0, B(py_enc(GCI_ENV))], [1, B(py_enc(GCB_ENV))], [2, B(det("mls-commit-min", 300))])
BODY_LEAVE = M([0, B(py_enc(GCI_LEAVE_ENV))])
BODY_APP = det("mls-private-message", 700)  # frame-body-app is one MLS PrivateMessage and nothing else
BODY_WELCOME = M([0, INVITE_ID], [1, B(det("mls-welcome", 2400))], [2, B(py_enc(GCS_ENV))],
                 [3, [M([0, B(v4.DEV[0])], [1, cred_bytes(v4.DEV[0])], [2, route_bytes(route("m0", v4.DEV[0]))])]])
BODY_ADMIT = M([0, INVITE_ID], [1, [REL1]], [2, HEAD_BYTES])
BODY_ROUTE_UPDATE = M([0, [route_bytes(ROUTES["typical"])]])
# ADR-0317: a pointer to a welcome body of about 512 profile-3 leaves stored once in a BlobStore
BODY_LARGE = M([0, 4], [1, B(det("large-blob-id", 32))], [2, 3_100_000], [3, B(det("large-digest", 32))],
               [4, B(det("large-content-key", 32))], [5, ["https://home.example/v1/blobs/large"]],
               [6, B(det("large-read-cap", 32))])
# ADR-0336: a Welcome of about 2,000 profile-4 leaves (about 12 MB) in six 2 MiB pieces, each a blob of its own
LARGE_PIECE = 2 * 1024 * 1024
BODY_LARGE_PIECES = M([0, 4], [1, B(det("large-piece-0-id", 32))], [2, 5 * LARGE_PIECE + 1_614_000],
                      [3, B(det("large-piece-0-digest", 32))], [4, B(det("large-piece-0-key", 32))],
                      [5, ["https://home.example/v1/blobs/p0"]], [6, B(det("large-piece-0-cap", 32))],
                      [7, [M([0, B(det(f"large-piece-{i}-id", 32))], [1, LARGE_PIECE if i < 5 else 1_614_000],
                             [2, B(det(f"large-piece-{i}-digest", 32))], [3, B(det(f"large-piece-{i}-key", 32))],
                             [4, [f"https://home.example/v1/blobs/p{i}"]], [5, B(det(f"large-piece-{i}-cap", 32))])
                           for i in range(1, 6)]])

# ADR-0331: a device's refresh of its own leaf: the kind-5 binding and an update-only MLS Commit (about 1 KB at a few
# leaves; ADR-0314 estimates about 31 KB at 2,000)
GCB_KEY_ENV, _ = g.envelope("GroupCommitBinding", v4.BINDINGS["key-update"], ["device"])
BODY_KEY_UPDATE = M([0, B(py_enc(GCB_KEY_ENV))], [1, B(det("mls-key-update-commit", 1100))])

# ADR-0367: a request to be added again, and the recovery Commit that answers it
READD = g.top("GroupReaddRequest", [2, B(v4.CONV)], [3, B(det("readd-request-id", 16))], [4, 41],
              [5, v4.fd("wanted-commit")], [6, B(det("readd-key-package", 600))], [7, route_bytes(ROUTES["typical"])])
READD_ENV, _ = g.envelope("GroupReaddRequest", READD, ["device"])
READD_BYTES = B(py_enc(READD_ENV))
GCB_RECOVERY_ENV, _ = g.envelope("GroupCommitBinding", v4.BINDINGS["recovery"], ["device"])
BODY_READD = M([0, READD_BYTES])
BODY_RECOVERY = M([0, B(py_enc(GCB_RECOVERY_ENV))], [1, B(det("mls-recovery-commit", 1600))], [2, READD_BYTES])

# ADR-0372: a member's offer, the invited person's yes to it, and the frame that hands both to an admin's device
OFFER = g.top("GroupInviteOffer", [2, INVITE_ID], [3, v4.fd("invite-target")], [4, B(v4.ACC_A)], [5, B(v4.ACC_B)])
CONSENT = g.top("GroupInviteConsent", [2, v4.fd("invite-offer")], [3, B(v4.ACC_B)],
                [4, setof([B(det("invite-kp-1", 32)), B(det("invite-kp-2", 32))])], [5, T0])
OFFER_BYTES = B(py_enc(g.envelope("GroupInviteOffer", OFFER, ["device"])[0]))
CONSENT_BYTES = B(py_enc(g.envelope("GroupInviteConsent", CONSENT, ["device"])[0]))
# a group-account-head as the frame requires it
INVITED_HEAD = M([0, B(v4.ACC_B)], [1, HEAD_BYTES], [2, B(det("account-state-body", 400))],
                 [3, [B(det("credential-body-0", 300))]], [4, [B(det("signed-account-state", 400))]])
BODY_MEMBER_INVITE = M([0, OFFER_BYTES], [1, CONSENT_BYTES], [2, [REL1]], [3, INVITED_HEAD])

# ADR-0373: a group link's text, the request that answers it (a critical extension of an ordinary message request) and
# the object with which an admin's device asks to help answer it (no key) or is given the key by the issuer's
JOIN_REF = B(det("group-link-join-ref", 16))
LINK_SERVER = M([0, B(v4.ACC_A)], [1, B(v4.DEV[0])], [2, "https://home.alice.example/"])
LINK_SERVER_2 = M([0, B(v4.ACC_B)], [1, B(v4.DEV[3])], [2, "https://home.bob.example/"])
LINK_KEY = M([0, B(det("group-link-seed", 32))], [1, "Book club"])
LINK_SHARE = g.top("GroupLinkShare", [2, B(v4.CONV)], [3, JOIN_REF], [4, B(v4.DEV[3])], [5, [LINK_SERVER, LINK_SERVER_2]],
                   [6, LINK_KEY])
LINK_HELP = g.top("GroupLinkShare", [2, B(v4.CONV)], [3, JOIN_REF], [4, B(v4.DEV[0])], [5, [LINK_SERVER_2]])
LINK_SHARE_BYTES = B(py_enc(g.envelope("GroupLinkShare", LINK_SHARE, ["device"])[0]))
LINK_HELP_BYTES = B(py_enc(g.envelope("GroupLinkShare", LINK_HELP, ["device"])[0]))
BODY_LINK_SHARE = M([0, LINK_SHARE_BYTES])
LINK_TEXT = M([0, 1], [1, JOIN_REF], [2, B(det("group-link-key-digest", 32))],
              [3, ["https://home.alice.example/", "https://home.bob.example/"]], [4, "Book club"], [5, T0 + 7 * 86400], [6, 3])
LINK_CONSENT = g.top("GroupInviteConsent", [2, v4.fd("group-link")], [3, B(v4.ACC_B)], [4, [B(det("invite-kp-1", 32))]], [5, T0])
LINK_REQUEST = M([0, JOIN_REF], [1, INVITE_ID], [2, B(py_enc(g.envelope("GroupInviteConsent", LINK_CONSENT, ["device"])[0]))],
                 [3, [REL1]], [4, INVITED_HEAD])
LINK_EXT = "om.critical.group-link-request.v1"

# ADR-0380: which rules a device's app accepts; unsigned, the plaintext of an application message of the group
SUPPORT = g.top("GroupRuleSupport", [2, B(v4.CONV)], [3, [1]], [4, True])
SUPPORT_ANSWER = g.top("GroupRuleSupport", [2, B(v4.CONV)], [3, [1, 2]], [4, False])

KIND = {"commit": 1, "leave_request": 2, "app": 3, "welcome": 4, "admit_request": 5, "route_update": 6, "large": 10,
        "key_update": 11, "readd_request": 12, "recovery": 13, "member_invite": 14,
        "link_share": 15, "space_object": 16, "queue_access": 17}
BODIES = {"commit": BODY_COMMIT, "leave_request": BODY_LEAVE, "app": BODY_APP, "welcome": BODY_WELCOME,
          "admit_request": BODY_ADMIT, "route_update": BODY_ROUTE_UPDATE, "large": BODY_LARGE, "key_update": BODY_KEY_UPDATE,
          "readd_request": BODY_READD, "recovery": BODY_RECOVERY, "member_invite": BODY_MEMBER_INVITE,
          "link_share": BODY_LINK_SHARE,
          # ADR-0415: a signed community state or join request, opaque to the frame
          "space_object": M([0, B(det("signed-space-object", 700))]),
          # ADR-0420: the queue's registration capability, sealed like a queued item
          "queue_access": M([0, B(det("sealed-queue-capability", 1052))])}


def body_bytes(b):
    return b if isinstance(b, bytes) else py_enc(b)


def frame(kind, body):
    return g.top("GroupTransportFrame", [2, KIND[kind]], [3, B(body_bytes(body))])


FRAMES = {k: frame(k, b) for k, b in BODIES.items()}
FRAMES["commit-without-added-devices"] = frame("commit", BODY_COMMIT_MIN)
FRAMES["link-help"] = frame("link_share", M([0, LINK_HELP_BYTES]))
FRAMES["large-in-pieces"] = frame("large", BODY_LARGE_PIECES)
# ADR-0367: the same pointer to a recovery Commit that does not fit one frame
FRAMES["large-recovery"] = frame("large", mset(BODY_LARGE, 0, 13))
# a Welcome that also carries the signed head of every account it names (D44 ruling): optional field 4
ACCOUNT_HEAD = M([0, B(v4.ACC_B)], [1, HEAD_BYTES], [2, B(det("account-state-body", 400))],
                 [3, [B(det("credential-body-0", 300))]])
ACCOUNT_HEAD_CHAIN = mset(ACCOUNT_HEAD, 4, [B(det("signed-account-state", 400))])
BODY_WELCOME_HEADS = M([0, INVITE_ID], [1, B(det("mls-welcome", 2400))], [2, B(py_enc(GCS_ENV))],
                       [3, [M([0, B(v4.DEV[0])], [1, cred_bytes(v4.DEV[0])], [2, route_bytes(route("m0", v4.DEV[0]))])]],
                       [4, [ACCOUNT_HEAD]])
FRAMES["welcome-with-account-heads"] = frame("welcome", BODY_WELCOME_HEADS)
# an Add Commit that also carries the signed head of each account the added devices belong to (D93): optional field 4,
# the same group-account-head as the Welcome's
BODY_COMMIT_HEADS = mset(BODY_COMMIT, 4, [ACCOUNT_HEAD])
FRAMES["commit-with-account-heads"] = frame("commit", BODY_COMMIT_HEADS)
FRAMES["welcome-with-account-chain"] = frame("welcome", mset(BODY_WELCOME_HEADS, 4, [ACCOUNT_HEAD_CHAIN]))
FRAMES["commit-with-account-chain"] = frame("commit", mset(BODY_COMMIT_HEADS, 4, [ACCOUNT_HEAD_CHAIN]))
FRAME_MIN = FRAMES["leave_request"]

# ------------------------------------------------------------------ relationship-lane events (kinds 15 to 17)
CAPS = ["om.group.v1"]
EV = {
    "invite": g.event("g-invite", 15, M([0, INVITE_ID], [1, "Book club"], [2, 12]), k10=CAPS),
    "invite-no-member-count": g.event("g-invite-min", 15, M([0, INVITE_ID], [1, "G"]), k10=CAPS),
    "invite-name-256-bytes": g.event("g-invite-256", 15, M([0, INVITE_ID], [1, "n" * 256], [2, 512]), k10=CAPS),
    "accept": g.event("g-accept", 16, M([0, INVITE_ID], [1, [REL1]], [2, HEAD_BYTES]), k10=CAPS),
    "accept-two-devices": g.event("g-accept-2", 16, M([0, INVITE_ID], [1, [REL1, REL2]], [2, HEAD_BYTES]), k10=CAPS),
    "decline": g.event("g-decline", 17, M([0, INVITE_ID]), k10=CAPS),
}
# ADR-0372: the two non-critical extensions; an older decoder reads the same events without them
EV["invite-with-offer"] = mset(EV["invite"], 23, M(["om.group.invite-offer.v1", M([0, False], [1, M([0, OFFER_BYTES])])]))
EV["accept-with-consent"] = mset(EV["accept"], 23, M(["om.group.invite-consent.v1", M([0, False], [1, M([0, CONSENT_BYTES])])]))
BODY = lambda ev: mget(ev, 11)

# semantic fixtures: wire-valid objects whose rule lives in the semantic layer (ADR-0189 section 4 negatives).
STALE = route("stale", v4.DEV[3], expires=T0 - 3600)
OTHER_DEV_ROUTE = route("other", v4.DEV[5])
SEMANTIC = {
    "stale-route-in-accept": ("ConversationEvent", g.event("s-stale", 16, M([0, INVITE_ID], [1, [release(v4.DEV[3], STALE)]], [2, HEAD_BYTES]), k10=CAPS),
                              "route_expires_at is in the past against the receiver clock: refuse the release"),
    "route-for-another-device-id": ("ConversationEvent", g.event("s-other", 16, M([0, INVITE_ID], [1, [M([0, B(v4.DEV[3])], [1, B(det("kp-x", 600))], [2, cred_bytes(v4.DEV[3])], [3, route_bytes(OTHER_DEV_ROUTE)])]], [2, HEAD_BYTES]), k10=CAPS),
                                    "the route record names device DEV[5] but the release names DEV[3]: refuse the release"),
    "invite-without-required-capabilities": ("ConversationEvent", g.event("s-nocap", 15, M([0, INVITE_ID], [1, "Book club"])),
                                             "kinds 15 to 17 must carry required_capabilities [om.group.v1]"),
    "accept-for-unknown-invite-id": ("ConversationEvent", g.event("s-unk", 16, M([0, B(det("never-issued-invite", 16))], [1, [REL1]], [2, HEAD_BYTES]), k10=CAPS),
                                     "no Invite with this invite_id was sent to this person: ignore the Accept"),
    "welcome-without-accepted-invite": ("GroupTransportFrame", frame("welcome", M([0, B(det("never-accepted-invite", 16))], [1, B(det("mls-welcome", 2400))], [2, B(py_enc(GCS_ENV))],
                                                                              [3, [M([0, B(v4.DEV[0])], [1, cred_bytes(v4.DEV[0])], [2, route_bytes(route("m0", v4.DEV[0]))])]])),
                                        "no accepted invite with this invite_id: drop the Welcome"),
    "welcome-member-route-for-another-device": ("GroupTransportFrame", frame("welcome", M([0, INVITE_ID], [1, B(det("mls-welcome", 2400))], [2, B(py_enc(GCS_ENV))],
                                                                                         [3, [M([0, B(v4.DEV[0])], [1, cred_bytes(v4.DEV[0])], [2, route_bytes(OTHER_DEV_ROUTE)])]])),
                                                "the member route record names another device than its entry: drop the Welcome"),
    "commit-frame-non-roster-sender": ("GroupTransportFrame", FRAMES["commit"],
                                       "a frame carries no sender; the MLS layer authenticates the sender, so a Commit from a device outside the roster fails MLS, not the wire"),
}

POSITIVES = [("GroupRouteRecord", k, v, ["device"], k == "typical") for k, v in ROUTES.items()]
POSITIVES += [("GroupReaddRequest", "typical", READD, ["device"], True)]
POSITIVES += [("GroupInviteOffer", "typical", OFFER, ["device"], True), ("GroupInviteConsent", "typical", CONSENT, ["device"], True)]
POSITIVES += [("GroupInviteConsent", "of-a-group-link", LINK_CONSENT, ["device"], False),
              ("GroupLinkShare", "typical", LINK_SHARE, ["device"], True), ("GroupLinkShare", "asks-to-help", LINK_HELP, ["device"], False),
              ("MessageRequestPayload", "group-link-request", mset(g.MRP_MIN, 23, M([LINK_EXT, M([0, True], [1, LINK_REQUEST])])), ["intro_identity"], False)]
POSITIVES += [("GroupRuleSupport", "asks", SUPPORT, None, True), ("GroupRuleSupport", "answers-with-an-unknown-rule", SUPPORT_ANSWER, None, False)]
POSITIVES += [("GroupTransportFrame", k, v, None, k == "commit") for k, v in FRAMES.items()]
POSITIVES += [("ConversationEvent", "group-" + k, v, None, False) for k, v in EV.items()]
MINIMALS = {"GroupRouteRecord": ROUTE_MIN, "GroupTransportFrame": FRAME_MIN}


def emit_rejoin_vectors():
    account = mget(g.ALICE, 1)
    body = g.M([0, account], [1, "Book club"])
    request = g.event("rejoin-request", 18, body, k10=["om.group.rejoin.v1"])
    g.emit_positive("ConversationEvent", "group-rejoin-request", request, None, False)

    cases = (
        ("missing-account", "missing_field", g.mdel(body, 0)),
        ("missing-room-hint", "missing_field", g.mdel(body, 1)),
        ("short-account", "value_range", g.mset(body, 0, g.B(bytes(31)))),
        ("empty-room-hint", "value_range", g.mset(body, 1, "")),
        ("long-room-hint", "value_range", g.mset(body, 1, "x" * 257)),
        ("binary-room-hint", "wrong_type", g.mset(body, 1, g.B(bytes(32)))),
        ("extra-key-package-field", "unknown_field", g.mset(body, 2, g.B(g.CONV))),
    )
    for name, error, invalid in cases:
        g.emit_negative("ConversationEvent", "group-rejoin-" + name, error, g.raw(g.mset(request, 11, invalid)), "invalid")


def emit_route_refresh_vectors():
    # ADR-0351: a returning device's own fresh route, sent to a contact in the Room over the 1:1 lane
    body = g.M([0, g.B(det("room-conversation", 32))], [1, route_bytes(ROUTES["typical"])])
    refresh = g.event("route-refresh", 21, body, k10=["om.group.route.v1"])
    g.emit_positive("ConversationEvent", "group-route-refresh", refresh, None, False)

    cases = (
        ("missing-room", "missing_field", g.mdel(body, 0)),
        ("missing-route", "missing_field", g.mdel(body, 1)),
        ("short-room", "value_range", g.mset(body, 0, g.B(bytes(31)))),
        ("route-is-another-object-type", "wrong_object_type", g.mset(body, 1, cred_bytes(v4.DEV[3]))),
        ("unknown-key-2", "unknown_field", g.mset(body, 2, 1)),
    )
    for name, error, invalid in cases:
        g.emit_negative("ConversationEvent", "group-route-refresh-" + name, error, g.raw(g.mset(refresh, 11, invalid)), "invalid")


def emit_community_vectors():
    # ADR-0415: a group's own say about its community (kind 22), and the request to join or leave one (object 75)
    link = g.M([0, g.B(det("space-id", 32))], [1, "Neighbours"], [2, g.B(v4.ACC_A)], [3, g.B(v4.DEV[0])], [4, True])
    said = g.event("space-link", 22, link, k10=["om.space.link.v1"])
    g.emit_positive("ConversationEvent", "group-space-link", said, None, False)
    g.emit_positive("ConversationEvent", "group-space-link-ended", g.mset(said, 11, g.mset(link, 4, False)), None, False)

    cases = [("missing-" + field, "missing_field", g.mdel(link, key))
             for key, field in enumerate(("space-id", "name", "maker", "host", "linked"))]
    cases += [
        ("short-space-id", "value_range", g.mset(link, 0, g.B(bytes(31)))),
        ("empty-name", "value_range", g.mset(link, 1, "")),
        ("name-257-bytes", "value_range", g.mset(link, 1, "n" * 257)),
        ("short-maker", "value_range", g.mset(link, 2, g.B(bytes(31)))),
        ("short-host", "value_range", g.mset(link, 3, g.B(bytes(15)))),
        ("linked-is-a-number", "wrong_type", g.mset(link, 4, 1)),
        ("unknown-key-5", "unknown_field", g.mset(link, 5, 1)),
    ]
    for name, error, invalid in cases:
        g.emit_negative("ConversationEvent", "group-space-link-" + name, error, g.raw(g.mset(said, 11, invalid)), "invalid")

    ask = g.top("SpaceMemberRequest", [2, g.B(det("space-id", 32))], [3, g.B(v4.CONV)], [4, g.B(v4.ACC_B)], [5, g.B(v4.DEV[0])], [6, False])
    g.emit_positive("SpaceMemberRequest", "join", ask, ["device"], True)
    g.emit_positive("SpaceMemberRequest", "leave", g.mset(ask, 6, True), ["device"], False)

    cases = [("missing-" + field, "missing_field", g.mdel(ask, key))
             for key, field in ((2, "space-id"), (3, "conversation"), (4, "account"), (5, "to-device"), (6, "leave"))]
    cases += [
        ("short-space-id", "value_range", g.mset(ask, 2, g.B(bytes(31)))),
        ("short-to-device", "value_range", g.mset(ask, 5, g.B(bytes(15)))),
        ("leave-is-a-number", "wrong_type", g.mset(ask, 6, 0)),
        ("unknown-key-7", "unknown_field", g.mset(ask, 7, 1)),
    ]
    for name, error, invalid in cases:
        g.emit_negative("SpaceMemberRequest", name, error, g.wrap_top("SpaceMemberRequest", invalid), "invalid")


def gen():
    g.VECTORS.clear()
    for p in POSITIVES:
        g.emit_positive(*p)
    for name, base in MINIMALS.items():
        ext = mset(base, 23, M(["org.example.nice-to-have", M([0, False], [1, M(["hint", "x"])])]))
        g.emit_positive(name, "noncritical-extension-preserved", ext, ["device"] if TYPES[name]["signed"] else None, False)

    for name, base in MINIMALS.items():
        roles = ["device"] if TYPES[name]["signed"] else None
        for suffix, err, mut, cddl in g.body_mutations(name, base):
            if suffix == "nonminimal-int":
                mut = mset(base, 0, {"$nonmin": mget(base, 0), "w": 3})
            g.emit_negative(name, suffix, err, g.wrap_top(name, mut), cddl)
        g.emit_negative(name, "trailing-bytes", "trailing_bytes", g.wrap_top(name, base) + b"\x00")
        g.emit_negative(name, "truncated", "truncated", g.wrap_top(name, base)[:-1])
        if name == "GroupRouteRecord":
            big = mset(base, 23, M(["org.example.padding", M([0, False], [1, B(b"\x00" * TYPES[name]["max_bytes"])])]))
            g.emit_negative(name, "over-size-limit", "size_limit", g.wrap_top(name, big))
            srt = sorted(base["$map"], key=lambda p: p[0])
            body = raw({"$rawmap": [srt[1], srt[0]] + srt[2:]})
            env, _ = g.envelope(name, None, None, body_bytes=body)
            g.emit_negative(name, "noncanonical-inner-body", "unsorted_keys", raw(env))
            env2, _ = g.envelope(name, None, None, body_bytes=raw(base) + b"\x00")
            g.emit_negative(name, "inner-body-trailing-bytes", "trailing_bytes", raw(env2))
            env3, _ = g.envelope(name, base)
            g.emit_negative(name, "envelope-no-signatures", "value_range", raw(mset(env3, 2, [])))
            g.emit_negative(name, "envelope-unknown-key", "unknown_field", raw(mset(env3, 3, 0)))
            g.emit_negative(name, "envelope-indefinite-body", "indefinite_length", raw(mset(env3, 1, {"$indef": mget(env3, 1)})))
            sig = mget(env3, 2)[0]
            g.emit_negative(name, "signature-role-out-of-range", "value_range", raw(mset(env3, 2, [mset(sig, 2, 7)])))
            g.emit_negative(name, "signature-profile-zero", "value_range", raw(mset(env3, 2, [mset(sig, 1, 0)])))
        else:
            big = mset(base, 23, M(["org.example.padding", M([0, False], [1, B(b"\x00" * TYPES[name]["max_bytes"])])]))
            g.emit_negative(name, "over-size-limit", "size_limit", g.wrap_top(name, big))

    def neg(name, suffix, err, mutated, cddl="invalid"):
        g.emit_negative(name, suffix, err, g.wrap_top(name, mutated), cddl)

    def negev(suffix, err, ev, cddl="invalid"):
        g.emit_negative("ConversationEvent", "group-" + suffix, err, raw(ev), cddl)

    R = "GroupRouteRecord"
    base = ROUTES["typical"]
    dk = mget(base, 3)
    rs = mget(base, 4)
    neg(R, "relays-empty", "value_range", mset(base, 4, []))
    neg(R, "relays-5", "value_range", mset(base, 4, [relay(f"x{i}")[0] for i in range(5)]))
    neg(R, "relays-missing", "missing_field", mdel(base, 4))
    neg(R, "device-id-15-bytes", "value_range", mset(base, 2, B(v4.DEV[3][:15])))
    neg(R, "device-id-17-bytes", "value_range", mset(base, 2, B(det("d", 17))))
    neg(R, "device-id-missing", "missing_field", mdel(base, 2))
    neg(R, "delivery-missing", "missing_field", mdel(base, 3))
    neg(R, "delivery-wrong-type", "wrong_type", mset(base, 3, B(det("dkm", 32))))
    neg(R, "delivery-key-id-15-bytes", "value_range", mset(base, 3, mset(dk, 1, B(det("k", 15)))))
    neg(R, "delivery-public-key-profile1-32-bytes", "value_range", mset(base, 3, mset(dk, 2, B(det("pk", 32)))), "valid")
    neg(R, "delivery-public-key-profile1-1217-bytes", "value_range", mset(base, 3, mset(dk, 2, B(det("pk", 1217)))), "valid")
    neg(R, "delivery-route-binding-alg-2", "value_range", mset(base, 3, mset(dk, 3, M([0, 2], [1, B(det("rb", 32))]))))
    neg(R, "delivery-route-binding-31-bytes", "value_range", mset(base, 3, mset(dk, 3, M([0, 1], [1, B(det("rb", 31))]))))
    neg(R, "delivery-expires-at-missing", "missing_field", mset(base, 3, mdel(dk, 4)))
    neg(R, "relay-uri-empty", "value_range", mset(base, 4, [mset(rs[0], 0, "")]))
    neg(R, "relay-capability-15-bytes", "value_range", mset(base, 4, [mset(rs[0], 1, B(det("c", 15)))]))
    neg(R, "relay-priority-256", "value_range", mset(base, 4, [mset(rs[0], 2, 256)]))
    neg(R, "relay-weight-65536", "value_range", mset(base, 4, [mset(rs[0], 3, 65536)]))
    neg(R, "relay-expires-at-missing", "missing_field", mset(base, 4, [mdel(rs[0], 4)]))
    neg(R, "relay-unknown-key-7", "unknown_field", mset(base, 4, [mset(rs[0], 7, 1)]))
    neg(R, "relay-transports-unsorted", "set_order", mset(base, 4, [mset(rs[0], 5, ["https", "wss"])]), "valid")
    neg(R, "unknown-key-5", "unknown_field", mset(base, 5, 1))
    Q = "GroupReaddRequest"
    for key, field in ((2, "conversation-id"), (3, "request-id"), (4, "parent-epoch"), (5, "wanted-commit"), (6, "key-package"), (7, "route")):
        neg(Q, field + "-missing", "missing_field", mdel(READD, key))
    neg(Q, "request-id-15-bytes", "value_range", mset(READD, 3, B(det("q", 15))))
    neg(Q, "key-package-empty", "value_range", mset(READD, 6, B(b"")))
    neg(Q, "route-is-another-object-type", "wrong_object_type", mset(READD, 7, cred_bytes(v4.DEV[3])))
    neg(Q, "unknown-key-8", "unknown_field", mset(READD, 8, 1))
    for name, obj, fields in (
        ("GroupInviteOffer", OFFER, ((2, "invite-id"), (3, "group-commitment"), (4, "inviter"), (5, "invitee"))),
        ("GroupInviteConsent", CONSENT, ((2, "offer-hash"), (3, "account"), (4, "key-packages"), (5, "given-at")))):
        for key, field in fields:
            neg(name, field + "-missing", "missing_field", mdel(obj, key))
        neg(name, "unknown-key-6", "unknown_field", mset(obj, 6, 1))
    neg("GroupInviteOffer", "invite-id-15-bytes", "value_range", mset(OFFER, 2, B(det("i", 15))))
    neg("GroupInviteOffer", "invitee-31-bytes", "value_range", mset(OFFER, 5, B(det("a", 31))))
    neg("GroupInviteConsent", "key-packages-empty", "value_range", mset(CONSENT, 4, []))
    neg("GroupInviteConsent", "key-packages-17", "value_range", mset(CONSENT, 4, setof([B(det(f"kp-{i}", 32)) for i in range(17)])))
    neg("GroupInviteConsent", "key-package-hash-31-bytes", "value_range", mset(CONSENT, 4, [B(det("kp", 31))]))
    neg("GroupInviteConsent", "given-at-wrong-type", "wrong_type", mset(CONSENT, 5, "today"))
    L = "GroupLinkShare"
    for key, field in ((2, "conversation-id"), (3, "join-ref"), (4, "to-device"), (5, "servers")):
        neg(L, field + "-missing", "missing_field", mdel(LINK_SHARE, key))
    neg(L, "unknown-key-7", "unknown_field", mset(LINK_SHARE, 7, 1))
    neg(L, "join-ref-15-bytes", "value_range", mset(LINK_SHARE, 3, B(det("j", 15))))
    neg(L, "servers-empty", "value_range", mset(LINK_SHARE, 5, []))
    neg(L, "servers-4", "value_range", mset(LINK_SHARE, 5, [LINK_SERVER] * 4))
    neg(L, "server-service-empty", "value_range", mset(LINK_SHARE, 5, [mset(LINK_SERVER, 2, "")]))
    neg(L, "seed-31-bytes", "value_range", mset(LINK_SHARE, 6, mset(LINK_KEY, 0, B(det("s", 31)))))
    neg(L, "group-name-65-bytes", "value_range", mset(LINK_SHARE, 6, mset(LINK_KEY, 1, "n" * 65)))
    U = "GroupRuleSupport"
    for key, field in ((2, "conversation-id"), (3, "rules"), (4, "asks")):
        neg(U, field + "-missing", "missing_field", mdel(SUPPORT, key))
    neg(U, "unknown-key-5", "unknown_field", mset(SUPPORT, 5, 1))
    neg(U, "rules-empty", "value_range", mset(SUPPORT, 3, []))
    neg(U, "rules-33", "value_range", mset(SUPPORT, 3, list(range(1, 34))))
    neg(U, "rule-0", "value_range", mset(SUPPORT, 3, [0]))
    neg(U, "asks-wrong-type", "wrong_type", mset(SUPPORT, 4, 1))
    P = "MessageRequestPayload"
    ext = lambda critical, value: mset(g.MRP_MIN, 23, M([LINK_EXT, M([0, critical], [1, value])]))
    neg(P, "group-link-request-not-critical", "value_range", ext(False, LINK_REQUEST), "valid")
    neg(P, "group-link-request-without-consent", "missing_field", ext(True, mdel(LINK_REQUEST, 2)), "valid")
    neg(P, "group-link-request-without-release", "value_range", ext(True, mset(LINK_REQUEST, 3, [])), "valid")
    F = "GroupTransportFrame"
    base = FRAMES["leave_request"]
    neg(F, "frame-kind-0", "value_range", mset(base, 2, 0))
    neg(F, "frame-kind-18", "value_range", mset(base, 2, 18))
    neg(F, "frame-kind-missing", "missing_field", mdel(base, 2))
    neg(F, "frame-kind-wrong-type", "wrong_type", mset(base, 2, "commit"))
    neg(F, "body-empty", "value_range", mset(base, 3, B(b"")))
    neg(F, "body-missing", "missing_field", mdel(base, 3))
    neg(F, "body-wrong-type", "wrong_type", mset(base, 3, M([0, 1])))
    neg(F, "unknown-key-4", "unknown_field", mset(base, 4, 1))
    # a frame over the sealed bucket (ADR-0189 1.2 / 1.6, at most 131,068 bytes of frame): the whole object is over the
    # type's registered limit. Built from two 65,000-byte strings so that the V-005 prototype codecs, whose global string
    # limit is 65,536 bytes, reach the same object-size verdict as the product codec.
    pad = lambda n: M([0, False], [1, B(b"\x00" * 65000)])
    over = mset(mset(FRAMES["welcome"], 3, B(b"\x00" * 65000)), 23, M(["org.example.padding-a", pad(0)], ["org.example.padding-b", pad(1)]))
    g.emit_negative(F, "welcome-over-the-bucket", "size_limit", raw(over))

    # relationship-lane events
    inv = EV["invite"]
    bi = BODY(inv)
    negev("invite-id-15-bytes", "value_range", mset(inv, 11, mset(bi, 0, B(det("i", 15)))))
    negev("invite-id-missing", "missing_field", mset(inv, 11, mdel(bi, 0)))
    negev("invite-room-name-missing", "missing_field", mset(inv, 11, mdel(bi, 1)))
    negev("invite-room-name-empty", "value_range", mset(inv, 11, mset(bi, 1, "")))
    negev("invite-room-name-257-bytes", "value_range", mset(inv, 11, mset(bi, 1, "n" * 257)))
    negev("invite-member-count-0", "value_range", mset(inv, 11, mset(bi, 2, 0)))
    negev("invite-member-count-513", "value_range", mset(inv, 11, mset(bi, 2, 513)))
    negev("invite-unknown-key-3", "unknown_field", mset(inv, 11, mset(bi, 3, 1)))
    negev("invite-carries-conversation-id", "unknown_field", mset(inv, 11, mset(bi, 4, B(v4.CONV))))
    negev("invite-null-member-count", "null_forbidden", mset(inv, 11, mset(bi, 2, None)))
    acc = EV["accept"]
    ba = BODY(acc)
    negev("accept-releases-empty", "value_range", mset(acc, 11, mset(ba, 1, [])))
    negev("accept-releases-17", "value_range", mset(acc, 11, mset(ba, 1, [release(v4.DEV[3])] * 17)))
    negev("accept-releases-missing", "missing_field", mset(acc, 11, mdel(ba, 1)))
    negev("accept-account-head-missing", "missing_field", mset(acc, 11, mdel(ba, 2)))
    negev("accept-account-head-not-an-envelope", "trailing_bytes", mset(acc, 11, mset(ba, 2, B(det("not-an-envelope", 20)))))
    negev("accept-invite-id-17-bytes", "value_range", mset(acc, 11, mset(ba, 0, B(det("i", 17)))))
    rel = REL1
    negev("accept-release-device-id-15-bytes", "value_range", mset(acc, 11, mset(ba, 1, [mset(rel, 0, B(det("d", 15)))])))
    negev("accept-release-credential-missing", "missing_field", mset(acc, 11, mset(ba, 1, [mdel(rel, 2)])))
    negev("accept-release-route-missing", "missing_field", mset(acc, 11, mset(ba, 1, [mdel(rel, 3)])))
    negev("accept-release-credential-not-an-envelope", "wrong_type", mset(acc, 11, mset(ba, 1, [mset(rel, 2, B(b"\x01"))])))
    negev("accept-release-route-is-another-object-type", "wrong_object_type", mset(acc, 11, mset(ba, 1, [mset(rel, 3, cred_bytes(v4.DEV[3]))])))
    negev("accept-release-unknown-key-4", "unknown_field", mset(acc, 11, mset(ba, 1, [mset(rel, 4, 1)])))
    negev("accept-route-record-delivery-key-wrong-length", "value_range", mset(acc, 11, mset(ba, 1, [mset(rel, 3, route_bytes(mset(ROUTES["typical"], 3, mset(mget(ROUTES["typical"], 3), 2, B(det("pk", 32))))))])), "valid")
    dec = EV["decline"]
    negev("decline-invite-id-missing", "missing_field", mset(dec, 11, M()))
    negev("decline-unknown-key-1", "unknown_field", mset(dec, 11, M([0, INVITE_ID], [1, 1])))
    negev("decline-invite-id-15-bytes", "value_range", mset(dec, 11, M([0, B(det("i", 15))])))
    negev("invite-kind-with-accept-body", "wrong_type", mset(inv, 11, BODY(acc)))
    negev("accept-kind-with-decline-body", "missing_field", mset(acc, 11, BODY(dec)))
    negev("kind-19-is-not-assigned", "value_range", mset(dec, 8, 19))
    emit_rejoin_vectors()
    emit_route_refresh_vectors()
    emit_community_vectors()

    vs = g.VECTORS
    # semantic fixtures: wire-valid, listed so both codecs prove the bytes parse; the rule is not a codec rule
    for key, (name, obj, rule) in SEMANTIC.items():
        before = len(g.VECTORS)
        g.emit_positive(name, "semantic-" + key, obj, None, False)
        g.VECTORS[-1]["semantic_rule"] = rule
        assert len(g.VECTORS) == before + 1
    return vs


# ------------------------------------------------------------------ frame body structs (checked by the product codec only)
# The typed body of a frame is a bstr (Q1 ruling), so these are listed apart, as the recovery-notice vectors list the
# RecoveryDossierEntry: a "structs" array, replayed by crates/om-codec through `check_struct` and validated against the
# CDDL rule by the two CDDL tools. The two prototype codecs do not read it.
STRUCT_ROOT = {"FrameBodyCommit": "frame-body-commit", "FrameBodyWelcome": "frame-body-welcome",
               "GroupAccountHead": "group-account-head", "FrameBodyReaddRequest": "frame-body-readd-request",
               "FrameBodyRecovery": "frame-body-recovery", "FrameBodyMemberInvite": "frame-body-member-invite",
               "GroupInviteOfferV1Extension": "ext-group-invite-offer",
               "GroupInviteConsentV1Extension": "ext-group-invite-consent", "FrameBodyLinkShare": "frame-body-link-share",
               "GroupLinkText": "group-link-text", "GroupLinkRequestV1Extension": "ext-group-link-request"}
FRAME_BODY_MAX = 131000


def struct_vectors():
    out = []

    def add(struct, suffix, expect, error, value, cddl, note=""):
        b = value if isinstance(value, bytes) else raw(value)
        out.append({"id": f"{struct}/{suffix}", "struct": struct, "expect": expect, "error": error, "cddl": cddl,
                    "hex": b.hex(), "note": note})

    C, W, A = "FrameBodyCommit", "FrameBodyWelcome", "GroupAccountHead"
    K = "FrameBodyKeyUpdate"
    add(K, "typical", "accept", None, BODY_KEY_UPDATE, "valid")
    add(K, "neg/commit-missing", "reject", "missing_field", mdel(BODY_KEY_UPDATE, 1), "invalid")
    add(K, "neg/commit-empty", "reject", "value_range", mset(BODY_KEY_UPDATE, 1, B(b"")), "invalid")
    add(K, "neg/binding-missing", "reject", "missing_field", mdel(BODY_KEY_UPDATE, 0), "invalid")
    add(K, "neg/unknown-key-2", "reject", "unknown_field", mset(BODY_KEY_UPDATE, 2, 1), "invalid")
    Q, V = "FrameBodyReaddRequest", "FrameBodyRecovery"
    add(Q, "typical", "accept", None, BODY_READD, "valid")
    add(Q, "neg/request-missing", "reject", "missing_field", M(), "invalid")
    add(Q, "neg/unknown-key-1", "reject", "unknown_field", mset(BODY_READD, 1, 1), "invalid")
    add(V, "typical", "accept", None, BODY_RECOVERY, "valid")
    add(V, "neg/commit-empty", "reject", "value_range", mset(BODY_RECOVERY, 1, B(b"")), "invalid")
    add(V, "neg/request-missing", "reject", "missing_field", mdel(BODY_RECOVERY, 2), "invalid")
    add(V, "neg/binding-missing", "reject", "missing_field", mdel(BODY_RECOVERY, 0), "invalid")
    add(V, "commit-above-one-frame-in-a-blob", "reject", "size_limit", mset(BODY_RECOVERY, 1, B(b"\x00" * 131001)), "n/a",
        "as a direct frame body this is over 131,000 bytes")
    I = "FrameBodyMemberInvite"
    add(I, "typical", "accept", None, BODY_MEMBER_INVITE, "valid")
    for key, field in ((0, "offer"), (1, "consent"), (2, "releases"), (3, "account-head")):
        add(I, f"neg/{field}-missing", "reject", "missing_field", mdel(BODY_MEMBER_INVITE, key), "invalid")
    add(I, "neg/releases-empty", "reject", "value_range", mset(BODY_MEMBER_INVITE, 2, []), "invalid")
    add(I, "neg/offer-is-the-consent", "reject", "wrong_object_type", mset(BODY_MEMBER_INVITE, 0, CONSENT_BYTES), "invalid")
    add(I, "neg/unknown-key-4", "reject", "unknown_field", mset(BODY_MEMBER_INVITE, 4, 1), "invalid")
    T, Y, N = "GroupLinkText", "GroupLinkRequestV1Extension", "FrameBodyLinkShare"
    add(N, "typical", "accept", None, BODY_LINK_SHARE, "valid")
    add(N, "neg/empty", "reject", "missing_field", M(), "invalid")
    add(N, "neg/share-is-a-consent", "reject", "wrong_object_type", M([0, CONSENT_BYTES]), "invalid")
    add(T, "typical", "accept", None, LINK_TEXT, "valid")
    for key, field in enumerate(("version", "join-ref", "key-digest", "services", "group-name", "expires-at", "group-profile")):
        add(T, f"neg/{field}-missing", "reject", "missing_field", mdel(LINK_TEXT, key), "invalid")
    add(T, "neg/version-2", "reject", "value_range", mset(LINK_TEXT, 0, 2), "invalid")
    add(T, "neg/services-4", "reject", "value_range", mset(LINK_TEXT, 3, ["https://home.example/"] * 4), "invalid")
    add(T, "neg/group-name-65-bytes", "reject", "value_range", mset(LINK_TEXT, 4, "n" * 65), "invalid")
    add(T, "neg/unknown-key-7", "reject", "unknown_field", mset(LINK_TEXT, 7, B(v4.CONV)), "invalid")
    add(Y, "typical", "accept", None, LINK_REQUEST, "valid")
    for key, field in enumerate(("join-ref", "invite-id", "consent", "releases", "account-head")):
        add(Y, f"neg/{field}-missing", "reject", "missing_field", mdel(LINK_REQUEST, key), "invalid")
    add(Y, "neg/releases-5", "reject", "value_range", mset(LINK_REQUEST, 3, [REL1] * 5), "invalid")
    add(Y, "neg/unknown-key-5", "reject", "unknown_field", mset(LINK_REQUEST, 5, 1), "invalid")
    for x, b in (("GroupInviteOfferV1Extension", OFFER_BYTES), ("GroupInviteConsentV1Extension", CONSENT_BYTES)):
        add(x, "typical", "accept", None, M([0, b]), "valid")
        add(x, "neg/empty", "reject", "missing_field", M(), "invalid")
    add(C, "typical", "accept", None, BODY_COMMIT, "valid")
    add(C, "minimal", "accept", None, BODY_COMMIT_MIN, "valid")
    add(C, "with-account-heads", "accept", None, BODY_COMMIT_HEADS, "valid")
    add(C, "heads-64", "accept", None, mset(BODY_COMMIT, 4, [ACCOUNT_HEAD] * 64), "valid")
    add(C, "heads-without-added-devices", "accept", None, mset(BODY_COMMIT_MIN, 4, [ACCOUNT_HEAD]), "valid",
        "wire-valid: a head no added device names is ignored by Core (semantic rule)")
    add(C, "neg/heads-empty", "reject", "value_range", mset(BODY_COMMIT, 4, []), "invalid")
    add(C, "neg/heads-65", "reject", "value_range", mset(BODY_COMMIT, 4, [ACCOUNT_HEAD] * 65), "invalid")
    add(C, "neg/heads-is-a-map", "reject", "wrong_type", mset(BODY_COMMIT, 4, ACCOUNT_HEAD), "invalid")
    add(C, "neg/heads-null", "reject", "null_forbidden", mset(BODY_COMMIT, 4, None), "invalid")
    add(C, "neg/heads-element-is-bstr", "reject", "wrong_type", mset(BODY_COMMIT, 4, [B(det("h", 40))]), "invalid")
    add(C, "neg/unknown-key-5", "reject", "unknown_field", mset(BODY_COMMIT_HEADS, 5, 1), "invalid")
    add(C, "neg/head-account-id-31-bytes", "reject", "value_range", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 0, B(det("a", 31)))]), "invalid")
    add(C, "neg/head-account-id-missing", "reject", "missing_field", mset(BODY_COMMIT, 4, [mdel(ACCOUNT_HEAD, 0)]), "invalid")
    add(C, "neg/head-envelope-missing", "reject", "missing_field", mset(BODY_COMMIT, 4, [mdel(ACCOUNT_HEAD, 1)]), "invalid")
    add(C, "neg/head-not-an-envelope", "reject", "trailing_bytes", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 1, B(det("not-an-envelope", 20)))]), "invalid")
    add(C, "neg/head-state-missing", "reject", "missing_field", mset(BODY_COMMIT, 4, [mdel(ACCOUNT_HEAD, 2)]), "invalid")
    add(C, "neg/head-state-empty", "reject", "value_range", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 2, B(b""))]), "invalid")
    add(C, "neg/head-state-65537-bytes", "reject", "value_range", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 2, B(b"\x00" * 65537))]), "invalid")
    add(C, "neg/head-credentials-missing", "reject", "missing_field", mset(BODY_COMMIT, 4, [mdel(ACCOUNT_HEAD, 3)]), "invalid")
    add(C, "neg/head-credentials-empty", "reject", "value_range", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 3, [])]), "invalid")
    add(C, "neg/head-credentials-65", "reject", "value_range", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 3, [B(det("c", 30))] * 65)]), "invalid")
    add(C, "neg/head-credential-empty", "reject", "value_range", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 3, [B(b"")])]), "invalid")
    add(C, "neg/head-credential-65537-bytes", "reject", "value_range", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 3, [B(b"\x00" * 65537)])]), "invalid")
    add(C, "neg/head-unknown-key-5", "reject", "unknown_field", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 5, 1)]), "invalid")
    add(C, "neg/over-the-frame-body-limit", "reject", "size_limit", mset(BODY_COMMIT, 4, [mset(ACCOUNT_HEAD, 3, [B(b"\x00" * 60000)] * 3)]), "n/a",
        "three credentials of 60,000 bytes: the body is over 131,000 bytes")
    add(C, "neg/unsorted-keys", "reject", "unsorted_keys",
        {"$rawmap": [BODY_COMMIT_HEADS["$map"][4], BODY_COMMIT_HEADS["$map"][0]] + BODY_COMMIT_HEADS["$map"][1:4]}, "n/a")
    add(C, "neg/trailing-bytes", "reject", "trailing_bytes", raw(BODY_COMMIT_HEADS) + b"\x00", "n/a")
    add(W, "with-account-heads", "accept", None, BODY_WELCOME_HEADS, "valid")
    add(W, "neg/heads-empty", "reject", "value_range", mset(BODY_WELCOME_HEADS, 4, []), "invalid")
    add(W, "neg/heads-is-a-map", "reject", "wrong_type", mset(BODY_WELCOME_HEADS, 4, ACCOUNT_HEAD), "invalid")
    add(W, "neg/head-credentials-empty", "reject", "value_range", mset(BODY_WELCOME_HEADS, 4, [mset(ACCOUNT_HEAD, 3, [])]), "invalid")
    # ADR-0446: what a newcomer checks the group's bots with.
    record = M([0, 19], [1, 1], [2, B(det("bot-head", 3600))])
    bots = M([0, [record, M([0, 20], [1, 1], [2, B(det("bot-install", 3700))])]], [1, [route_bytes(ROUTES["typical"])]])
    add(W, "with-bot-evidence", "accept", None, mset(BODY_WELCOME_HEADS, 5, bots), "valid")
    add(W, "bot-evidence-without-routes", "accept", None, mset(BODY_WELCOME_HEADS, 5, mset(bots, 1, [])), "valid",
        "a bot whose endpoints were all withdrawn has no route")
    add(W, "neg/bot-records-empty", "reject", "value_range", mset(BODY_WELCOME_HEADS, 5, mset(bots, 0, [])), "invalid")
    add(W, "neg/bot-routes-missing", "reject", "missing_field", mset(BODY_WELCOME_HEADS, 5, mdel(bots, 1)), "invalid")
    add(W, "neg/bot-record-kind-21", "reject", "value_range", mset(BODY_WELCOME_HEADS, 5, mset(bots, 0, [mset(record, 0, 21)])), "invalid")
    add(W, "neg/bot-record-object-3", "reject", "value_range", mset(BODY_WELCOME_HEADS, 5, mset(bots, 0, [mset(record, 1, 3)])), "invalid")
    add(W, "neg/bot-record-empty", "reject", "value_range", mset(BODY_WELCOME_HEADS, 5, mset(bots, 0, [mset(record, 2, B(b""))])), "invalid")
    add(W, "neg/bot-evidence-unknown-key-2", "reject", "unknown_field", mset(BODY_WELCOME_HEADS, 5, mset(bots, 2, 1)), "invalid")
    add(A, "with-chain", "accept", None, ACCOUNT_HEAD_CHAIN, "valid")
    add(A, "neg/chain-empty", "reject", "value_range", mset(ACCOUNT_HEAD, 4, []), "invalid")
    add(A, "neg/chain-too-long", "reject", "value_range", mset(ACCOUNT_HEAD, 4, [B(b"s")] * 66), "invalid")
    add(A, "neg/chain-state-empty", "reject", "value_range", mset(ACCOUNT_HEAD, 4, [B(b"")]), "invalid")
    return out


def main(out):
    vs = [v for v in gen() if v is not None]
    ids = [v["id"] for v in vs]
    assert len(ids) == len(set(ids)), "duplicate vector ids"
    structs = struct_vectors()
    sids = [v["id"] for v in structs]
    assert len(sids) == len(set(sids)), "duplicate struct vector ids"
    Path(out).write_text(json.dumps({"vectors": vs, "structs": structs}, indent=1) + "\n")
    pos = sum(v["expect"] == "accept" for v in vs)
    print(f"wrote {len(vs)} vectors ({pos} positive, {len(vs) - pos} negative) and {len(structs)} struct vectors to {out}", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1])
