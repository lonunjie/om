#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Writes vectors.json for the bot's card and link (ADR-0444, spec/cddl/service-card.cddl), stdlib only.

The card body and its SignedEnvelope are encoded by the services-wire Python codec, not by the product code, and the Rust
codec replays them (crates/om-codec/tests/service_card_vectors.rs). Signatures are structural placeholders. The link
vectors are replayed by the Core (crates/om-core/tests/groups_bot.rs)."""
from __future__ import annotations
import base64
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / "services-wire"))
from python_codec import CodecError, encode, jsonable, sign_wire, _struct  # noqa: E402

ENDPOINT = bytes([0x77]) * 16
SIG = [{0: ENDPOINT, 1: 1, 2: 3, 3: b"\x20" * 64}]
BASE = {
    0: 76, 1: 1,
    2: b"\x41" * 32,
    3: ENDPOINT,
    4: b"\xab" * 64,
    5: "Weather bot",
    6: b"\x6b" * 48,
    7: b"\x72" * 48,
    8: 1_800_000_000,
}


def card(changes=None, drop=()):
    body = {**BASE, **(changes or {})}
    for k in drop:
        body.pop(k)
    return body


def vector(vid, body, error=None, wire=None):
    signed = sign_wire("ServiceCard", body, signatures=SIG)
    try:
        _struct(body, "ServiceCard")
        ok = True
    except CodecError:
        ok = False
    if error in (None, "non_canonical") and not ok:
        raise AssertionError(vid + ": body refused")
    if error in ("missing_field", "unknown_field", "value_range") and ok:
        raise AssertionError(vid + ": body accepted")
    v = {"id": vid, "object": "ServiceCard", "value": jsonable(body), "wire_hex": (wire or signed).hex(),
         "body_hex": encode(body).hex()}
    if error:
        v["error_class"] = error
    return v


def noncanonical(body):
    # the envelope's body written with a two-byte map head for the same entries
    raw = encode(body)
    assert raw[0] & 0xE0 == 0xA0 and raw[0] & 0x1F < 24
    longer = bytes([0xB8, raw[0] & 0x1F]) + raw[1:]
    return encode({1: longer, 2: SIG})


positive = [
    vector("p01-card", card()),
    vector("p02-card-longest-name", card({5: "n" * 64})),
    vector("p03-card-32-byte-endpoint", card({3: b"\x77" * 32})),
]
negative = [
    vector("n01-no-name", card(drop=(5,)), "missing_field"),
    vector("n02-no-route", card(drop=(7,)), "missing_field"),
    vector("n03-unknown-key", card({9: 1}), "unknown_field"),
    vector("n04-empty-name", card({5: ""}), "value_range"),
    vector("n05-name-too-long", card({5: "n" * 65}), "value_range"),
    vector("n06-short-service-id", card({2: b"\x41" * 31}), "value_range"),
    vector("n07-short-endpoint-id", card({3: b"\x77" * 15}), "value_range"),
    vector("n08-short-key", card({4: b"\xab" * 31}), "value_range"),
    vector("n09-empty-key-package", card({6: b""}), "value_range"),
    vector("n10-noncanonical-body", card(), "non_canonical", noncanonical(card())),
]


def b64url(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def link(*items):
    return "om:bot/" + b64url(encode(list(items)))


LINK = [1, b"\x01" * 32, b"\x02" * 32, b"\x03" * 32, 900, b"\x04" * 32,
        ["https://beacon.example/v1/blobs/" + "0a" * 16]]
links = {
    "positive": [{"id": "l01-link", "link": link(*LINK), "size": 900, "locations": LINK[6]}],
    "negative": [
        {"id": "l02-version-2", "link": link(2, *LINK[1:])},
        {"id": "l03-extra-item", "link": link(*LINK, 1)},
        {"id": "l04-short-key", "link": link(*LINK[:2], b"\x02" * 31, *LINK[3:])},
        {"id": "l05-size-zero", "link": link(*LINK[:4], 0, *LINK[5:])},
        {"id": "l06-no-location", "link": link(*LINK[:6], [])},
        {"id": "l07-no-prefix", "link": link(*LINK)[3:]},
        {"id": "l08-padding", "link": link(*LINK) + "="},
    ],
}

out = {"encoding": "OM-CBOR-v1", "positive": positive, "negative": negative, "links": links}
(ROOT / "vectors.json").write_text(json.dumps(out, indent=1) + "\n")
print(f"service-card vectors: {len(positive)} positive, {len(negative)} negative, "
      f"{len(links['positive']) + len(links['negative'])} links")
