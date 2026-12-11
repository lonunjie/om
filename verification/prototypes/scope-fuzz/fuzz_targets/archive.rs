#![no_main]
use libfuzzer_sys::fuzz_target;
use om_archive_reader::{Limits, read_archive};

// The portability reader at the hostile-input boundary, with the ceilings of crates/om-archive-reader/fuzz.
fuzz_target!(|input: &[u8]| {
    let limits = Limits {
        max_entries: 1024,
        max_entry_size: 4 * 1024 * 1024,
        max_total_size: 8 * 1024 * 1024,
        max_manifest_size: 1024 * 1024,
    };
    let _ = read_archive(input, &limits);
});
