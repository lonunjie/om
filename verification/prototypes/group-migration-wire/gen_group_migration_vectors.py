#!/usr/bin/env python3
"""ADR-0286 group migration wire vectors. Feasibility evidence, not product code.

Generates positive and negative vectors for GroupMigration (object 69), the GroupTransportFrame of group_frame_kind 7
(migration) and 8 (migration_welcome), the frame body structs FrameBodyMigration, FrameBodyMigrationWelcome and
FrameBodyProfileReady (kind 9), and the content of the MLS GroupContext extension om.group_profile (0xF04E), including
the in-place limit-only record of ADR-0328 (same MLS group id, no set-aside devices).

It reuses the V-005 generator (positive bytes from the unmodified verification/cbor/python_canonical.py encoder,
negatives from the same raw emitter), the V-004 group objects and the ADR-0189 carriage generator as modules.

Usage: gen_group_migration_vectors.py OUT.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(REPO / "verification/prototypes/v005-encoding/gen"))
sys.path.insert(0, str(REPO / "verification/prototypes/v004-group-wire"))
sys.path.insert(0, str(REPO / "verification/prototypes/group-transport-wire"))
import gen_vectors as g  # noqa: E402
from gen_vectors import B, M, det, mdel, mset, py_enc, raw, setof  # noqa: E402
import gen_group_vectors as v4  # noqa: E402
import gen_group_transport_vectors as gt  # noqa: E402  (widens g.TYPES to every registered type)

TYPES = g.TYPES
mget = g.mget

# ------------------------------------------------------------------ the record
MIG_ID = det("migration-id-1", 16)
OLD_GID = det("old-mls-group-id", 32)
NEW_GID = det("new-mls-group-id", 32)
SET_ASIDE = setof([B(v4.DEV[5]), B(v4.DEV[6])])


def migration(suffix="", mig_id=MIG_ID, frm=2, to=3, suite=0x0010, new_gid=NEW_GID, set_aside=SET_ASIDE, **extra):
    pairs = [[2, B(v4.CONV)], [3, B(mig_id)], [4, v4.GCS_TYPICAL_HASH], [5, 5], [6, 7], [7, B(OLD_GID)], [8, frm],
             [9, to], [10, suite], [11, B(new_gid)], [12, 7 * 86400]]
    if set_aside:
        pairs.append([13, set_aside])
    over = {int(k[1:]): v for k, v in extra.items()}
    pairs = [[k, over.pop(k, v)] for k, v in pairs] + [[k, v] for k, v in over.items()]
    return g.top("GroupMigration", *sorted(pairs, key=lambda p: p[0]))


RECORDS = {
    # classical profile 2 to the hybrid PQ profile 3, two old leaves without a profile-3 KeyPackage set aside
    "typical": migration(),
    "no-set-aside-devices": migration(set_aside=None),
    # ADR-0328: profile 3 to profile 4, a limit-only move in the same MLS group, nothing set aside
    "in-place-limit-only": migration(frm=3, to=4, new_gid=OLD_GID, set_aside=None),
    "set-aside-255": migration(set_aside=setof([B(det(f"aside-{i}", 16)) for i in range(255)])),
    "group-ids-64-bytes": migration(new_gid=det("new-gid-64", 64), k7=B(det("old-gid-64", 64))),
    "retention-bounds-low": migration(k12=3600),
    "retention-bounds-high": migration(k12=604800),
}
REC_MIN = RECORDS["no-set-aside-devices"]


def rec_bytes(r):
    env, _ = g.envelope("GroupMigration", r, ["device"])
    return py_enc(env)


def migration_hash(r):
    return g.digest_of("OM-GROUP-MIGRATION-HASH-v1", py_enc(r))


# binding_kind 4: not reducing, intent_hash = the record's hash, the state is unchanged, committer = the record's signer
def mig_binding(r, suffix):
    b = v4.binding(f"migration-{suffix}", 4, False, migration_hash(r), prev=v4.GCS_TYPICAL_HASH,
                   res=v4.GCS_TYPICAL_HASH, pe=7, re=8)
    env, _ = g.envelope("GroupCommitBinding", b, ["device"])
    return py_enc(env)


# ------------------------------------------------------------------ frame bodies
BODY_MIG = M([0, B(rec_bytes(RECORDS["typical"]))], [1, B(mig_binding(RECORDS["typical"], "typical"))],
             [2, B(det("mls-reinit-commit", 1400))])
BODY_MIG_REMOVES = M([0, B(rec_bytes(RECORDS["typical"]))], [1, B(mig_binding(RECORDS["typical"], "removes"))],
                     [2, B(det("mls-set-aside-removes", 900))])
BODY_MIG_IN_PLACE = M([0, B(rec_bytes(RECORDS["in-place-limit-only"]))],
                      [1, B(mig_binding(RECORDS["in-place-limit-only"], "in-place"))],
                      [2, B(det("mls-settings-commit", 700))])
TREE_BLOB = M([0, B(det("tree-blob-id", 32))], [1, "application/octet-stream"], [2, 2_400_000],
              [3, g.digest_of("OM-BLOB-CIPHERTEXT-HASH-v1", det("tree-ciphertext", 64))],
              [4, M([0, 1], [1, B(det("tree-content-key", 32))])], [5, ["https://home.example/v1/blobs/tree"]],
              [10, B(det("tree-read-cap", 32))])
BODY_WEL = M([0, B(MIG_ID)], [1, B(det("mls-migration-welcome", 1800))], [2, B(det("successor-ratchet-tree", 24000))])
BODY_WEL_BLOB = M([0, B(MIG_ID)], [1, B(det("mls-migration-welcome", 1800))], [3, TREE_BLOB])
BODY_READY = M([0, 3], [1, gt.REL1])

KIND = {"migration": 7, "migration_welcome": 8}


def frame(kind, body):
    return g.top("GroupTransportFrame", [2, KIND[kind]], [3, B(py_enc(body))])


FRAMES = {
    "migration-reinit": frame("migration", BODY_MIG),
    "migration-set-aside-removes": frame("migration", BODY_MIG_REMOVES),
    "migration-in-place-limit-only": frame("migration", BODY_MIG_IN_PLACE),
    "migration-welcome-tree-inline": frame("migration_welcome", BODY_WEL),
    "migration-welcome-tree-blob": frame("migration_welcome", BODY_WEL_BLOB),
}

# semantic fixtures: wire-valid, refused by Core (crates/om-core groups::migration and groups::carriage)
SEMANTIC = {
    "in-place-with-set-aside-devices": ("GroupMigration", migration(frm=3, to=4, new_gid=OLD_GID),
                                        "the same MLS group id is the in-place move, which never sets a device aside: group_id_reused"),
    "same-from-and-to-profile": ("GroupMigration", migration(to=2, suite=1),
                                 "from_profile equals to_profile: migration_no_change"),
}
# frame bodies Core drops as frame_body_invalid although the struct is well formed
SEMANTIC_STRUCTS = {
    "welcome-both-trees": (M([0, B(MIG_ID)], [1, B(det("mls-migration-welcome", 1800))],
                             [2, B(det("successor-ratchet-tree", 24000))], [3, TREE_BLOB]),
                           "exactly one of ratchet_tree and ratchet_tree_blob"),
    "welcome-no-tree": (M([0, B(MIG_ID)], [1, B(det("mls-migration-welcome", 1800))]),
                        "exactly one of ratchet_tree and ratchet_tree_blob"),
    "welcome-blob-small-enough-to-inline": (mset(BODY_WEL_BLOB, 3, mset(TREE_BLOB, 2, 24000)),
                                            "a tree blob only when the tree would not fit inline (ADR-0322)"),
    "welcome-blob-other-media-type": (mset(BODY_WEL_BLOB, 3, mset(TREE_BLOB, 1, "image/png")),
                                      "the tree blob's media type is application/octet-stream"),
    "welcome-blob-with-filename": (mset(BODY_WEL_BLOB, 3, mset(TREE_BLOB, 6, "tree.bin")),
                                   "the tree blob carries no filename"),
    "welcome-blob-without-read-cap": (mset(BODY_WEL_BLOB, 3, mdel(TREE_BLOB, 10)),
                                      "the tree blob carries a read capability"),
    "welcome-blob-without-locations": (mset(BODY_WEL_BLOB, 3, mdel(TREE_BLOB, 5)),
                                       "the tree blob carries somewhere to fetch it"),
    "welcome-empty-mls-welcome": (mset(BODY_WEL, 1, B(b"")), "the MLS Welcome is not empty"),
    "migration-empty-mls-commit": (mset(BODY_MIG, 2, B(b"")), "the MLS Commit is not empty"),
}

POSITIVES = [("GroupMigration", k, v, ["device"], k == "typical") for k, v in RECORDS.items()]
POSITIVES += [("GroupTransportFrame", k, v, None, False) for k, v in FRAMES.items()]


def gen():
    g.VECTORS.clear()
    for p in POSITIVES:
        g.emit_positive(*p)
    name, base = "GroupMigration", REC_MIN
    ext = mset(base, 23, M(["org.example.nice-to-have", M([0, False], [1, M(["hint", "x"])])]))
    g.emit_positive(name, "noncritical-extension-preserved", ext, ["device"], False)
    for suffix, err, mut, cddl in g.body_mutations(name, base):
        if suffix == "nonminimal-int":
            mut = mset(base, 0, {"$nonmin": mget(base, 0), "w": 3})
        g.emit_negative(name, suffix, err, g.wrap_top(name, mut), cddl)
    g.emit_negative(name, "trailing-bytes", "trailing_bytes", g.wrap_top(name, base) + b"\x00")
    g.emit_negative(name, "truncated", "truncated", g.wrap_top(name, base)[:-1])
    big = mset(base, 23, M(["org.example.padding", M([0, False], [1, B(b"\x00" * TYPES[name]["max_bytes"])])]))
    g.emit_negative(name, "over-size-limit", "size_limit", g.wrap_top(name, big))
    env, _ = g.envelope(name, base)
    g.emit_negative(name, "envelope-no-signatures", "value_range", raw(mset(env, 2, [])))
    g.emit_negative(name, "envelope-unknown-key", "unknown_field", raw(mset(env, 3, 0)))

    def neg(suffix, err, mutated, cddl="invalid"):
        g.emit_negative(name, suffix, err, g.wrap_top(name, mutated), cddl)

    full = RECORDS["typical"]
    neg("migration-id-15-bytes", "value_range", mset(full, 3, B(MIG_ID[:15])))
    neg("migration-id-17-bytes", "value_range", mset(full, 3, B(det("m", 17))))
    neg("migration-id-missing", "missing_field", mdel(full, 3))
    neg("conversation-id-31-bytes", "value_range", mset(full, 2, B(v4.CONV[:31])))
    neg("previous-state-hash-missing", "missing_field", mdel(full, 4))
    neg("previous-state-hash-alg-2", "value_range", mset(full, 4, M([0, 2], [1, B(det("h", 32))])))
    neg("previous-state-version-0", "value_range", mset(full, 5, 0))
    neg("previous-mls-epoch-missing", "missing_field", mdel(full, 6))
    neg("previous-mls-epoch-negative", "wrong_type", mset(full, 6, -1))
    neg("old-group-id-15-bytes", "value_range", mset(full, 7, B(det("g", 15))))
    neg("old-group-id-65-bytes", "value_range", mset(full, 7, B(det("g", 65))))
    neg("new-group-id-15-bytes", "value_range", mset(full, 11, B(det("g", 15))))
    neg("new-group-id-missing", "missing_field", mdel(full, 11))
    neg("from-profile-0", "value_range", mset(full, 8, 0))
    neg("to-profile-65536", "value_range", mset(full, 9, 65536))
    neg("to-ciphersuite-0", "value_range", mset(full, 10, 0))
    neg("to-ciphersuite-missing", "missing_field", mdel(full, 10))
    neg("retention-3599", "value_range", mset(full, 12, 3599))
    neg("retention-604801", "value_range", mset(full, 12, 604801))
    neg("retention-missing", "missing_field", mdel(full, 12))
    neg("set-aside-empty", "value_range", mset(full, 13, []))
    neg("set-aside-256", "value_range", mset(full, 13, setof([B(det(f"aside-{i}", 16)) for i in range(256)])))
    neg("set-aside-device-15-bytes", "value_range", mset(full, 13, [B(det("d", 15))]))
    neg("set-aside-device-33-bytes", "value_range", mset(full, 13, [B(det("d", 33))]))
    neg("set-aside-unsorted", "set_order", mset(full, 13, list(reversed(SET_ASIDE))), "valid")
    neg("set-aside-duplicate", "set_order", mset(full, 13, [SET_ASIDE[0], SET_ASIDE[0]]), "valid")
    neg("set-aside-is-a-map", "wrong_type", mset(full, 13, M([0, SET_ASIDE[0]])))
    neg("unknown-key-14", "unknown_field", mset(full, 14, 1))

    F = "GroupTransportFrame"
    fb = FRAMES["migration-reinit"]
    g.emit_negative(F, "migration-frame-body-empty", "value_range", g.wrap_top(F, mset(fb, 3, B(b""))), "invalid")
    g.emit_negative(F, "migration-frame-body-missing", "missing_field", g.wrap_top(F, mdel(fb, 3)), "invalid")

    for key, (obj, o, rule) in SEMANTIC.items():
        g.emit_positive(obj, "semantic-" + key, o, ["device"], False)
        g.VECTORS[-1]["semantic_rule"] = rule
    return g.VECTORS


# ------------------------------------------------------------------ frame body structs and the GroupContext extension
# Replayed by crates/om-codec through check_struct (FrameBody*), by crates/om-core through decode_frame (frame_kind
# set) and GroupProfileExt::decode (OmGroupProfileExt), and validated against the CDDL rule by both CDDL tools.
STRUCT_ROOT = {"FrameBodyMigration": "frame-body-migration", "FrameBodyMigrationWelcome": "frame-body-migration-welcome",
               "FrameBodyProfileReady": "frame-body-profile-ready", "OmGroupProfileExt": "om-group-profile-ext"}
STRUCT_KIND = {"FrameBodyMigration": 7, "FrameBodyMigrationWelcome": 8}


def struct_vectors():
    out = []

    def add(struct, suffix, expect, error, value, cddl, note="", core=None):
        b = value if isinstance(value, bytes) else raw(value)
        v = {"id": f"{struct}/{suffix}", "struct": struct, "expect": expect, "error": error, "cddl": cddl,
             "hex": b.hex(), "note": note}
        if struct in STRUCT_KIND:
            v["frame_kind"] = STRUCT_KIND[struct]
            v["core"] = core or ("accept" if expect == "accept" else "reject")
        out.append(v)

    Mg, W, P, X = "FrameBodyMigration", "FrameBodyMigrationWelcome", "FrameBodyProfileReady", "OmGroupProfileExt"
    add(Mg, "reinit", "accept", None, BODY_MIG, "valid")
    add(Mg, "set-aside-removes", "accept", None, BODY_MIG_REMOVES, "valid")
    add(Mg, "in-place-limit-only", "accept", None, BODY_MIG_IN_PLACE, "valid")
    add(Mg, "neg/record-missing", "reject", "missing_field", mdel(BODY_MIG, 0), "invalid")
    add(Mg, "neg/binding-missing", "reject", "missing_field", mdel(BODY_MIG, 1), "invalid")
    add(Mg, "neg/commit-missing", "reject", "missing_field", mdel(BODY_MIG, 2), "invalid")
    add(Mg, "neg/commit-wrong-type", "reject", "wrong_type", mset(BODY_MIG, 2, "commit"), "invalid")
    add(Mg, "neg/unknown-key-3", "reject", "unknown_field", mset(BODY_MIG, 3, 1), "invalid")
    add(Mg, "neg/record-is-a-binding", "reject", "wrong_object_type", mset(BODY_MIG, 0, mget(BODY_MIG, 1)), "invalid")
    add(Mg, "neg/binding-is-a-record", "reject", "wrong_object_type", mset(BODY_MIG, 1, mget(BODY_MIG, 0)), "invalid")
    add(Mg, "neg/record-body-invalid", "reject", "value_range",
        mset(BODY_MIG, 0, B(rec_bytes(mset(RECORDS["typical"], 12, 60)))), "invalid")
    add(Mg, "neg/unsorted-keys", "reject", "unsorted_keys",
        {"$rawmap": [BODY_MIG["$map"][1], BODY_MIG["$map"][0], BODY_MIG["$map"][2]]}, "n/a")
    add(Mg, "neg/trailing-bytes", "reject", "trailing_bytes", raw(BODY_MIG) + b"\x00", "n/a")
    add(W, "tree-inline", "accept", None, BODY_WEL, "valid")
    add(W, "tree-blob", "accept", None, BODY_WEL_BLOB, "valid")
    add(W, "neg/migration-id-15-bytes", "reject", "value_range", mset(BODY_WEL, 0, B(MIG_ID[:15])), "invalid")
    add(W, "neg/migration-id-missing", "reject", "missing_field", mdel(BODY_WEL, 0), "invalid")
    add(W, "neg/welcome-missing", "reject", "missing_field", mdel(BODY_WEL, 1), "invalid")
    add(W, "neg/tree-empty", "reject", "value_range", mset(BODY_WEL, 2, B(b"")), "valid",
        "CDDL allows an empty bstr; the registry bound is 1..131000")
    add(W, "neg/tree-blob-wrong-type", "reject", "wrong_type", mset(BODY_WEL_BLOB, 3, B(det("ref", 32))), "invalid")
    add(W, "neg/tree-blob-missing-digest", "reject", "missing_field", mset(BODY_WEL_BLOB, 3, mdel(TREE_BLOB, 3)), "invalid")
    add(W, "neg/unknown-key-4", "reject", "unknown_field", mset(BODY_WEL, 4, 1), "invalid")
    add(W, "neg/over-the-frame-body-limit", "reject", "size_limit",
        mset(mset(BODY_WEL, 1, B(b"\x00" * 65000)), 2, B(b"\x00" * 66100)), "n/a",
        "a 65,000-byte Welcome and a 66,100-byte tree: the body is over 131,000 bytes")
    for key, (val, rule) in SEMANTIC_STRUCTS.items():
        st = W if key.startswith("welcome") else Mg
        add(st, "semantic/" + key, "accept", None, val, "valid", f"wire-valid; Core drops it: {rule}", core="reject")
    add(P, "typical", "accept", None, BODY_READY, "valid")
    add(P, "neg/profile-0", "reject", "value_range", mset(BODY_READY, 0, 0), "invalid")
    add(P, "neg/profile-65536", "reject", "value_range", mset(BODY_READY, 0, 65536), "invalid")
    add(P, "neg/release-missing", "reject", "missing_field", mdel(BODY_READY, 1), "invalid")
    add(P, "neg/release-key-package-missing", "reject", "missing_field", mset(BODY_READY, 1, mdel(gt.REL1, 1)), "invalid")
    add(P, "neg/unknown-key-2", "reject", "unknown_field", mset(BODY_READY, 2, 1), "invalid")
    EXT = M([0, 1], [1, 3], [2, B(MIG_ID)])
    add(X, "with-migration-id", "accept", None, EXT, "valid")
    add(X, "profile-only", "accept", None, M([0, 1], [1, 4]), "valid")
    add(X, "neg/version-2", "reject", "unknown_version", mset(EXT, 0, 2), "invalid")
    add(X, "neg/profile-0", "reject", "malformed", mset(EXT, 1, 0), "invalid")
    add(X, "neg/profile-missing", "reject", "malformed", mdel(EXT, 1), "invalid")
    add(X, "neg/migration-id-15-bytes", "reject", "malformed", mset(EXT, 2, B(MIG_ID[:15])), "invalid")
    add(X, "neg/unknown-key-3", "reject", "unknown_field", mset(EXT, 3, 1), "invalid")
    add(X, "neg/nonminimal-profile", "reject", "noncanonical_int", mset(EXT, 1, {"$nonmin": 3, "w": 2}), "n/a")
    return out


def main(out):
    vs = gen()
    ids = [v["id"] for v in vs]
    assert len(ids) == len(set(ids)), "duplicate vector ids"
    structs = struct_vectors()
    sids = [v["id"] for v in structs]
    assert len(sids) == len(set(sids)), "duplicate struct vector ids"
    Path(out).write_text(json.dumps({"vectors": vs, "structs": structs}, indent=1) + "\n")
    pos = sum(v["expect"] == "accept" for v in vs)
    print(f"wrote {len(vs)} vectors ({pos} positive, {len(vs) - pos} negative) and {len(structs)} struct vectors to {out}",
          file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1])
