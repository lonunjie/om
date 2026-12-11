#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Measurement prototype for the ADR-0107 trigger-3 bandwidth review (ADR-0281). Not product code. Not for production.
#
# Builds the probe (OpenMLS 0.10.0-rc.2, OM's real group credential), runs it, and writes
# verification/results/pq-group-bandwidth-latest.json. Exits non-zero on any failed check and then leaves the
# previous results file untouched.
#
#   run.sh           full run, N = 2, 8, 64, 256, 1000 (about 1.5 min on 1 core once built)
#   run.sh --quick   N <= 64 only; prints the JSON and writes no results file
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
RUST="$HERE/rust"
RESULTS="$ROOT/verification/results/pq-group-bandwidth-latest.json"
export PATH="$HOME/.cargo/bin:$PATH"
log() { printf '[pq-group-bandwidth] %s\n' "$*" >&2; }
fail() { printf '[pq-group-bandwidth] FAIL: %s\n' "$*" >&2; exit 1; }
for t in cargo python3; do command -v "$t" >/dev/null || fail "missing tool: $t"; done
cd "$RUST"

log "build"
cargo build --release --locked 2>&1 | tail -1 >&2
if [[ "${1:-}" == "--quick" ]]; then
  exec ./target/release/om-pq-group-bandwidth --quick
fi
OUT="$(mktemp)"
trap 'rm -f "$OUT"' EXIT
log "run"
./target/release/om-pq-group-bandwidth > "$OUT" || fail "a check failed (see the lines above)"

python3 - "$OUT" "$RESULTS" "$(rustc --version)" "$RUST/Cargo.lock" <<'PY'
import hashlib, json, os, platform, re, sys
out, results, rustc_v, lock = sys.argv[1:5]
r = json.load(open(out))
if not r["pass"] or not all(c["pass"] for c in r["checks"]):
    raise SystemExit("a check failed")
lk = open(lock).read()
def ver(n):
    m = re.search(r'name = "%s"\nversion = "([^"]+)"' % re.escape(n), lk)
    return m.group(1) if m else None
r["environment"] = {
    "host": f"{platform.system()} {platform.machine()}, {os.cpu_count()} logical CPUs (timings are single-threaded and host-dependent; sizes are not)",
    "rustc": rustc_v,
    "cargo_lock_sha256": hashlib.sha256(open(lock, "rb").read()).hexdigest(),
    "dependencies": {n: ver(n) for n in ["openmls", "openmls_rust_crypto", "openmls_libcrux_crypto", "openmls_basic_credential",
                                         "openmls_traits", "hpke-rs", "libcrux-ml-kem", "libcrux-ml-dsa", "ml-dsa", "ed25519-dalek"]},
}
json.dump(r, open(results, "w"), indent=2, sort_keys=True)
open(results, "a").write("\n")
print(f"wrote {results}: {len(r['checks'])} checks, all pass, {len(r['rows'])} rows")
PY
