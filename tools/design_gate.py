#!/usr/bin/env python3
"""Design gate: an agent must read the design for a domain before it changes code in it.

`machine/architecture_map.json` maps domains to their canonical docs and ADRs, and `code_paths` maps code paths to the
domains they implement. This tool turns that into three things:

  needs [--brief] [PATH ...]
                        print the domains, docs and ADRs a change to those paths (default: staged files) must be read against;
                          --brief replaces the nine constitution documents with a pointer to CONSTITUTION_DIGEST.md (output
                          only: the Design-Read domains and the commit-msg demands are unchanged)
  commit-msg FILE       the git hook: a commit that stages code in a mapped path needs two trailers in its message,
                          Design-Read: <domain>, <domain>, ...   (every domain `needs` printed; ids only, no prose)
                          Design-Departures: none | <ADR-nnnn / waiver / R-nnn ids>
                        A departure is anything shipped that differs from a normative doc; it must cite the record that
                        accepts it (an ADR or a waiver), never be silent.
  audit                 every commit since `design_gate_since` that touched mapped code carries the trailers (catches --no-verify
                        and clones without the hook; runs in `make check`)
  selfcheck             every tracked code file is covered by a rule; every rule's domains exist (runs in `make check`)

Own area in full, neighbours by summary (ADR-0370): a rule may name `full` domains beside `domains`. A `full` domain must be
read in full; any other mapped domain may be read as docs/design-digests/<domain>.md and listed as `<domain> (summary)`.
`full` does not apply to test, fixture or copy files. A `placed` rule names all that one file must be read in full for (with
any other rule that matches it), and so replaces the `full` of a `fallback` rule; a file nobody placed keeps the fallback. A demand counts for a commit only if the map in that commit's own tree
already made it, so a new rule never fails older commits.

The trailers are an attestation and an audit trail, not proof of reading: the rule is in AGENTS.md ("Design gate"),
and `git commit --no-verify` is a violation of it. Install the hook once per clone: `make hooks`.
"""
from __future__ import annotations

import fnmatch
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MAP = ROOT / "machine/architecture_map.json"
SUMMARIES = "docs/design-digests"
# No behaviour of their own, so a `full` mark does not apply to them (ADR-0370 point 4).
NO_BEHAVIOUR = re.compile(r"(^|/)(tests|e2e|__fixtures__)/|\.(test|spec)\.[a-z]+$|_tests\.rs$|(^|/)copy\.ts$")
CODE_ROOTS = ("crates/", "infra/", "packages/", "apps/", "spec/cddl/", "deploy/")
SKIP_PARTS = {"node_modules", "dist", "test-results", "target", "__pycache__", ".wrangler"}


def load() -> dict:
    return json.loads(MAP.read_text())


def match(rule_glob: str, path: str) -> bool:
    prefix = rule_glob[:-3] if rule_glob.endswith("/**") else None
    return path.startswith(prefix + "/") if prefix else fnmatch.fnmatch(path, rule_glob)


def domains_for(paths: list[str], amap: dict) -> dict[str, list[str]]:
    """domain -> paths that pulled it in"""
    out: dict[str, list[str]] = {}
    for p in paths:
        for rule in amap.get("code_paths", []):
            if match(rule["glob"], p):
                for dom in dict.fromkeys(rule.get("domains", []) + rule.get("full", [])):
                    if p not in out.setdefault(dom, []):
                        out[dom].append(p)
    return out


def full_for(paths: list[str], amap: dict) -> set[str]:
    """domains that must be read in full for these paths"""
    out: set[str] = set()
    for p in paths:
        if NO_BEHAVIOUR.search(p):
            continue
        rules = [r for r in amap.get("code_paths", []) if match(r["glob"], p)]
        placed = any(r.get("placed") for r in rules)
        for rule in rules:
            if not (placed and rule.get("fallback")):
                out.update(rule.get("full", []))
    return out


def has_summary(dom: str) -> bool:
    return (ROOT / SUMMARIES / f"{dom}.md").is_file()


def read_trailer(text: str) -> tuple[set[str], set[str]]:
    """(domains listed as read, those of them read only by summary)"""
    m = TRAILER("Design-Read", text)
    plain, summary = set(), set()
    for item in (m.group(1).split(",") if m else []):
        dom, mark = re.match(r"\s*(.*?)\s*(\(summary\))?\s*$", item, re.I).groups()
        (summary if mark else plain).add(dom)
    return plain | summary, summary - plain


def staged() -> list[str]:
    r = subprocess.run(["git", "diff", "--cached", "--name-only", "--diff-filter=ACMRD"], cwd=ROOT, capture_output=True, text=True, check=True)
    return [x for x in r.stdout.splitlines() if x]


BRIEF_POINTER = "read docs/constitution/CONSTITUTION_DIGEST.md (or: tools/constitution.py find <topic>)"


def show(doms: dict[str, list[str]], amap: dict, brief: bool = False, full: set[str] = frozenset()) -> list[str]:
    """Print what to read; return the Design-Read entries that match it."""
    listed = []
    for dom in sorted(doms):
        d = amap["domains"][dom]
        if dom not in full and has_summary(dom):
            print(f"{dom}  ({len(doms[dom])} path(s), neighbour: summary)")
            print(f"    {SUMMARIES}/{dom}.md")
            listed.append(f"{dom} (summary)")
            continue
        listed.append(dom)
        print(f"{dom}  ({len(doms[dom])} path(s){', in full' if dom in full else ''})")
        pointed = False
        for doc in d.get("docs", []):
            if brief and dom == "constitution_governance" and doc.startswith("docs/constitution/"):
                if not pointed:
                    print(f"    {BRIEF_POINTER}")
                    pointed = True
                continue
            print(f"    {doc}")
        if d.get("adrs"):
            print("    " + ", ".join(d["adrs"]))
    return listed


def cmd_needs(args: list[str]) -> int:
    amap = load()
    brief = "--brief" in args
    paths = [a for a in args if a != "--brief"] or staged()
    doms = domains_for(paths, amap)
    if not doms:
        print("no mapped code path: the design gate does not apply")
        return 0
    listed = show(doms, amap, brief, full_for(paths, amap))
    if any("(summary)" in x for x in listed):
        print("\nA domain whose behaviour your change alters is read in full even if listed as a neighbour (AGENTS.md, 'Design gate').")
    print("\nAfter reading them, commit with:\n  Design-Read: " + ", ".join(listed) + "\n  Design-Departures: none")
    return 0


TRAILER = lambda name, text: re.search(rf"^{name}:[ \t]*(.+)$", text, re.M | re.I)  # noqa: E731


# Operator, 2026-12-28 (now ADR-0417; the path below is the one that commit added): the address move to omchat.app may list every domain by its summary. Only the one
# commit that ADDS this record gets that; no other commit can claim it.
SUMMARY_EXCEPTION = "decisions/ADR-0416-the-web-app-moves-to-omchat-app.md"


def adds_exception(*diff_args: str) -> bool:
    r = subprocess.run(["git", *diff_args, "--diff-filter=A", "--name-only"], cwd=ROOT, capture_output=True, text=True)
    return SUMMARY_EXCEPTION in r.stdout.split()


def cmd_commit_msg(file: str) -> int:
    text = Path(file).read_text()
    if re.match(r"^(Merge|Revert) ", text):
        return 0
    amap = load()
    paths = staged()
    doms = domains_for(paths, amap)
    if not doms:
        return 0
    missing = []
    have, summary = read_trailer(text)
    left = sorted(set(doms) - have)
    if left:
        missing.append("Design-Read must list every domain this change touches; missing: " + ", ".join(left))
    full = set() if adds_exception("diff", "--cached") else full_for(paths, amap)
    if full & summary:
        missing.append("Design-Read marks (summary) a domain that must be read in full: " + ", ".join(sorted(full & summary)))
    none = sorted(d for d in summary if not has_summary(d))
    if none:
        missing.append(f"Design-Read marks (summary) a domain with no summary in {SUMMARIES}/: " + ", ".join(none))
    dep = TRAILER("Design-Departures", text)
    if not dep:
        missing.append("Design-Departures: none | <ADR/waiver/requirement ids that accept the departure>")
    elif dep.group(1).strip().lower() != "none" and not re.search(r"\b(ADR-\d{4}|PR-\d+|R-\d+|D-\d+|D\d+)\b", dep.group(1)):
        missing.append("Design-Departures names no accepting record (ADR-nnnn, PR-nnn, R-nnn, D-nnn); write 'none' only if nothing differs from the design")
    if not missing:
        return 0
    print("design gate: this commit changes code in mapped paths, so the design must be read first (AGENTS.md, 'Design gate').", file=sys.stderr)
    for m in missing:
        print("  - " + m, file=sys.stderr)
    print("\nRead these (python3 tools/design_gate.py needs):", file=sys.stderr)
    for dom in sorted(doms):
        print(f"  {dom}: " + ", ".join(Path(x).name for x in amap['domains'][dom].get('docs', [])), file=sys.stderr)
    return 1


def map_at(sha: str) -> dict:
    r = subprocess.run(["git", "show", f"{sha}:{MAP.relative_to(ROOT)}"], cwd=ROOT, capture_output=True, text=True)
    return json.loads(r.stdout) if r.returncode == 0 else {}


def cmd_audit() -> int:
    amap = load()
    since = amap.get("design_gate_since")
    if not since:
        return 0
    r = subprocess.run(["git", "log", "--no-merges", "--format=%H%x00%h%x00%B%x01", f"{since}..HEAD"], cwd=ROOT, capture_output=True, text=True)
    if r.returncode != 0:
        print("design_gate: cannot read history (shallow clone?); audit skipped")
        return 0
    # A commit already pushed cannot be amended (no force-push), so a missing domain is recorded afterwards in
    # architecture_map.json "design_gate_late_trailers": {"<sha prefix>": {"read": [...], "departures": ..., "note": ...}}
    # (operator's yes, 2026-12-15). The audit still names each such commit, so every late record stays visible.
    late = amap.get("design_gate_late_trailers", {})
    bad = 0
    for rec in r.stdout.split("\x01"):
        if not rec.strip():
            continue
        full, short, msg = rec.strip("\n").split("\x00", 2)
        files = subprocess.run(["git", "diff-tree", "--no-commit-id", "--name-only", "-r", full], cwd=ROOT, capture_output=True, text=True).stdout.split()
        doms = domains_for(files, amap)
        if not doms:
            continue
        # A demand counts only if the map in that commit's own tree already made it (ADR-0370).
        then = map_at(full)
        doms = set(doms) & set(domains_for(files, then))
        if not doms:
            continue
        have, summary = read_trailer(msg)
        must = full_for(files, amap) & full_for(files, then)
        if adds_exception("diff-tree", "--no-commit-id", "-r", full):
            must = set()
        have -= must & summary
        dep = TRAILER("Design-Departures", msg)
        fix = next((v for k, v in late.items() if full.startswith(k)), None)
        if fix and (set(doms) - have) <= set(fix.get("read", [])) and (dep or fix.get("departures")):
            print(f"design_gate: commit {short} carries a late Design-Read record: {', '.join(fix['read'])} ({fix.get('note', '')})")
            continue
        if (set(doms) - have) or not dep:
            print(f"design_gate: commit {short} changed design-bound code without Design-Read/Design-Departures trailers")
            bad += 1
    if bad == 0:
        print("design_gate: audit OK (every design-bound commit since the gate carries its trailers)")
    return 1 if bad else 0


def tracked() -> list[str]:
    r = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True)
    return [x for x in r.stdout.splitlines() if x.startswith(CODE_ROOTS) and not (SKIP_PARTS & set(Path(x).parts))]


def cmd_selfcheck() -> int:
    amap = load()
    bad = 0
    for rule in amap.get("code_paths", []):
        for dom in rule.get("domains", []) + rule.get("full", []):
            if dom not in amap["domains"]:
                print(f"design_gate: rule {rule['glob']} names unknown domain {dom}")
                bad += 1
    uncovered = [p for p in tracked() if not any(match(r["glob"], p) for r in amap.get("code_paths", []))]
    for p in uncovered[:20]:
        print(f"design_gate: {p} is code but no code_paths rule covers it (add one to machine/architecture_map.json)")
    bad += len(uncovered)
    if bad == 0:
        print("design_gate: OK (every code path maps to a design domain)")
    return 1 if bad else 0


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__)
        return 2
    cmd, rest = argv[1], argv[2:]
    if cmd == "needs":
        return cmd_needs(rest)
    if cmd == "commit-msg" and rest:
        return cmd_commit_msg(rest[0])
    if cmd == "selfcheck":
        return cmd_selfcheck()
    if cmd == "audit":
        return cmd_audit()
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
