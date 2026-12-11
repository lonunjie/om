// SPDX-License-Identifier: MPL-2.0
//! Evidence for the six scopes authorized on 2026-11-23: replay of the committed seed corpus and a short deterministic
//! mutation smoke over the byte-slice entry points in `om_core::scope_fuzz_entry`. The long coverage-guided runs are the
//! libFuzzer targets in `verification/prototypes/scope-fuzz`; this file is the offline smoke layer and the regression
//! gate for every input those runs keep.
#![cfg(feature = "scope-engines")]

use om_core::crypto::unhex;
use om_core::scope_fuzz_entry::TARGETS;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::{Duration, Instant};

const ARCHIVE: &[u8] = include_bytes!("../../../verification/prototypes/scope-fuzz/seeds.json.gz");
const PER_INPUT: Duration = Duration::from_secs(1);

fn seeds(target: &str) -> Vec<(String, Vec<u8>)> {
    let doc: serde_json::Value =
        serde_json::from_reader(flate2::read::GzDecoder::new(ARCHIVE)).expect("seed archive");
    let files = doc[target]
        .as_object()
        .unwrap_or_else(|| panic!("no seeds for {target}"));
    let mut out: Vec<_> = files
        .iter()
        .map(|(name, hexed)| (name.clone(), unhex(hexed.as_str().unwrap()).unwrap()))
        .collect();
    out.sort();
    out
}

#[test]
fn every_seed_meets_its_expectation_without_a_crash_or_a_hang() {
    let mut mismatches = Vec::new();
    for (target, run) in TARGETS {
        let all = seeds(target);
        assert!(
            all.len() >= 9,
            "{target}: seed corpus is too small ({})",
            all.len()
        );
        assert!(
            all.iter().any(|(n, _)| n.starts_with("ok-")),
            "{target}: no seed is accepted"
        );
        for (name, data) in &all {
            let started = Instant::now();
            let result = run(data);
            assert!(
                started.elapsed() < PER_INPUT,
                "{target}/{name}: over 1 second"
            );
            if name.starts_with("ok-") && result.is_err() {
                mismatches.push(format!("{target}/{name}: expected accept, got {result:?}"));
            } else if name.starts_with("bad-") && result.is_ok() {
                mismatches.push(format!("{target}/{name}: expected refusal"));
            }
        }
    }
    assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
}

/// Every target survives a few thousand byte-level edits of its own seeds.
#[test]
fn mutated_seeds_never_panic_or_hang() {
    let mut rng = Rng(0x5c09_ef02 | 1);
    for (target, run) in TARGETS {
        let pool: Vec<Vec<u8>> = seeds(target).into_iter().map(|(_, d)| d).collect();
        for _ in 0..2000 {
            let mut d = pool[rng.below(pool.len())].clone();
            for _ in 0..=rng.below(4) {
                match rng.below(4) {
                    0 if !d.is_empty() => {
                        let i = rng.below(d.len());
                        d[i] ^= 1 << rng.below(8);
                    }
                    1 if !d.is_empty() => d.truncate(rng.below(d.len())),
                    2 => d.push(rng.next() as u8),
                    _ if !d.is_empty() => {
                        let i = rng.below(d.len());
                        d[i] = rng.next() as u8;
                    }
                    _ => {}
                }
            }
            let started = Instant::now();
            let outcome = catch_unwind(AssertUnwindSafe(|| run(&d)));
            assert!(
                outcome.is_ok(),
                "{target}: panicked on {}",
                om_core::crypto::hex(&d)
            );
            assert!(started.elapsed() < PER_INPUT, "{target}: over 1 second");
        }
    }
}
