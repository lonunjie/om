#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Regenerate the committed seed corpus of the scope fuzz targets as seeds.json.gz: {target: {file name: hex}}.
Every byte comes from committed, synthetic material.

Sources: the frozen wire vectors of the services, bridges, plugins, Space/Publication and LAN profiles (positive and
negative rows, and the body inside each signed envelope), the OM-ZIP-v1 archive vectors, the Matrix adapter fixtures,
hand-written operation scripts for the two state-machine targets, and deterministic truncation, bit-flip and append
variants of the positive rows.

File names carry the expectation: `ok-*` must be accepted, `bad-*` must be refused, `x-*` only must not crash or hang.
`crates/om-core/tests/scope_fuzz.rs` replays every seed of the om-core targets and enforces that.

    python3 gen_seed_corpus.py                  # rewrite seeds.json.gz
    python3 gen_seed_corpus.py --check          # fail if the archive differs from what this script would write
    python3 gen_seed_corpus.py --unpack DIR     # write DIR/<target>/<file> for libFuzzer (what run_fuzz.py does)
"""
import gzip
import hashlib
import io
import json
import random
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
ARCHIVE = HERE / "seeds.json.gz"
PROTO = ROOT / "verification/prototypes"
TARGETS = ("services", "bridges", "plugins", "spaces", "lan", "plugin_confirm", "components", "archive", "matrix")

# Which objects each decoder target accepts (the product decoders of crates/om-core/src/scope_fuzz.rs).
ACCEPTS = {
    "services": {"ServiceControlState", "ServiceInstallation", "RepresentationGrant"},
    "bridges": {"BridgeControlState", "ForeignIdentityLink"},
    "plugins": {"PluginControlState", "PluginPackageManifest", "PluginCapabilityGrant"},
    "spaces": {"SpaceControlState", "PublicationControlState", "PublicationEvent"},
}
SOURCES = {"services": "services-wire", "bridges": "bridges-wire", "plugins": "plugins-wire", "spaces": "v008-space-wire"}

out: dict[str, bytes] = {}


def put(target: str, label: str, slug: str, data: bytes) -> None:
    slug = re.sub(r"[^A-Za-z0-9._-]+", "-", slug).strip("-")[:60]
    out[f"{target}/{label}-{slug}-{hashlib.sha256(data).hexdigest()[:8]}"] = data


# ---- minimal canonical CBOR (RFC 8949 deterministic: shortest heads, map keys sorted by encoded bytes) --------------


def head(major: int, n: int) -> bytes:
    m = major << 5
    if n < 24:
        return bytes([m | n])
    for extra, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
        if n < 1 << (8 * size):
            return bytes([m | extra]) + n.to_bytes(size, "big")
    raise ValueError(n)


def enc(x) -> bytes:
    if isinstance(x, bool):
        return b"\xf5" if x else b"\xf4"
    if x is None:
        return b"\xf6"
    if isinstance(x, int):
        return head(0, x) if x >= 0 else head(1, -1 - x)
    if isinstance(x, str):
        b = x.encode()
        return head(3, len(b)) + b
    if isinstance(x, (bytes, bytearray)):
        return head(2, len(x)) + bytes(x)
    if isinstance(x, list):
        return head(4, len(x)) + b"".join(enc(v) for v in x)
    if isinstance(x, dict):
        if set(x) == {"$bytes"}:
            return enc(bytes.fromhex(x["$bytes"]))
        if set(x) == {"$set"}:
            return enc(list(x["$set"]))
        if set(x) == {"$map"}:
            items = sorted((enc(k), enc(v)) for k, v in x["$map"])
            return head(5, len(items)) + b"".join(k + v for k, v in items)
        items = sorted((enc(int(k) if isinstance(k, str) and re.fullmatch(r"-?\d+", k) else k), enc(v)) for k, v in x.items())
        return head(5, len(items)) + b"".join(k + v for k, v in items)
    raise TypeError(type(x))


def envelope_body(data: bytes) -> bytes | None:
    """The body of a signed envelope `{1: bstr body, ...}`: a map whose key 1 is a byte string and that has no key 0."""
    if not data or data[0] >> 5 != 5 or len(data) < 3 or data[1] != 0x01 or data[2] >> 5 != 2:
        return None
    info = data[2] & 0x1F
    if info < 24:
        n, start = info, 3
    elif info in (24, 25, 26):
        size = 1 << (info - 24)
        n, start = int.from_bytes(data[3 : 3 + size], "big"), 3 + size
    else:
        return None
    body = data[start : start + n]
    return body if len(body) == n else None


def wire(v: dict) -> bytes | None:
    if isinstance(v.get("canonical_hex"), str):
        return bytes.fromhex(v["canonical_hex"])
    if isinstance(v.get("wire_hex"), str):
        return bytes.fromhex(v["wire_hex"])
    if "value" in v:
        try:
            return enc(v["value"])
        except (TypeError, ValueError):
            return None
    return None


def variants(target: str, slug: str, data: bytes) -> None:
    rng = random.Random(hashlib.sha256(slug.encode()).digest())
    put(target, "x", f"{slug}-trunc", data[: max(1, len(data) // 2)])
    flipped = bytearray(data)
    flipped[rng.randrange(len(flipped))] ^= 1 << rng.randrange(8)
    put(target, "x", f"{slug}-flip", bytes(flipped))
    put(target, "x", f"{slug}-append", data + b"\x00")


def decoder_seeds() -> None:
    for target, src in SOURCES.items():
        d = json.load(open(PROTO / src / "vectors.json"))
        for group in ("positive", "negative"):
            for v in d.get(group, []):
                data = wire(v)
                if data is None:
                    continue
                slug = f"{v.get('object', 'obj')}-{v.get('id', '')}"
                inner = envelope_body(data)
                # Inner bodies of positive rows for the objects this target decodes must be accepted; everything
                # else (envelopes, other objects, negative rows whose fault may lie in the envelope) only must not crash.
                if inner is not None:
                    label = "ok" if group == "positive" and v.get("object") in ACCEPTS[target] else "x"
                    put(target, label, f"{slug}-body", inner)
                    if group == "positive":
                        variants(target, f"{slug}-body", inner)
                plain_ok = group == "positive" and v.get("object") in ACCEPTS[target] and inner is None
                put(target, "ok" if plain_ok else "x", slug, data)
                if group == "positive":
                    variants(target, slug, data)


def lan_seeds() -> None:
    for v in json.load(open(PROTO / "lan-frame-py/vectors.json")):
        data = bytes.fromhex(v["hex"])
        put("lan", "ok" if v.get("accept") else "bad", v["name"], data)
        if v.get("accept"):
            variants("lan", v["name"], data)


def archive_seeds() -> None:
    d = json.load(open(ROOT / "crates/om-archive-reader/tests/fixtures/om-archive-v1-vectors.json"))
    for v in d["vectors"]:
        if isinstance(v.get("archive_hex"), str):
            data = bytes.fromhex(v["archive_hex"])
            put("archive", "x", v.get("name", "archive"), data)
            variants("archive", v.get("name", "archive"), data)


def matrix_seeds() -> None:
    fx = ROOT / "crates/om-bridge-matrix/tests/fixtures"
    for name in ("matrix-events.json", "hostile.json"):
        d = json.load(open(fx / name))
        rows = d if isinstance(d, list) else [d]
        for i, ev in enumerate(rows):
            data = json.dumps(ev, sort_keys=True, separators=(",", ":")).encode()
            put("matrix", "x", f"{name}-{i}", data)
        sync = {"next_batch": "s1", "rooms": {"join": {"!room:example.test": {"timeline": {"events": rows}}}}}
        put("matrix", "x", f"{name}-sync", json.dumps(sync, sort_keys=True, separators=(",", ":")).encode())


# Op scripts (two bytes per op for plugin_confirm, three for components). See crates/om-core/src/scope_fuzz.rs.
# plugin_confirm: byte 0 = op (low two bits: 0 confirm, 1 perform, 2 new invocation, 3 terminate) | shown action << 2;
# byte 1 = the action. Action i: capability i % 3, text (i / 3) % 3, destination (i / 9) % 3, installation bit 5.
CONFIRM = {
    "ok-confirm-then-perform": [(0, 0, 0), (1, 0, 0)],
    "ok-react-confirmed": [(0, 1, 1), (1, 0, 1)],
    "bad-perform-without-confirm": [(1, 0, 0)],
    "ok-replay-refused": [(0, 0, 0), (1, 0, 0), (1, 0, 0)],
    "bad-content-swapped": [(0, 0, 0), (1, 0, 3)],
    "bad-destination-swapped": [(0, 0, 0), (1, 0, 9)],
    "bad-prompt-showed-other": [(0, 3, 0), (1, 0, 0)],
    "bad-other-installation": [(0, 0, 0), (1, 0, 32)],
    "bad-new-invocation": [(0, 0, 0), (2, 0, 0), (1, 0, 0)],
    "bad-terminated": [(0, 0, 0), (3, 0, 0), (1, 0, 0)],
    "bad-draft-is-not-an-account-action": [(0, 2, 2), (1, 0, 2)],
}
# components: byte 0 = bit 0 revoke | role << 1 (0 control, 1 messaging, 2 other) | 0x80 no creator;
# byte 1 = installation (% 80); byte 2 = service (% 80) and endpoint.
COMPONENTS = {
    "ok-create": [(0, 1, 1)],
    "ok-create-revoke-by-messaging-device": [(0, 1, 1), (1 | 2, 1, 0)],
    "bad-create-by-messaging-device": [(2, 1, 1)],
    "ok-reused-service-refused": [(0, 1, 1), (0, 2, 1)],
    "ok-two": [(0, 1, 1), (0, 2, 2)],
}


def script_seeds() -> None:
    for name, ops in CONFIRM.items():
        data = b"".join(bytes([op | (shown << 2), a]) for op, shown, a in ops)
        label, slug = name.split("-", 1)
        put("plugin_confirm", label, slug, data)
    for name, ops in COMPONENTS.items():
        data = b"".join(bytes(op) for op in ops)
        label, slug = name.split("-", 1)
        put("components", label, slug, data)
    rng = random.Random(20261211)
    for i in range(24):
        put("plugin_confirm", "x", f"random-{i}", bytes(rng.randrange(256) for _ in range(2 * rng.randrange(1, 40))))
        put("components", "x", f"random-{i}", bytes(rng.randrange(256) for _ in range(3 * rng.randrange(1, 90))))


def build() -> bytes:
    decoder_seeds()
    lan_seeds()
    archive_seeds()
    matrix_seeds()
    script_seeds()
    nested: dict[str, dict[str, str]] = {}
    for key in sorted(out):
        target, name = key.split("/", 1)
        nested.setdefault(target, {})[name] = out[key].hex()
    doc = json.dumps(nested, indent=0, sort_keys=True).encode()
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as g:
        g.write(doc)
    return buf.getvalue()


def main() -> int:
    blob = build()
    if "--check" in sys.argv:
        same = ARCHIVE.exists() and gzip.decompress(ARCHIVE.read_bytes()) == gzip.decompress(blob)
        print(f"seeds.json.gz: {'current' if same else 'STALE (run gen_seed_corpus.py)'} ({len(out)} seeds)")
        return 0 if same else 1
    if "--unpack" in sys.argv:
        dest = Path(sys.argv[sys.argv.index("--unpack") + 1])
        seeds = json.loads(gzip.decompress(ARCHIVE.read_bytes()))
        for target, files in seeds.items():
            (dest / target).mkdir(parents=True, exist_ok=True)
            for name, hx in files.items():
                (dest / target / name).write_bytes(bytes.fromhex(hx))
        print(f"unpacked {sum(len(f) for f in seeds.values())} seeds into {dest}")
        return 0
    ARCHIVE.write_bytes(blob)
    counts = {t: sum(1 for k in out if k.startswith(t + "/")) for t in TARGETS}
    print(f"wrote seeds.json.gz: {len(out)} seeds {counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
