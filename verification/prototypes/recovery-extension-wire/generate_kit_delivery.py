#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Vectors for recovery kit delivery between main devices (ADR-0451). Pass the built fixture-crypto binary.

The binary supplies only public keys and raw hybrid signatures from synthetic seeds. Python builds all CBOR,
hashes and KDF inputs itself; Core (crates/om-core/tests/recovery_kit_vectors.rs) is the second codec.
"""

import json
from pathlib import Path
import sys

from generate import ROOT, b, ds_hash, enc, numeric_map
from generate_v2 import (ACCOUNT, EPOCH, HOST, OLD_EPOCH, OLD_ROOT, PLACE, SCOPE, TRANSFER, FixtureCrypto,
                         auth_seed, entry, hkdf, mapping, policy, preimage, signed)

SOURCE, TARGET = b"\x22" * 16, b"\x33" * 16
INBOX = b"\x64" * 32


def build(crypto):
    seed = auth_seed(ROOT, EPOCH)
    current = policy(crypto, seed, EPOCH)
    commitment = ds_hash("OM-RECOVERY-POLICY-HASH-v1", current)
    read_cap, write_cap, record_key = (
        hkdf(b"", ROOT, label.encode() + SCOPE, 32) for label in (
            "OM-RECOVERY-RECORD-READ-CAP-v1", "OM-RECOVERY-RECORD-WRITE-CAP-v1", "OM-RECOVERY-RECORD-KEY-v1"))
    locator = ds_hash("OM-RECOVERY-RECORD-LOCATOR-v1", read_cap)

    def certificate(host=HOST, account=ACCOUNT, signer_seed=seed, snapshot=None):
        secrets = ds_hash("OM-RECOVERY-KIT-SECRETS-HASH-v1",
                          enc([b(write_cap), b(record_key), b(INBOX), None if snapshot is None else b(snapshot)]))
        body = enc(mapping(k0=1, k1=b(account), k2=EPOCH, k3=b(commitment), k4=b(SCOPE), k5=b(locator), k6=host,
                           k8=b(secrets)))
        signature = crypto.sign(signer_seed, preimage(PLACE, 2, account, body), 8)
        return signed(body, entry(account, 2, signature))

    proof = certificate()
    fields = {0: 77, 1: 1, 2: b(SCOPE), 3: HOST, 5: b(read_cap), 6: b(write_cap), 7: b(record_key), 8: b(INBOX),
              10: EPOCH, 12: b(proof)}

    def kit(**changes):
        merged = {**fields, **{int(k[1:]): v for k, v in changes.items()}}
        return enc(numeric_map({k: v for k, v in merged.items() if v is not None}))

    good = kit()
    digest = ds_hash("OM-RECOVERY-KIT-TRANSFER-HASH-v1", enc([b(ACCOUNT), EPOCH, b(commitment), b(good)]))

    def message(kind, sender, receiver, extra):
        head = {0: kind, 1: 2, 2: b(TRANSFER), 3: b(ACCOUNT), 4: b(sender), 5: b(receiver), 6: EPOCH,
                7: b(commitment), 8: b(digest)}
        return enc(numeric_map({**head, **extra}))

    long_host = ".".join(["a" * 63, "b" * 63, "c" * 63, "d" * 61])
    return {
        "account_id": ACCOUNT, "scope": SCOPE, "epoch": EPOCH, "host": HOST.encode(), "inbox_cap": INBOX,
        "source": SOURCE, "target": TARGET, "transfer_id": TRANSFER, "root": ROOT,
        "policy": current, "commitment": commitment, "kit": good, "digest": digest,
        "send": message(29, SOURCE, TARGET, {9: b(good), 10: b(current)}),
        "ack": message(30, TARGET, SOURCE, {}),
        "ack_binding": enc(["OM-RECOVERY-KIT-ACK-BIND-v1", b(ACCOUNT), b(SOURCE), b(TARGET), EPOCH, b(digest),
                            b(TRANSFER)]),
        "long_host_kit": kit(k3=long_host, k12=b(certificate(host=long_host))),
        "refused": {
            "swapped_write_cap": kit(k6=b(b"\x01" * 32)),
            "swapped_record_key": kit(k7=b(b"\x02" * 32)),
            "swapped_inbox_cap": kit(k8=b(b"\x03" * 32)),
            "added_relationship_key": kit(k9=b(b"\x04" * 32)),
            "other_host": kit(k3="other.example"),
            "other_read_cap": kit(k5=b(b"\x05" * 32)),
            "old_epoch_signer": kit(k12=b(certificate(signer_seed=auth_seed(OLD_ROOT, OLD_EPOCH)))),
            "other_account": kit(k12=b(certificate(account=b"\x12" * 32))),
            "uncertified_type_38": kit(k0=38, k12=None),
        },
    }


def hexed(value):
    if isinstance(value, dict):
        return {key: hexed(item) for key, item in value.items()}
    return value.hex() if isinstance(value, bytes) else value


if __name__ == "__main__":
    print(json.dumps(hexed(build(FixtureCrypto(Path(sys.argv[1])))), indent=1, sort_keys=True))
