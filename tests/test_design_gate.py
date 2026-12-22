"""Tests for tools/design_gate.py (stdlib unittest): python3 -m unittest discover -s tests"""
import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import design_gate as g  # noqa: E402

GROUPS = "crates/om-core/src/groups.rs"
MAP = {
    "domains": {"crypto_1to1": {"docs": ["docs/C.md"]}, "groups": {"docs": ["docs/G.md"]}},
    "code_paths": [{"glob": "crates/**", "domains": ["crypto_1to1"], "full": ["crypto_1to1"]}],
}
GROUP_RULE = {"glob": GROUPS, "domains": ["groups"], "full": ["groups"]}
NARROW = {"code_paths": [
    {"glob": "crates/**", "full": ["crypto_1to1", "metadata_privacy"], "fallback": True},
    {"glob": "crates/narrowed.rs", "placed": True, "full": ["metadata_privacy"]},
    {"glob": "crates/event.rs", "placed": True, "full": ["time_ordering_events"]},
    {"glob": "crates/added.rs", "full": ["groups"]},
]}


class Fixture(unittest.TestCase):
    """A throwaway repository with its own map and summaries."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in ("ROOT", "MAP"):
            self.addCleanup(setattr, g, name, getattr(g, name))
        g.ROOT, g.MAP = self.root, self.root / "machine/architecture_map.json"
        self.git("init", "-q")
        self.write("docs/design-digests/groups.md", "x\n")
        self.write("docs/design-digests/crypto_1to1.md", "x\n")

    def git(self, *args):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.hooksPath=/dev/null", *args],
                              cwd=self.root, capture_output=True, text=True, check=True).stdout.strip()

    def write(self, path, text):
        p = self.root / path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)

    def commit(self, message, amap, path=GROUPS):
        self.write("machine/architecture_map.json", json.dumps(amap))
        self.write(path, message)
        self.git("add", "-A")
        self.git("commit", "-qm", message)
        return self.git("rev-parse", "HEAD")

    def run_quiet(self, fn, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            return fn(*args), out.getvalue()

    def msg(self, read, path=GROUPS):
        rules = dict(MAP, code_paths=MAP["code_paths"] + [GROUP_RULE, {"glob": "ui/**", "domains": ["groups"]}])
        self.write("machine/architecture_map.json", json.dumps(rules))
        self.write(path, read)
        self.git("add", path)
        self.write("msg", f"Change\n\nDesign-Read: {read}\nDesign-Departures: none\n")
        return self.run_quiet(g.cmd_commit_msg, str(self.root / "msg"))


class CommitMsgTests(Fixture):
    def test_full_trailer_and_old_form_pass(self):
        self.assertEqual(self.msg("crypto_1to1, groups")[0], 0)

    def test_summary_refused_for_full_domain(self):
        code, out = self.msg("crypto_1to1, groups (summary)")
        self.assertEqual(code, 1)
        self.assertIn("must be read in full: groups", out)

    def test_summary_accepted_for_neighbour(self):
        self.assertEqual(self.msg("groups (summary)", path="ui/a.ts")[0], 0)

    def test_full_does_not_apply_to_tests(self):
        self.assertEqual(self.msg("groups (summary), crypto_1to1 (summary)", path="crates/om-core/tests/x.rs")[0], 0)

    def test_summary_refused_when_there_is_none(self):
        (self.root / "docs/design-digests/groups.md").unlink()
        code, out = self.msg("groups (summary)", path="ui/a.ts")
        self.assertEqual(code, 1)
        self.assertIn("no summary", out)

    def test_missing_domain_still_refused(self):
        self.assertEqual(self.msg("crypto_1to1")[0], 1)


class AuditTests(Fixture):
    def audit_with(self, rules, message):
        base = self.commit("base", MAP, path="README")
        self.commit(message, rules)
        final = dict(MAP, code_paths=MAP["code_paths"] + [GROUP_RULE], design_gate_since=base)
        self.commit("later: add the rule", final, path="README")
        return self.run_quiet(g.cmd_audit)

    def test_new_demand_spares_older_commits(self):
        code, out = self.audit_with(MAP, "old\n\nDesign-Read: crypto_1to1\nDesign-Departures: none")
        self.assertEqual(code, 0, out)

    def test_demand_applies_once_in_the_commits_map(self):
        rules = dict(MAP, code_paths=MAP["code_paths"] + [GROUP_RULE])
        for read in ("crypto_1to1", "crypto_1to1, groups (summary)"):
            with self.subTest(read=read):
                self.setUp()
                code, out = self.audit_with(rules, f"new\n\nDesign-Read: {read}\nDesign-Departures: none")
                self.assertEqual(code, 1, out)


class PlacedFileTests(unittest.TestCase):
    def full(self, path):
        return g.full_for([path], NARROW)

    def test_placed_file_drops_the_fallback(self):
        self.assertEqual(self.full("crates/narrowed.rs"), {"metadata_privacy"})
        self.assertEqual(self.full("crates/event.rs"), {"time_ordering_events"})

    def test_unplaced_file_keeps_the_fallback(self):
        self.assertEqual(self.full("crates/other.rs"), {"crypto_1to1", "metadata_privacy"})

    def test_rule_that_only_adds_keeps_the_fallback(self):
        self.assertEqual(self.full("crates/added.rs"), {"crypto_1to1", "metadata_privacy", "groups"})

    def test_another_unplaced_change_brings_the_fallback_back(self):
        self.assertIn("crypto_1to1", g.full_for(["crates/narrowed.rs", "crates/other.rs"], NARROW))


class RepoMapTests(unittest.TestCase):
    def test_every_placed_file_exists(self):
        for rule in g.load()["code_paths"]:
            if rule.get("placed"):
                glob = rule["glob"]
                self.assertTrue((ROOT / glob[:-3]).is_dir() if glob.endswith("/**") else (ROOT / glob).is_file(), glob)

    def test_placement_by_area(self):
        amap = g.load()
        three = {"crypto_1to1", "identity_control_recovery", "metadata_privacy"}
        for path, want in (("crates/om-core/src/groups.rs", {"groups", "crypto_1to1", "metadata_privacy"}),
                           ("crates/om-core/src/room_topics.rs", {"groups", "communities_broadcast_topics", "time_ordering_events"}),
                           ("crates/om-core/src/engine.rs", three),
                           ("crates/om-core/src/channel.rs", three | {"communities_broadcast_topics"})):
            self.assertEqual(g.full_for([path], amap), want, path)

    def test_own_areas_are_full(self):
        amap = g.load()
        for path, dom in ((GROUPS, "groups"), ("packages/om-ui/src/groups/GroupChat.tsx", "groups"),
                          ("crates/om-core/src/publication.rs", "communities_broadcast_topics"),
                          ("crates/om-core/src/backup.rs", "storage_retention"),
                          ("infra/cloudflare-home/src/x.ts", "metadata_privacy")):
            self.assertIn(dom, g.full_for([path], amap), path)

    def test_needs_prints_full_lists_for_own_areas(self):
        r = subprocess.run([sys.executable, str(ROOT / "tools/design_gate.py"), "needs", GROUPS], capture_output=True, text=True, cwd=ROOT)
        self.assertIn("GROUP_CHAT_ARCHITECTURE.md", r.stdout)
        self.assertNotIn("groups (summary)", r.stdout)


if __name__ == "__main__":
    unittest.main()
