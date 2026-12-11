#![no_main]
use libfuzzer_sys::fuzz_target;
use om_bridge_matrix::{observe, parse_event_response, parse_sync_response};

// The reference bridge adapter's foreign-input parsers, as in crates/om-bridge-matrix/fuzz.
fuzz_target!(|input: &[u8]| {
    let _ = observe("!room:example.test", input);
    let _ = parse_event_response(200, input);
    let _ = parse_event_response(429, input);
    let _ = parse_sync_response(200, input, "!room:example.test");
});
