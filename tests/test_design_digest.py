"""Tests for tools/design_digest.py (stdlib unittest): python3 -m unittest discover -s tests"""
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import design_digest as d  # noqa: E402


class DigestTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(setattr, d, "ROOT", d.ROOT)
        d.ROOT = Path(tmp.name)
        self.write("machine/architecture_map.json", json.dumps({"domains": {"groups": {"docs": ["docs/G.md"], "adrs": ["ADR-0001"]}}}))
        self.write("docs/G.md", "# G\n\n## 1. Members\n\n## 1.1 Admins\n")
        self.write("decisions/ADR-0001-x.md", "# X\n\n## Decision\n")
        self.summary("- A rule. [G §1 Members; ADR-0001]")

    def write(self, path, text):
        p = d.ROOT / path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)

    def summary(self, line):
        self.write("docs/design-digests/groups.md", f"# Groups\n\n> Derived.\n\n## Rules\n{line}\n")

    def run_cmd(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            return d.main(["design_digest.py", *args]), out.getvalue()

    def test_changed_source_fails_until_seen(self):
        self.assertEqual(self.run_cmd("check")[0], 1)
        self.assertEqual(self.run_cmd("seen", "groups")[0], 0)
        self.assertEqual(self.run_cmd("check")[0], 0)
        self.write("decisions/ADR-0001-x.md", "# X\n\n## Decision\nChanged.\n")
        code, out = self.run_cmd("check")
        self.assertEqual(code, 1)
        self.assertIn("a source changed", out)
        self.run_cmd("seen", "groups")
        self.assertEqual(self.run_cmd("check")[0], 0)

    def test_bad_lines_are_reported(self):
        for line, want in (("- No source.", "not a bullet"), ("Prose. [ADR-0001]", "not a bullet"),
                           ("- x [G §Nothing]", "no such heading"), ("- x [NOPE §1]", "no such document"),
                           ("- x [ADR-0099]", "no such decision"), ("- x [G]", "bad source"),
                           ("- " + "w " * d.WORD_LIMIT + "[ADR-0001]", "stays under")):
            with self.subTest(line=line[:30]):
                self.summary(line)
                code, out = self.run_cmd("seen", "groups")
                self.assertEqual(code, 1)
                self.assertIn(want, out)


if __name__ == "__main__":
    unittest.main()
