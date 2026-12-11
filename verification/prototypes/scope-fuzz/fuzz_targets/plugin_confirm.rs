#![no_main]
use libfuzzer_sys::fuzz_target;

fuzz_target!(|input: &[u8]| {
    let _ = om_core::scope_fuzz_entry::plugin_confirm(input);
});
