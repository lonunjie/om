#!/usr/bin/env python3
"""ADR-0305 om.media.sfu.v1: validate the vectors against spec/cddl (common, media-sfu) with the two CDDL tools V-005
uses (Rust `cddl` 0.10.7, Ruby `cddl` 0.12.14). Feasibility evidence, not product code.

cddl_check_media_sfu.py VECTORS.json BUILD_DIR
Prints a JSON summary; exit 1 on disagreement.
"""
import json
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "verification/prototypes/v005-encoding/gen"))
import cddl_check as cc  # noqa: E402

FILES = ["common", "media-sfu"]


def main(vec_path, build):
    build = Path(build) / "cddl"
    subprocess.run(["rm", "-rf", str(build)], check=True)
    build.mkdir(parents=True)
    cases = defaultdict(list)
    for v in json.load(open(vec_path))["vectors"]:
        cases[v["root"]].append((v["id"], v["cddl"] == "valid", bytes.fromhex(v["hex"])))
    disagreements, n = [], 0
    for root, cs in sorted(cases.items()):
        d = build / root; d.mkdir()
        spec = d / "spec.cddl"
        spec.write_text(f"root = {root}\n" + "".join((REPO / f"spec/cddl/{f}.cddl").read_text() + "\n" for f in FILES))
        files = []
        for i, (_, _, b) in enumerate(cs):
            f = d / f"v{i:03d}.cbor"; f.write_bytes(b); files.append(f)
        rr, rb = cc.rust_validate(spec, files), cc.ruby_validate(spec, files)
        for (vid, want, _), f in zip(cs, files):
            n += 1
            for tool, res in (("rust-cddl", rr), ("ruby-cddl", rb)):
                if res[f.name] != want:
                    disagreements.append({"vector": vid, "tool": tool, "expected_valid": want, "got_valid": res[f.name]})
    print(json.dumps({"checked": n, "disagreements": disagreements}, indent=1))
    return 1 if disagreements else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
