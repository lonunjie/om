#!/usr/bin/env python3
"""Check the design summaries that let an agent read a neighbouring area without reading it whole (ADR-0370).

`docs/design-digests/<domain>.md` is derived, non-normative material: the originals stay authoritative. Apart from headings,
quoted notes (`>`) and comments, every line is one bullet ending in its source, `[FILE §heading; ADR-nnnn]` (FILE is a
document's name without `.md`; an ADR may also name a §heading).

  check [DOMAIN ...]    sources resolve, each summary is under the word limit, and no source changed since it was last looked at
  seen DOMAIN ...       record that the summary was compared with its sources as they are now

The recorded hash covers the domain's documents and ADRs in machine/architecture_map.json and every file the summary cites.
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from constitution import HEAD_RE, norm_heading  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
DIR = "docs/design-digests"
WORD_LIMIT = 1800
LINE_RE = re.compile(r"^\s*- .*\[([^\[\]]*)\]$")
SEEN_RE = re.compile(r"^<!-- sources: ([0-9a-f]{64}) -->$", re.M)


def load_map() -> dict:
    return json.loads((ROOT / "machine/architecture_map.json").read_text(encoding="utf-8"))


def adr_path(adr: str) -> str:
    hits = sorted((ROOT / "decisions").glob(f"{adr}-*.md"))
    if len(hits) != 1:
        raise ValueError(f"{adr}: no such decision record")
    return hits[0].relative_to(ROOT).as_posix()


def doc_path(name: str, domain_docs: list[str]) -> str:
    hits = [d for d in domain_docs if Path(d).stem == name]
    if not hits:
        hits = [p.relative_to(ROOT).as_posix() for p in (ROOT / "docs").rglob(f"{name}.md")
                if not p.relative_to(ROOT).as_posix().startswith(DIR)]
    if len(hits) != 1:
        raise ValueError(f"{name}: {'ambiguous' if hits else 'no such'} document")
    return hits[0]


def headings(path: str) -> list[str]:
    out, fence = [], False
    for line in (ROOT / path).read_text(encoding="utf-8").split("\n"):
        if re.match(r"^\s*(```|~~~)", line):
            fence = not fence
        m = None if fence else HEAD_RE.match(line)
        if m:
            out.append(norm_heading(m.group(2)))
    return out


def resolve(part: str, domain_docs: list[str]) -> str:
    """One source of a bracket -> the file it names; raise ValueError if the file or heading is not found."""
    name, mark, ref = (x.strip() for x in part.partition("§"))
    if re.fullmatch(r"ADR-\d{4}", name):
        path = adr_path(name)
    elif mark:
        path = doc_path(name, domain_docs)
    else:
        raise ValueError(f"bad source {part!r} (want 'FILE §heading' or 'ADR-nnnn')")
    if mark:
        want, heads = norm_heading(ref), headings(path)
        hits = [h for h in heads if h == want] or [h for h in heads if h.startswith(want) and not h[len(want)].isalnum()]
        if not want or len(hits) != 1:
            raise ValueError(f"{name} §{ref}: {'ambiguous' if len(hits) > 1 else 'no such'} heading")
    return path


def inspect(domain: str) -> tuple[list[str], str]:
    """(problems other than staleness, hash of the sources as they are now)"""
    amap = load_map()
    if domain not in amap["domains"]:
        return [f"{domain}: not a domain of machine/architecture_map.json"], ""
    path = ROOT / DIR / f"{domain}.md"
    if not path.is_file():
        return [f"{domain}: {DIR}/{domain}.md does not exist"], ""
    d = amap["domains"][domain]
    bad, sources, words = [], set(d.get("docs", [])), 0
    for adr in d.get("adrs", []):
        try:
            sources.add(adr_path(adr))
        except ValueError as e:
            bad.append(str(e))
    for n, line in enumerate(path.read_text(encoding="utf-8").split("\n"), 1):
        if line.startswith("<!--"):
            continue
        words += len(line.split())
        if not line.strip() or line.startswith(("#", ">")):
            continue
        m = LINE_RE.match(line)
        if not m:
            bad.append(f"line {n}: not a bullet ending in its source [FILE §heading; ADR-nnnn]")
            continue
        for part in m.group(1).split(";"):
            try:
                sources.add(resolve(part.strip(), d.get("docs", [])))
            except ValueError as e:
                bad.append(f"line {n}: {e}")
    if words >= WORD_LIMIT:
        bad.append(f"{words} words; a summary stays under {WORD_LIMIT}")
    digest = hashlib.sha256()
    for s in sorted(sources):
        body = (ROOT / s).read_bytes() if (ROOT / s).is_file() else b"missing"
        digest.update(f"{s}\0{hashlib.sha256(body).hexdigest()}\n".encode())
    return [f"{domain}: {b}" for b in bad], digest.hexdigest()


def cmd_check(domains: list[str]) -> int:
    domains = domains or sorted(p.stem for p in (ROOT / DIR).glob("*.md"))
    bad = []
    for dom in domains:
        problems, now = inspect(dom)
        bad += problems
        if now:
            seen = SEEN_RE.search((ROOT / DIR / f"{dom}.md").read_text(encoding="utf-8"))
            if not seen or seen.group(1) != now:
                bad.append(f"{dom}: a source changed; compare the summary with it, then run: python3 tools/design_digest.py seen {dom}")
    for b in bad:
        print("design_digest: " + b, file=sys.stderr)
    if not bad:
        print(f"design_digest: OK ({len(domains)} summaries; sources resolve and are unchanged)")
    return 1 if bad else 0


def cmd_seen(domains: list[str]) -> int:
    for dom in domains:
        problems, now = inspect(dom)
        if problems:
            for p in problems:
                print("design_digest: " + p, file=sys.stderr)
            return 1
        path = ROOT / DIR / f"{dom}.md"
        text, line = path.read_text(encoding="utf-8"), f"<!-- sources: {now} -->"
        if SEEN_RE.search(text):
            text = SEEN_RE.sub(line, text)
        else:
            title, _, rest = text.partition("\n")
            text = f"{title}\n\n{line}\n{rest}"
        path.write_text(text, encoding="utf-8")
        print(f"design_digest: {dom} marked as seen")
    return 0


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[1] == "check":
        return cmd_check(argv[2:])
    if len(argv) >= 3 and argv[1] == "seen":
        return cmd_seen(argv[2:])
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
