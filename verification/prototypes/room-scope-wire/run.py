#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""ADR-0307 Room-scope carriage wire freeze: ConversationEvent kinds 19 (scope.control_head) and 20 (scope.installation).

Builds the positive and negative vectors, then checks that
  * the two independently written strict codecs (the V-005 Rust codec and the Node harness, both registry driven) agree
    with every expectation under a W4 registry (W1 overlay merged, W4 markers lifted), byte for byte;
  * a W1 registry (the overlay only) and the plain W0 registry reject both kinds as later-wave values;
  * the two CDDL tools (Rust `cddl` 0.10.7, Ruby `cddl` 0.12.14) agree with every CDDL-expressible verdict against
    spec/cddl/room-scope.cddl.
Encoding only: no signature, no MLS, no Core behaviour. Not independent review.

    run.py                 check, compare with the committed vectors
    run.py --update        write verification/vectors/room-scope-wire-vectors.json.gz
    run.py --no-cddl       skip the CDDL tools
"""

import gzip
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
V5 = REPO / "verification/prototypes/v005-encoding"
sys.path.insert(0, str(V5 / "gen"))
sys.path.insert(0, str(REPO / "verification/prototypes/v004-group-wire"))
import gen_vectors as g  # noqa: E402
from gen_vectors import B, M, mdel, mset, raw  # noqa: E402
import gen_group_vectors as _v4  # noqa: E402,F401  (widens g.TYPES to the W1 types)
import cddl_check as cc  # noqa: E402

W1_OVERLAY = REPO / "verification/prototypes/v004-group-wire/overlay.py"
CODECS = {
    "rust": [V5 / "rust/target/release/v005", "vectors"],
    "node": ["node", REPO / "verification/cbor/node_strict_harness.mjs"],
}
OUT = REPO / "verification/vectors/room-scope-wire-vectors.json.gz"
CAP = ["om.room.scope.v1"]
LIMIT = 61440
FILES = ["common", "account", "keys", "events", "discovery", "delivery", "group", "room-scope"]
ROOT = "ConversationEventRoomScope"


def services_wire(name):
    """Exact canonical SignedEnvelope bytes of a positive object from the ADR-0262 services-wire vectors."""
    doc = json.loads((REPO / "verification/prototypes/services-wire/vectors.json").read_text())
    return bytes.fromhex(next(v for v in doc["positive"] if v["id"] == name)["wire_hex"])


def emit():
    g.VECTORS.clear()
    head = services_wire("p02-service-control-genesis")
    record = services_wire("p09-install-room-full-member")
    bridge_head = g.det("bridge-control-head-bytes", 200)   # opaque at this layer; Core checks the inner object
    bridge_record = g.det("bridge-mapping-bytes", 180)

    heads = {
        "service-head": M([0, 1], [1, B(head)]),
        "bridge-head": M([0, 2], [1, B(bridge_head)]),
        "head-at-limit": M([0, 1], [1, B(b"\x00" * LIMIT)]),
    }
    installs = {
        "service-installation": M([0, 1], [1, B(record)]),
        "service-installation-with-head": M([0, 1], [1, B(record)], [2, B(head)]),
        "bridge-mapping": M([0, 2], [1, B(bridge_record)], [2, B(bridge_head)]),
    }
    for name, body in heads.items():
        g.emit_positive("ConversationEvent", "scope-" + name, g.event("scope-" + name, 19, body, k10=CAP), None, False)
    for name, body in installs.items():
        g.emit_positive("ConversationEvent", "scope-" + name, g.event("scope-" + name, 20, body, k10=CAP), None, False)

    def neg(suffix, error, kind, body, cddl="invalid"):
        ev = g.event("scope-" + suffix, kind, body, k10=CAP)
        g.emit_negative("ConversationEvent", "scope-" + suffix, error, raw(ev), cddl)

    h = heads["service-head"]
    i = installs["service-installation-with-head"]
    for kind, body, tag in ((19, h, "head"), (20, i, "installation")):
        neg(f"{tag}-missing-kind", "missing_field", kind, mdel(body, 0))
        neg(f"{tag}-missing-bytes", "missing_field", kind, mdel(body, 1))
        neg(f"{tag}-kind-zero", "value_range", kind, mset(body, 0, 0))
        neg(f"{tag}-kind-three", "value_range", kind, mset(body, 0, 3))
        neg(f"{tag}-kind-text", "wrong_type", kind, mset(body, 0, "service"))
        neg(f"{tag}-empty-bytes", "value_range", kind, mset(body, 1, B(b"")))
        neg(f"{tag}-bytes-as-text", "wrong_type", kind, mset(body, 1, "envelope"))
        neg(f"{tag}-bytes-as-map", "wrong_type", kind, mset(body, 1, M([1, B(b"x")])))
        neg(f"{tag}-unknown-key", "unknown_field", kind, mset(body, 3, B(b"x")))
        neg(f"{tag}-over-limit", "value_range", kind, mset(body, 1, B(b"\x00" * (LIMIT + 1))), "n/a")
    neg("head-carries-installation-key", "unknown_field", 19, mset(h, 2, B(head)))
    neg("installation-empty-head", "value_range", 20, mset(i, 2, B(b"")))
    neg("installation-head-as-text", "wrong_type", 20, mset(i, 2, "head"))
    # the two kinds may not swap bodies
    neg("head-kind-with-installation-body", "unknown_field", 19, i)


def legacy_cases():
    """The first positive of each kind, expected rejected as a later-wave value by W0 and W1 decoders."""
    out = []
    for v in g.VECTORS:
        if v["expect"] == "accept" and v["id"].endswith(("scope-service-head", "scope-service-installation")):
            out.append({**v, "expect": "reject", "error": "value_range"})
    return out


def w4_registry(work):
    """The W1 overlay, then the W4 markers of the two kinds lifted, as `Registry::load_w4` does."""
    reg = work / "w4"
    subprocess.run([sys.executable, W1_OVERLAY, reg], stdout=subprocess.DEVNULL, check=True)
    path = reg / "om-numeric-fields.json"
    f = json.loads(path.read_text())
    for k in ("19", "20"):
        assert f["enum_value_waves"]["event_kind"].pop(k) == "W4"
    path.write_text(json.dumps(f))
    return reg


def w1_registry(work):
    reg = work / "w1"
    subprocess.run([sys.executable, W1_OVERLAY, reg], stdout=subprocess.DEVNULL, check=True)
    return reg


def compare(work, name, registry, cases):
    vector_path = work / f"{name}.json"
    vector_path.write_text(json.dumps({"vectors": cases}))
    args = []
    for codec, command in CODECS.items():
        with (work / f"{name}-{codec}.json").open("w") as result:
            subprocess.run([*map(str, command), str(vector_path)], env={**os.environ, "OM_REG": str(registry)},
                           stdout=result, check=True)
        args.extend([codec, result.name])
    r = subprocess.run([sys.executable, V5 / "gen/compare.py", vector_path, *args], capture_output=True, text=True)
    print(f"{name}: {len(cases)} vectors, codecs {'agree' if r.returncode == 0 else 'DISAGREE'}", flush=True)
    if r.returncode:
        print(r.stdout, r.stderr)
        sys.exit(1)


def cddl(work):
    d = work / "cddl"
    d.mkdir()
    spec = d / "spec.cddl"
    spec.write_text(f"root = {ROOT}\n" + "".join((REPO / f"spec/cddl/{f}.cddl").read_text() + "\n" for f in FILES))
    cases = [(v["id"], v["cddl"] == "valid", cc.expand(v["hex"])) for v in g.VECTORS if v["cddl"] in ("valid", "invalid")]
    files = []
    for n, (_, _, b) in enumerate(cases):
        f = d / f"v{n:03d}.cbor"
        f.write_bytes(b)
        files.append(f)
    rr = cc.rust_validate(spec, files)
    rb = {}
    for n in range(0, len(files), 4):
        rb.update(cc.ruby_validate(spec, files[n:n + 4]))
    bad = [(vid, tool) for (vid, want, _), f in zip(cases, files) for tool, res in (("rust-cddl", rr), ("ruby-cddl", rb))
           if res[f.name] != want]
    print(f"cddl: {len(cases)} vectors, both tools {'agree' if not bad else 'DISAGREE'}")
    if bad:
        print(json.dumps(bad, indent=1))
        sys.exit(1)


def main(argv):
    emit()
    vectors = g.VECTORS
    for v in vectors:
        if v["expect"] == "accept":
            v["cddl"] = "valid"
    doc = {"adr": "ADR-0307", "note": "encoding only; structural placeholders for signatures", "vectors": vectors}
    text = json.dumps(doc, indent=1) + "\n"
    if "--update" in argv:
        OUT.write_bytes(gzip.compress(text.encode(), mtime=0))
    elif not OUT.exists() or gzip.decompress(OUT.read_bytes()).decode() != text:
        print("committed vectors differ from the generator: run with --update and review", file=sys.stderr)
        sys.exit(1)
    pos = sum(v["expect"] == "accept" for v in vectors)
    print(f"{len(vectors)} vectors ({pos} positive, {len(vectors) - pos} negative)")
    with tempfile.TemporaryDirectory(prefix="om-room-scope-wire-") as tmp:
        work = Path(tmp)
        compare(work, "w4", w4_registry(work), vectors)
        legacy = legacy_cases()
        compare(work, "legacy-w1", w1_registry(work), legacy)
        compare(work, "legacy-w0", REPO / "spec/registries", legacy)
        if "--no-cddl" not in argv:
            cddl(work)


if __name__ == "__main__":
    main(sys.argv[1:])
