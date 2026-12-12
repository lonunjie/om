#!/usr/bin/env bash
# ADR-0305 om.media.sfu.v1 Home bodies. Feasibility evidence, not product code. Writes build/ and checks
# verification/vectors/media-sfu-vectors.json.
#
#   1. generate the vectors (independent Python, V-005 encoder) and compare them with the committed file
#   2. two CDDL tools (Rust cddl 0.10.7, Ruby cddl 0.12.14) agree with spec/cddl/media-sfu.cddl
#   3. the TypeScript codec (packages/om-home-wire/src/media-sfu.ts) gives every vector its verdict and re-encodes
#      every accepted one byte for byte (media-sfu.test.ts reads the committed file)
#
#   ./run.sh [--no-cddl] [--update-vectors]
set -euo pipefail
cd "$(dirname "$0")"
repo="$(cd ../../.. && pwd)"
cddl=1 update=0
for a in "$@"; do
  case "$a" in
    --no-cddl) cddl=0 ;;
    --update-vectors) update=1 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done
B=build
mkdir -p "$B"
rc=0
committed="$repo/verification/vectors/media-sfu-vectors.json"
python3 gen_media_sfu_vectors.py "$B/vectors.json"
if [ "$update" = 1 ]; then
  cp "$B/vectors.json" "$committed"
elif ! cmp -s "$committed" "$B/vectors.json"; then
  echo "regenerated vectors differ from $committed (rerun with --update-vectors if intended)" >&2
  rc=1
fi
if [ "$cddl" = 1 ]; then
  python3 cddl_check_media_sfu.py "$B/vectors.json" "$B" || rc=1
fi
(cd "$repo" && npx vitest run packages/om-home-wire/src/media-sfu.test.ts >&2) || rc=1
[ "$rc" = 0 ] && echo PASS >&2 || echo FAIL >&2
exit "$rc"
