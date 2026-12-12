#![no_main]
use libfuzzer_sys::fuzz_target;
use om_archive_reader::{read_archive_keyed, ArchiveKey, KdfPolicy, Limits};

fuzz_target!(|input: &[u8]| {
    // The encrypted path (ADR-0310): the header, the unwrap, the MAC and STREAM decryption under a fixed raw key.
    // Seed the corpus with archives written to that key so the fuzzer reaches past the MAC. No KDF ever runs here:
    // passphrase recipients are offered no key.
    let limits = Limits {
        max_entries: 1024,
        max_entry_size: 4 * 1024 * 1024,
        max_total_size: 8 * 1024 * 1024,
        max_manifest_size: 1024 * 1024,
    };
    let keys = [ArchiveKey::RawKey([0x33; 32])];
    let _ = read_archive_keyed(input, &limits, &keys, &KdfPolicy::default());
});
