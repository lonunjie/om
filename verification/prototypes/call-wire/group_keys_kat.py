#!/usr/bin/env python3
"""ADR-0293 group-call key schedule: known answers from an implementation independent of om-core.

Written from the registry text (spec/registries/om-domain-separation.json, OM-CALL-GROUP-*) and RFC 9180, not from
the Rust code. The ML-KEM/X25519 encapsulation itself is checked by the draft's own vectors in om-core; this file starts
from the HPKE shared secret and covers everything OM adds: the infos, the exporter context, the chain, the set digest,
the key id, the wrap and the media base key, and the ADR-0300 sealed session description (OM-CALL-GROUP-PAIR-DESC-*).

    python3 group_keys_kat.py out.json          write the known answers
    python3 group_keys_kat.py --check out.json  recompute and compare
"""
import hashlib
import hmac
import json
import sys

from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305

PROFILE_V1 = 1
SUITE = b"HPKE" + (0x647A).to_bytes(2, "big") + (1).to_bytes(2, "big") + (3).to_bytes(2, "big")


def enc_head(major, n):
    if n < 24:
        return bytes([major << 5 | n])
    for ai, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
        if n < 1 << (8 * size):
            return bytes([major << 5 | ai]) + n.to_bytes(size, "big")
    raise ValueError(n)


def cbor(x):
    """Canonical OM-CBOR for the shapes used here: uint, bytes, text, array, uint-keyed map."""
    if isinstance(x, bool):
        raise TypeError
    if isinstance(x, int):
        return enc_head(0, x)
    if isinstance(x, bytes):
        return enc_head(2, len(x)) + x
    if isinstance(x, str):
        b = x.encode()
        return enc_head(3, len(b)) + b
    if isinstance(x, list):
        return enc_head(4, len(x)) + b"".join(cbor(i) for i in x)
    if isinstance(x, dict):
        items = sorted((cbor(k), cbor(v)) for k, v in x.items())
        return enc_head(5, len(items)) + b"".join(k + v for k, v in items)
    raise TypeError(type(x))


def sha256(b):
    return hashlib.sha256(b).digest()


def ds_hash(label, body):
    return sha256(cbor([label, body]))


def digest(h):
    return {0: 1, 1: h}


def hkdf_extract(salt, ikm):
    return hmac.new(salt, ikm, hashlib.sha256).digest()


def hkdf_expand(prk, info, n):
    out, t, i = b"", b"", 1
    while len(out) < n:
        t = hmac.new(prk, t + info + bytes([i]), hashlib.sha256).digest()
        out += t
        i += 1
    return out[:n]


def hkdf(salt, ikm, info, n=32):
    return hkdf_expand(hkdf_extract(salt, ikm), info, n)


def labeled_extract(salt, label, ikm):
    return hkdf_extract(salt, b"HPKE-v1" + SUITE + label + ikm)


def labeled_expand(prk, label, info, n):
    return hkdf_expand(prk, n.to_bytes(2, "big") + b"HPKE-v1" + SUITE + label + info, n)


def hpke_export(shared_secret, info, exporter_context, n):
    """RFC 9180 base mode KeySchedule, then Export."""
    psk_id_hash = labeled_extract(b"", b"psk_id_hash", b"")
    info_hash = labeled_extract(b"", b"info_hash", info)
    ctx = b"\x00" + psk_id_hash + info_hash
    secret = labeled_extract(shared_secret, b"secret", b"")
    exporter_secret = labeled_expand(secret, b"exp", ctx, 32)
    return labeled_expand(exporter_secret, b"sec", exporter_context, n)


def hpke_seal(shared_secret, info, aad, pt):
    """RFC 9180 base mode KeySchedule, then the first Seal (sequence 0, so the nonce is base_nonce)."""
    psk_id_hash = labeled_extract(b"", b"psk_id_hash", b"")
    info_hash = labeled_extract(b"", b"info_hash", info)
    ctx = b"\x00" + psk_id_hash + info_hash
    secret = labeled_extract(shared_secret, b"secret", b"")
    key = labeled_expand(secret, b"key", ctx, 32)
    base_nonce = labeled_expand(secret, b"base_nonce", ctx, 12)
    return ChaCha20Poly1305(key).encrypt(base_nonce, pt, aad)


def desc_info(call, conv, s_dev, s_j, r_dev, r_j, r_key, kind):
    return cbor(["OM-CALL-GROUP-PAIR-DESC-HPKE-INFO-v1", PROFILE_V1, call, conv, s_dev, s_j, r_dev, r_j,
                 digest(ds_hash("OM-CALL-GROUP-JOIN-KEY-HASH-v1", r_key)), kind])


def desc_aad(seq, epoch):
    return cbor(["OM-CALL-GROUP-PAIR-DESC-HPKE-INFO-v1", seq, epoch])


def pair_info(call, conv, s_dev, s_j, r_dev, r_j, r_key):
    return cbor(["OM-CALL-GROUP-PAIR-HPKE-INFO-v1", PROFILE_V1, call, conv, s_dev, s_j, r_dev, r_j,
                 digest(ds_hash("OM-CALL-GROUP-JOIN-KEY-HASH-v1", r_key))])


def chain(link0, g):
    link = link0
    for i in range(1, g + 1):
        link = hkdf(bytes(32), link, cbor(["OM-CALL-GROUP-CHAIN-KDF-v1", i]))
    return link


def set_digest(members):
    enc = sorted({cbor({0: d, 1: j}) for d, j in members})
    return ds_hash("OM-CALL-GROUP-SET-HASH-v1", enc_head(4, len(enc)) + b"".join(enc))


def kid(call, dev, j, g):
    mac = hmac.new(call, cbor(["OM-CALL-GROUP-KID-MAC-v1", dev]), hashlib.sha256).digest()
    return int.from_bytes(mac[:5], "big") << 24 | (j % 256) << 16 | (g % 65536)


def wrap_info(call, epoch, g, sdig, s_dev, s_j, r_dev, r_j):
    return cbor(["OM-CALL-GROUP-WRAP-KDF-v1", PROFILE_V1, call, epoch, g, digest(sdig), s_dev, s_j, r_dev, r_j,
                 kid(call, s_dev, s_j, g)])


def media_base(call, dev, g, base):
    return hkdf(call, base, cbor(["OM-CALL-MEDIA-BASE-KDF-v1", dev, b"", g]))


def cases():
    out = []
    for name, (call, conv, a, aj, b, bj, epoch, g, extra) in {
        "two-devices": (bytes([7]) * 16, bytes([9]) * 32, bytes([0xA1]) * 16, 1, bytes([0xB2]) * 16, 3, 7, 3, []),
        "rejoined-large-generation": (bytes(range(16)), bytes(range(32, 0, -1)), bytes([1]) * 16, 255,
                                      bytes([2]) * 16, 2, 2 ** 40, 70_000, [(bytes([3]) * 16, 1)]),
    }.items():
        r_key = hashlib.shake_256(b"join-key-" + name.encode()).digest(1216)
        ss = sha256(b"shared-secret-" + name.encode())
        salt = sha256(b"salt-" + name.encode())
        base = sha256(b"base-" + name.encode())
        info = pair_info(call, conv, a, aj, b, bj, r_key)
        link0 = hpke_export(ss, info, cbor(["OM-CALL-GROUP-PAIR-EXPORT-KDF-v1"]), 32)
        link_g = chain(link0, g)
        members = [(a, aj), (b, bj)] + extra
        sdig = set_digest(members)
        winfo = wrap_info(call, epoch, g, sdig, a, aj, b, bj)
        key = hkdf(salt, link_g, winfo)
        wrapped = ChaCha20Poly1305(key).encrypt(bytes(12), base, winfo)
        h = lambda x: x.hex()
        dkind, seq = (1, 3) if name == "two-devices" else (3, 4294967295)
        sdp = b"v=0\r\no=- 46117317 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" + name.encode()
        dinfo = desc_info(call, conv, a, aj, b, bj, r_key, dkind)
        daad = desc_aad(seq, epoch)
        out.append({
            "id": name,
            "in": {"call": h(call), "conversation": h(conv), "sender": [h(a), aj], "recipient": [h(b), bj],
                   "other_members": [[h(d), j] for d, j in extra], "recipient_join_key": h(r_key),
                   "hpke_shared_secret": h(ss), "mls_epoch": epoch, "generation": g, "epoch_salt": h(salt),
                   "sender_base_key": h(base)},
            "out": {"join_key_digest": h(ds_hash("OM-CALL-GROUP-JOIN-KEY-HASH-v1", r_key)), "pair_info": h(info),
                    "chain_0": h(link0), "chain_g": h(link_g), "participant_set_digest": h(sdig),
                    "kid": kid(call, a, aj, g), "wrap_info": h(winfo), "wrapped_key": h(wrapped),
                    "media_base_key": h(media_base(call, a, g, base))},
            "pair_description": {"kind": dkind, "seq": seq, "description": h(sdp), "info": h(dinfo), "aad": h(daad),
                                 "sealed": h(hpke_seal(ss, dinfo, daad, sdp))},
        })
    return {"about": "ADR-0293 group-call key schedule and ADR-0300 sealed description known answers (group_keys_kat.py)", "cases": out}


def main(argv):
    check = argv[:1] == ["--check"]
    path = argv[-1]
    doc = cases()
    text = json.dumps(doc, indent=1, sort_keys=True) + "\n"
    if check:
        if open(path).read() != text:
            print(f"{path}: known answers differ from the Python implementation", file=sys.stderr)
            return 1
        print(f"group keys: {len(doc['cases'])} cases match", file=sys.stderr)
        return 0
    open(path, "w").write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
