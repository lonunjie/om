#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Emit the offline ADR-0230 fixtures RK2-02 and RK2-04 using synthetic keys.

Python builds and reads every byte and reaches every outcome on its own. The fixture-crypto binary, passed as the
first argument, supplies only public keys and raw hybrid signatures, and checks raw hybrid signatures.
"""

import argparse
import copy
import hashlib
import json
from pathlib import Path
import subprocess

from generate import RELATIONSHIP_KEY, ROOT, SCOPE, b32, ds_hash, relationship_sheet, snapshot_layer, whole_check
from generate_v2 import (
    ACCOUNT, ACS_SIG, EPOCH, FixtureCrypto, ORIGIN, POLICY_HASH, SELECTED, TARGET, auth_seed, b, credential, digest,
    enc, entry, hkdf, mapping, numeric_map, policy, preimage, sha, signed,
)
from generate_v3 import ACS_HASH, CRED_HASH, ORIGIN_OLD, SELECTED_KEY, TARGET_KEY
from gen_recovery_sheet_vectors import valid_host
from siv import open_

REQUEST_SIG = "OM-RECOVERY-REQUEST-SIG-v1"
RECOVERED = b"\x78" * 16
ANCHOR = 7
ANCHOR_PARENT = b"\x44" * 32
HOST = b"home.example"


# ---------------------------------------------------------------------------------------------------- RK2-02

class RelationshipEntry:
    """The relationship-code entry with a counted cipher. A key is released only after every check."""

    def __init__(self, root_sheet):
        self.root_sheet = root_sheet
        self.cipher_calls = 0

    def key(self, binary):
        expected = self.root_sheet
        if binary[:2] != b"\x02\x03" or expected[:2] != b"\x02\x01" or len(binary) != len(expected):
            return None
        if binary[34:-4] != expected[34:-4] or whole_check(binary[:-4]) != binary[-4:]:
            return None
        return binary[2:34]

    def open(self, binary, layer, aad):
        key = self.key(binary)
        if key is None:
            return None
        self.cipher_calls += 1
        try:
            return open_(key, layer[:12], aad, layer[12:])
        except ValueError:
            return None


def owner_checkpoint(raw):
    """The canonical OwnerRecoveryCheckpoint, or None."""
    if len(raw) < 82 or raw[:7] != bytes.fromhex("a5001827010102"):
        return None
    account, rest = raw[9:41], raw[42:]
    width = {24: 1, 25: 2, 26: 4, 27: 8}.get(rest[0], 0)
    generation = int.from_bytes(rest[1:1 + width], "big") if width else rest[0]
    rebuilt = enc(mapping(k0=39, k1=1, k2=b(account), k3=generation, k4=digest(raw[-32:])))
    return rebuilt if rebuilt == raw else None


def sheet_kind(raw):
    """"root" or "place" for a valid owner string, or None. The relationship kind has no meaning here."""
    if len(raw) == 35:
        return "root" if raw[32:] == sha(b"OM-RECOVERY-KEY-DISPLAY-CHECK" + raw[:32])[:3] else None
    if raw[:2] not in (b"\x01\x01", b"\x01\x02", b"\x02\x01"):
        return None
    fixed = 37 if raw[1] == 2 else 69
    if len(raw) < fixed + 4:
        return None
    end = fixed + raw[fixed - 1]
    host, tail = raw[fixed:end], raw[end:-4]
    if len(raw) < end + 4 or whole_check(raw[:-4]) != raw[-4:]:
        return None
    if not host.isascii() or not valid_host(host.decode("ascii")):
        return None
    if (owner_checkpoint(tail) is None) if raw[0] == 2 else tail:
        return None
    return "place" if raw[1] == 2 else "root"


def checked(body):
    return body + whole_check(body)


def separation():
    relationship = bytes.fromhex(relationship_sheet()["binary"])
    checkpoint = bytes.fromhex(relationship_sheet()["checkpoint"])
    place = SCOPE + b"\0\0" + bytes([len(HOST)]) + HOST

    def root_sheet(root):
        return checked(b"\x02\x01" + root + place + checkpoint)

    valid = {
        "v2_root": root_sheet(ROOT),
        "v1_root": checked(b"\x01\x01" + ROOT + place),
        "v1_place": checked(b"\x01\x02" + place),
        "legacy_root": ROOT + sha(b"OM-RECOVERY-KEY-DISPLAY-CHECK" + ROOT)[:3],
        "v2_relationship": relationship,
    }
    layer_fields = snapshot_layer()
    layer = bytes.fromhex(layer_fields["nonce"] + layer_fields["ciphertext_and_tag"])
    aad = bytes.fromhex(layer_fields["aad"])
    entry_point = RelationshipEntry(valid["v2_root"])

    def submit(binary, aad=aad):
        before = entry_point.cipher_calls
        opened = entry_point.open(binary, layer, aad)
        return {"cipher_calls": entry_point.cipher_calls - before, "opened": opened is not None}

    submissions = {
        name: {"binary": raw.hex(), "compact": b32(raw), "owner_entry": sheet_kind(raw), **submit(raw)}
        for name, raw in valid.items()
    }

    # Every version and kind byte over each valid layout, always with a correct final check. The one pair that
    # reaches the cipher turns the root sheet into a relationship code whose key is the root (open question Q6).
    sweeps = {}
    for name in ("v2_root", "v1_root", "v1_place"):
        transcript, accepted = hashlib.sha256(), {"root": [], "place": [], "relationship": []}
        before = entry_point.cipher_calls
        for version in range(256):
            for kind in range(256):
                raw = checked(bytes([version, kind]) + valid[name][2:-4])
                transcript.update(raw)
                owner = sheet_kind(raw)
                if owner:
                    accepted[owner].append([version, kind])
                if submit(raw)["cipher_calls"]:
                    accepted["relationship"].append([version, kind])
        sweeps[name] = {
            "submissions": 65536, "submissions_sha256": transcript.hexdigest(), "accepted": accepted,
            "cipher_calls": entry_point.cipher_calls - before,
        }

    def changed(at, value):
        body = bytearray(relationship[:-4])
        assert body[at] != value
        body[at] = value
        return checked(bytes(body))

    mismatched = {
        "scope": changed(34, 0xA1), "port": changed(67, 1), "host": changed(69, ord("g")),
        "checkpoint": changed(len(relationship) - 5, 0x23),
    }
    other_scope = enc(["OM-RECOVERY-RELATIONSHIP-SNAPSHOT-AEAD-AD-v1", b(b"\xb1" * 32), 0x1234, 1])

    derived = {
        name: hkdf(b"", ROOT, label.encode() + SCOPE, 32)
        for name, label in {
            "read_cap": "OM-RECOVERY-RECORD-READ-CAP-v1", "write_cap": "OM-RECOVERY-RECORD-WRITE-CAP-v1",
            "record_key": "OM-RECOVERY-RECORD-KEY-v1",
            "snapshot_key": "OM-RECOVERY-RELATIONSHIP-SNAPSHOT-KEY-v1",
        }.items()
    }
    derived["locator"] = ds_hash("OM-RECOVERY-RECORD-LOCATOR-v1", derived["read_cap"])
    seed = auth_seed(ROOT, EPOCH)
    derived.update(auth_ed25519_seed=seed[:32], auth_mldsa_seed=seed[32:])
    assert RELATIONSHIP_KEY not in (ROOT, *derived.values())
    # The code holds the drawn key as it is, and neither code holds the other's secret.
    assert relationship[2:34] == RELATIONSHIP_KEY and ROOT not in relationship
    assert RELATIONSHIP_KEY not in valid["v2_root"]
    # Another root with the same place and checkpoint leaves the relationship code unchanged and accepted.
    second = RelationshipEntry(root_sheet(b"\x99" * 32))
    assert second.key(relationship) == RELATIONSHIP_KEY

    return {
        "root": ROOT.hex(), "relationship_key": RELATIONSHIP_KEY.hex(), "scope": SCOPE.hex(),
        "root_derived_values": {name: value.hex() for name, value in derived.items()},
        "layer": layer.hex(), "aad": aad.hex(),
        "submissions": submissions, "version_and_kind_sweeps": sweeps,
        "mismatched_public_fields": {
            name: {"binary": raw.hex(), **submit(raw)} for name, raw in mismatched.items()
        },
        "other_scope_context": {"aad": other_scope.hex(), **submit(relationship, other_scope)},
    }


# ---------------------------------------------------------------------------------------------------- RK2-04

def decode(raw):
    """Strict reader for the CBOR subset the evidence uses. Maps become dicts."""
    def item(at):
        major, info = raw[at] >> 5, raw[at] & 31
        at += 1
        if major == 7:
            return {20: False, 21: True, 22: None}[info], at
        if info >= 24:
            width = {24: 1, 25: 2, 26: 4, 27: 8}[info]
            info, at = int.from_bytes(raw[at:at + width], "big"), at + width
        if major == 0:
            return info, at
        if major in (2, 3):
            data = raw[at:at + info]
            assert len(data) == info
            return (data if major == 2 else data.decode()), at + info
        if major == 4:
            result = []
            for _ in range(info):
                value, at = item(at)
                result.append(value)
            return result, at
        assert major == 5
        fields = {}
        for _ in range(info):
            key, at = item(at)
            assert key not in fields
            fields[key], at = item(at)
        return fields, at

    value, end = item(0)
    assert end == len(raw)
    return value


class Stop(Exception):
    pass


def refuse(outcome, reason):
    raise Stop({"expected": outcome, "reason": reason})


NEEDS, INVALID = "needs_evidence", "integrity_failure"


class Reader:
    """The sheet-only walk of ADR-0230 sections 5 and 6, for one unchanged recovery policy before any recovery."""

    def __init__(self, crypto):
        self.crypto = crypto

    def valid(self, public, label, role, signer, body, signature):
        return subprocess.check_output(
            [self.crypto.binary, "--verify", public.hex(), signature.hex()],
            input=preimage(label, role, signer, body),
        ) == b"true\n"

    def classify(self, checkpoint, wire):
        try:
            return self.walk(decode(checkpoint), decode(wire))
        except Stop as stop:
            return stop.args[0]

    def walk(self, pin, evidence):
        segment, tail = evidence.get(4, []), evidence[1]
        if len(segment) > 56 or len(tail) > 8:
            refuse(INVALID, "state_bound")
        signed_states = [decode(raw) for raw in [*segment, *tail, evidence[0]]]
        bodies = [state[1] for state in signed_states]
        states = [decode(body) for body in bodies]
        hashes = [ds_hash(ACS_HASH, body) for body in bodies]
        if any(state[2] != pin[2] for state in states):
            refuse(INVALID, "account")
        at = [i for i, state in enumerate(states) if state[3] == pin[3]]
        if not at or (segment and at[0] != 0):
            refuse(NEEDS, "checkpoint_missing")
        start = at[0]
        if hashes[start] != pin[4][1]:
            refuse(INVALID, "checkpoint_conflict")
        if len(set(hashes)) != len(hashes):
            refuse(INVALID, "duplicate_state")
        credentials = {ds_hash(CRED_HASH, raw): decode(raw) for raw in evidence[2]}
        needed = {ref[1][1] for state in states for ref in state[13]}
        if len(credentials) != len(evidence[2]) or not credentials.keys() <= needed:
            refuse(INVALID, "credential_extra")
        if credentials.keys() != needed:
            refuse(NEEDS, "credential_missing")
        if ds_hash(POLICY_HASH, evidence[3]) != states[-1][10][1]:
            refuse(INVALID, "policy_mismatch")
        dossiers = {item[0]: item for item in evidence.get(5, [])}
        for i in range(start + 1, len(states)):
            parent, child = states[i - 1], states[i]
            if child[3] != parent[3] + 1:
                refuse(NEEDS, "state_missing")
            if child[4][1] != hashes[i - 1]:
                refuse(INVALID, "broken_link")
            votes = signed_states[i][2]
            if any(vote[2] == 2 for vote in votes):
                dossier = dossiers.get(hashes[i])
                if dossier is None:
                    refuse(NEEDS, "dossier_missing")
                if not self.recovery_link(parent, hashes[i - 1], child, bodies[i], votes, dossier):
                    refuse(INVALID, "recovery_link_invalid")
                # ADR-0249: no positive older-sheet result, although the candidate link checks out.
                refuse(NEEDS, "recovery_link")
            keys = {ref[0]: credentials[ref[1][1]][5] for ref in parent[13]}
            if child[10] != parent[10] or not all(
                vote[2] == 1 and vote[0] in parent[5]
                and self.valid(keys[vote[0]], ACS_SIG, 1, vote[0], bodies[i], vote[3])
                for vote in votes
            ):
                refuse(INVALID, "transition_invalid")
        return {"expected": "verified_ordinary_prefix", "reason": None}

    def recovery_link(self, parent, parent_hash, child, child_body, votes, dossier):
        old, new = dossier[1], dossier[2]
        if ds_hash(POLICY_HASH, old) != parent[10][1] or ds_hash(POLICY_HASH, new) != child[10][1]:
            return False
        method = decode(old)
        public, request = method[3][0][1], decode(dossier[3])
        body, proof = decode(request[1]), request[2][0]
        target = (body[4], body[5][1])
        if (body[2], body[3], body[6][1]) != (ACCOUNT, method[7], parent_hash):
            return False
        if [target] != [(ref[0], ref[1][1]) for ref in child[13]] or child[5] != [target[0]]:
            return False
        return (
            self.valid(public, REQUEST_SIG, 2, ACCOUNT, request[1], proof[3])
            and len(votes) == 1 and votes[0][0] == ACCOUNT
            and self.valid(public, ACS_SIG, 2, ACCOUNT, child_body, votes[0][3])
        )


def writer(states, *, acknowledged=True, recovered=False):
    """What a writer with `states` signed states from the anchor through the head stores, and may call "on"."""
    earlier = states - 1
    segment, tail = max(earlier - 8, 0), min(earlier, 8)
    fits = segment <= 56
    if not fits or recovered:
        status = "needs_new_safety_code"
    else:
        status = "on" if acknowledged else None
    return {"segment": segment if fits else 0, "tail": tail, "head": 1, "status": status}


def chain_vectors(crypto):
    reader = Reader(crypto)
    seed = auth_seed(ROOT, EPOCH)
    current, following = policy(crypto, seed, EPOCH), policy(crypto, auth_seed(ROOT, EPOCH + 1), EPOCH + 1)
    commitment = ds_hash(POLICY_HASH, current)
    bodies = {
        ORIGIN: credential(crypto, ORIGIN, ORIGIN_OLD, 0x91), SELECTED: credential(crypto, SELECTED, SELECTED_KEY, 0x92),
        TARGET: credential(crypto, TARGET, TARGET_KEY, 0x93),
        RECOVERED: credential(crypto, RECOVERED, bytes([0x85]) * 64, 0x95),
    }
    refs = {device: ds_hash(CRED_HASH, body) for device, body in bodies.items()}

    def state(generation, previous, controllers, messaging, revoked, epoch, policy_hash=commitment):
        fields = {
            0: 1, 1: 1, 2: b(ACCOUNT), 3: generation, 4: digest(previous), 5: [b(d) for d in controllers],
            9: mapping(k0=1), 10: digest(policy_hash), 11: 1,
            13: [mapping(k0=b(d), k1=digest(refs[d])) for d in (*controllers, *messaging)],
        }
        if messaging:
            fields[7] = [b(d) for d in messaging]
        if revoked:
            fields[8] = [b(d) for d in revoked]
        if epoch:
            fields[12] = [mapping(k0=b(ORIGIN), k1=epoch)]
        return enc(numeric_map(fields))

    def vote(key, signer, body, randomness, role=1, label=ACS_SIG):
        return entry(signer, role, crypto.sign(key, preimage(label, role, signer, body), randomness))

    # The device removed in the state after the segment leaves one credential that only the segment refers to.
    chain, previous = [], ANCHOR_PARENT
    for offset in range(66):
        present = [TARGET] if offset < 2 else []
        body = state(ANCHOR + offset, previous, [ORIGIN, SELECTED], present, [] if present else [TARGET], offset + 1)
        chain.append((body, signed(body, vote(ORIGIN_OLD, ORIGIN, body, offset + 1))))
        previous = ds_hash(ACS_HASH, body)

    def checkpoint(index, flip=False):
        value = bytearray(ds_hash(ACS_HASH, chain[index][0]))
        value[-1] ^= flip
        return enc(mapping(k0=39, k1=1, k2=b(ACCOUNT), k3=ANCHOR + index, k4=digest(bytes(value))))

    active = [bodies[ORIGIN], bodies[SELECTED]]
    everyone = [*active, bodies[TARGET]]

    def fields(segment, tail, head, credentials, head_policy=current, dossiers=None):
        result = {0: head, 1: list(tail), 2: list(credentials), 3: head_policy}
        if segment:
            result[4] = list(segment)
        if dossiers:
            result[5] = dossiers
        return result

    def encode(value):
        result = {0: b(value[0]), 1: [b(s) for s in value[1]], 2: [b(c) for c in value[2]], 3: b(value[3])}
        if 4 in value:
            result[4] = [b(s) for s in value[4]]
        if 5 in value:
            result[5] = value[5]
        return enc(numeric_map(result))

    wires = [wire for _, wire in chain]
    base = fields(wires[:2], wires[2:10], wires[10], everyone)
    cases = {}

    def case(name, value, pin=None, open_question=None, **also):
        pin, wire = checkpoint(0) if pin is None else pin, encode(value)
        cases[name] = {
            "checkpoint": pin.hex(), "size": len(wire), "sha256": sha(wire).hex(), **reader.classify(pin, wire), **also,
        }
        if open_question:
            cases[name]["open_question"] = open_question
        return wire

    def edit(value, change):
        value = copy.deepcopy(value)
        change(value)
        return value

    base_wire = case("valid", base)
    case("anchor_inside_tail", fields([], wires[2:10], wires[10], active), checkpoint(5))
    case("sheet_anchor_hash_changed", base, checkpoint(0, flip=True), open_question="Q2")
    changed_anchor = state(ANCHOR, ANCHOR_PARENT, [ORIGIN, SELECTED], [TARGET], [], 99)
    signed_other = signed(changed_anchor, vote(ORIGIN_OLD, ORIGIN, changed_anchor, 99))
    case("carried_anchor_state_replaced", edit(base, lambda v: v[4].__setitem__(0, signed_other)), open_question="Q2")
    case("segment_absent", fields([], wires[2:10], wires[10], active))
    case("anchor_state_missing", edit(base, lambda v: v[4].pop(0)))
    case("segment_interior_state_missing", edit(base, lambda v: v[4].pop(1)))
    case("tail_interior_state_missing", edit(base, lambda v: v[1].pop(3)), open_question="Q3")
    case("duplicate_state", edit(base, lambda v: v[4].append(wires[1])), open_question="Q4")
    case("segment_only_credential_missing", edit(base, lambda v: v[2].pop(2)), open_question="Q3")
    case("extra_credential", edit(base, lambda v: v[2].append(bodies[RECOVERED])))
    case("duplicate_credential", edit(base, lambda v: v[2].append(bodies[TARGET])))
    case("head_policy_epoch_changed", edit(base, lambda v: v.__setitem__(3, following)), open_question="Q5")
    # The same interior state with another key epoch, under its old signature.
    altered = state(ANCHOR + 5, ds_hash(ACS_HASH, chain[4][0]), [ORIGIN, SELECTED], [], [TARGET], 98)
    old_votes = decode(wires[5])[2]
    altered = signed(altered, *(entry(v[0], v[2], v[3]) for v in old_votes))
    case("interior_key_epoch_changed", edit(base, lambda v: v[1].__setitem__(3, altered)), open_question="Q5")

    # An owner recovery as the head, after the same anchor, segment and tail.
    parent_hash = ds_hash(ACS_HASH, chain[9][0])
    recovered = state(
        ANCHOR + 10, parent_hash, [RECOVERED], [], [ORIGIN, SELECTED, TARGET], 0, ds_hash(POLICY_HASH, following),
    )

    def request(epoch):
        body = enc(mapping(
            k0=4, k1=1, k2=b(ACCOUNT), k3=epoch, k4=b(RECOVERED), k5=digest(refs[RECOVERED]), k6=digest(parent_hash),
            k7=b(b"\x79" * 16),
        ))
        return signed(body, vote(seed, ACCOUNT, body, 101, 2, REQUEST_SIG))

    def dossier(epoch=EPOCH):
        return [mapping(
            k0=b(ds_hash(ACS_HASH, recovered)), k1=b(current), k2=b(following), k3=b(request(epoch)),
        )]

    recovery_head = signed(recovered, vote(seed, ACCOUNT, recovered, 102, 2))
    crossing = fields(wires[:2], wires[2:10], recovery_head, [*everyone, bodies[RECOVERED]], following, dossier())
    crossing_wire = case(
        "recovery_link", crossing, open_question="Q1", adr_0230_outcome="saved_sheet_older_than_recovery",
    )
    case("recovery_link_without_dossier", edit(crossing, lambda v: v.pop(5)))
    case("recovery_link_after_missing_state", edit(crossing, lambda v: v[4].pop(1)))
    case("recovery_request_epoch_changed", edit(crossing, lambda v: v.__setitem__(5, dossier(EPOCH + 1))))
    fabricated = signed(recovered, entry(ACCOUNT, 2, bytes(len(decode(recovery_head)[2][0][3]))))
    case("fabricated_recovery_signature", edit(crossing, lambda v: v.__setitem__(0, fabricated)))

    case("window_of_65_states", fields(wires[:56], wires[56:64], wires[64], everyone))
    case("window_of_66_states", fields(wires[:57], wires[57:65], wires[65], everyone))
    case("window_of_66_states_as_written", fields([], wires[57:65], wires[65], active))

    return {
        "layout": {"anchor": 1, "segment_after_anchor": 1, "tail": 8, "head": 1},
        "evidence": base_wire.hex(), "recovery_evidence": crossing_wire.hex(), "reader": cases,
        "writer": [
            {"states": n, **options, **writer(n, **options)}
            for n, options in [
                *((n, {}) for n in (1, 2, 9, 10, 11, 65, 66)),
                (11, {"acknowledged": False}), (11, {"recovered": True}),
            ]
        ],
        "floors": floor_vectors(),
    }


class Floors:
    """Durable record floors by scope and lineage (ADR-0225 section 3). A None lineage is an older scope-only entry."""

    def __init__(self, stored):
        self.rows = {(row["scope"], row["locator"]): dict(row) for row in stored}

    def stored(self):
        return [self.rows[key] for key in sorted(self.rows, key=lambda key: (key[0], key[1] or ""))]

    def record(self, step):
        if not step["checks_pass"]:
            return "refused"
        key, legacy_key = (step["scope"], step["locator"]), (step["scope"], None)
        held, legacy = self.rows.get(key), self.rows.get(legacy_key)
        if held and held["account"] != step["account"]:
            return "conflict"
        if legacy and legacy["account"] != step["account"]:
            legacy = None
        if not held and not legacy and len(self.rows) >= 16:
            return "table_full"
        best = max((row for row in (held, legacy) if row), key=lambda row: row["generation"], default=None)
        new = {k: step[k] for k in ("scope", "locator", "account", "generation", "digest")}
        new["cancelled_days"] = None
        result = "accepted"
        if best and best["generation"] >= step["generation"]:
            if best["generation"] == step["generation"] and best["digest"] != step["digest"]:
                return "conflict"
            result = "older_record" if best["generation"] > step["generation"] else "accepted"
            new.update(generation=best["generation"], digest=best["digest"])
        if legacy:
            del self.rows[legacy_key]
        self.rows[key] = new
        return result

    def apply(self, step):
        operation = step["operation"]
        if operation == "record":
            return self.record(step)
        if operation == "restart":
            self.__init__(json.loads(json.dumps(self.stored())))
        elif operation == "cancel":
            self.rows[step["scope"], step["locator"]]["cancelled_days"] = 0
        elif operation == "days_pass":
            for row in self.rows.values():
                if row["cancelled_days"] is not None:
                    row["cancelled_days"] += step["days"]
            self.rows = {k: r for k, r in self.rows.items() if (r["cancelled_days"] or 0) < 400}
        elif operation == "forget":
            assert self.rows[step["scope"], step["locator"]]["cancelled_days"] is not None
            del self.rows[step["scope"], step["locator"]]
        return "done"


def floor_vectors():
    scope, other_scope = SCOPE.hex(), "b1" * 32
    account, other_account = ACCOUNT.hex(), "12" * 32

    def lineage(root):
        return ds_hash("OM-RECOVERY-RECORD-LOCATOR-v1", hkdf(b"", root, b"OM-RECOVERY-RECORD-READ-CAP-v1" + SCOPE, 32)).hex()

    first, second = lineage(ROOT), lineage(b"\x99" * 32)

    def record(locator, generation, content="a", account=account, scope=scope, checks_pass=True):
        return {
            "operation": "record", "scope": scope, "locator": locator, "account": account,
            "generation": generation << 20, "digest": sha(f"record {generation} {content}".encode()).hex(),
            "checks_pass": checks_pass,
        }

    def legacy(generation):
        row = record(None, generation)
        return {**{k: row[k] for k in ("scope", "locator", "account", "generation", "digest")}, "cancelled_days": None}

    def lineage_step(operation, locator):
        return {"operation": operation, "scope": scope, "locator": locator}

    restart = {"operation": "restart"}
    filler = [f"{n:02x}" * 32 for n in range(1, 16)]
    scenarios = {
        "lineage_and_scope": ([], [
            record(first, 17, checks_pass=False), record(first, 17), record(first, 17), restart,
            record(first, 16), record(first, 17, "b"), record(first, 18, account=other_account),
            record(first, 3, scope=other_scope), record(second, 1), record(first, 18), restart, record(first, 17),
            record(second, 2),
        ]),
        "older_entry_keeps_higher_floor": ([legacy(5)], [
            record(filler[0], 1, account=other_account), restart, record(first, 4), restart, record(first, 4),
            record(second, 1), record(first, 5),
        ]),
        "older_entry_is_raised": ([legacy(5)], [record(first, 6), restart, record(first, 5)]),
        "capacity_and_retention": ([legacy(5)], [
            *(record(locator, 1, account=other_account) for locator in filler),
            record(second, 9, account=other_account), record(first, 6), restart,
            record(second, 9, account=other_account), lineage_step("cancel", filler[0]),
            {"operation": "days_pass", "days": 399}, restart, record(second, 9, account=other_account),
            {"operation": "days_pass", "days": 1}, record(second, 9, account=other_account),
            lineage_step("cancel", filler[1]), lineage_step("forget", filler[1]),
        ]),
    }
    result = {}
    for name, (initial, steps) in scenarios.items():
        floors, played = Floors(initial), []
        for step in steps:
            outcome = floors.apply(step)
            played.append({**step, "result": outcome, "entries": len(floors.rows)})
        result[name] = {"initial": initial, "steps": played, "final": floors.stored()}
    return result


def build(crypto):
    return {"RK2-02": separation(), "RK2-04": chain_vectors(crypto)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture_crypto", type=Path)
    args = parser.parse_args()
    print(json.dumps(build(FixtureCrypto(args.fixture_crypto)), indent=2))
