"""BOARD-03 of ADR-0234: the Python half of the objection-board read pacing vector (the Home's own test is the other half).

The bucket and the schedule are computed here from the rule in the ADR, not from the Home's code.
"""
import hashlib
import hmac
import json
import unittest
from fractions import Fraction
from pathlib import Path

VECTOR = json.loads((Path(__file__).resolve().parents[1] / "verification/vectors/board-read-pacing-adr0234.json").read_text())
KEY = bytes.fromhex(VECTOR["key"])


def mac(digest: str) -> bytes:
    return hmac.new(KEY, bytes.fromhex(digest), hashlib.sha256).digest()


class Pacing:
    """One counter for each value of the first HMAC byte: at most `burst` tokens, one more every `refill_seconds`."""

    def __init__(self):
        self.counters = {}

    def read(self, digest: str, at: int) -> bool:
        bucket = mac(digest)[0]
        tokens, last = self.counters.get(bucket, (Fraction(VECTOR["burst"]), at))
        tokens = min(Fraction(VECTOR["burst"]), tokens + Fraction(at - last, VECTOR["refill_seconds"]))
        allowed = tokens >= 1
        self.counters[bucket] = (tokens - 1 if allowed else tokens, at)
        return allowed


class BoardReadPacing(unittest.TestCase):
    def test_the_values_frozen_by_the_adr(self):
        self.assertEqual(KEY, bytes(range(32)))
        self.assertEqual((VECTOR["buckets"], VECTOR["burst"], VECTOR["refill_seconds"]), (256, 10, 30))
        frozen = {
            "11" * 32: ("19c89035532577d8d991258817b7ff62e37dc37e42237d66034ad0ca5602fe0c", 25),
            "22" * 32: ("652cf36446a9606492097f64ea1bb8d03c93192ceb8082c2f5c1c29da6f22ab4", 101),
        }
        self.assertEqual({d["digest"]: (d["hmac"], d["bucket"]) for d in VECTOR["digests"]}, frozen)

    def test_hmac_and_bucket(self):
        for d in [*VECTOR["digests"], VECTOR["collision"]]:
            self.assertEqual(mac(d["digest"]).hex(), d["hmac"])
            self.assertEqual(mac(d["digest"])[0], d["bucket"])
        self.assertEqual(VECTOR["collision"]["bucket"], VECTOR["digests"][0]["bucket"])

    def test_the_schedule_is_the_same_for_every_digest(self):
        for d in VECTOR["digests"]:
            p = Pacing()
            self.assertEqual([p.read(d["digest"], s["at"]) for s in VECTOR["schedule"]], [s["allowed"] for s in VECTOR["schedule"]])

    def test_a_collision_shares_the_counter_and_other_buckets_do_not(self):
        p = Pacing()
        first, other = (d["digest"] for d in VECTOR["digests"])
        for _ in range(VECTOR["burst"]):
            self.assertTrue(p.read(first, 0))
        self.assertFalse(p.read(VECTOR["collision"]["digest"], 0))
        self.assertTrue(p.read(other, 0))


if __name__ == "__main__":
    unittest.main()
