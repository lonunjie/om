// SPDX-License-Identifier: MPL-2.0
//! The raw ABI and host imports. Every `unsafe` block in the crate is in this file and justified inline.

use crate::bridge::{Bridge, system_bridge};
use std::cell::RefCell;

#[cfg(target_arch = "wasm32")]
mod host {
    // SAFETY: the host module `om_host` provides these functions with exactly these signatures (the TypeScript
    // loader refuses to instantiate otherwise); neither retains the pointer past the call.
    #[link(wasm_import_module = "om_host")]
    unsafe extern "C" {
        #[link_name = "random_fill"]
        fn random_fill_raw(ptr: *mut u8, len: usize);
        #[link_name = "now_ms"]
        safe fn now_ms_raw() -> f64;
        #[cfg(feature = "scope-engines")]
        #[link_name = "monotonic_ms"]
        safe fn monotonic_ms_raw() -> f64;
    }
    pub fn now_ms() -> u64 {
        let t = now_ms_raw();
        if t.is_finite() && t > 0.0 {
            t as u64
        } else {
            0
        }
    }
    #[cfg(feature = "scope-engines")]
    pub fn monotonic_ms() -> Option<u64> {
        let time = monotonic_ms_raw();
        (time.is_finite() && (0.0..=9_007_199_254_740_991.0).contains(&time)).then_some(time as u64)
    }
    /// getrandom 0.3 "custom" backend (selected for this target in .cargo/config.toml).
    ///
    /// SAFETY: getrandom guarantees `dest..dest+len` is a valid, exclusively borrowed writable buffer; it is passed
    /// straight to the host's `crypto.getRandomValues`, which only writes within it.
    #[unsafe(no_mangle)]
    unsafe extern "Rust" fn __getrandom_v03_custom(
        dest: *mut u8,
        len: usize,
    ) -> Result<(), getrandom::Error> {
        unsafe { random_fill_raw(dest, len) };
        Ok(())
    }

    /// getrandom 0.2 "custom" backend, needed only by the OpenMLS provider tree (ADR-0187, a proposed delegated draft):
    /// the same host import. Absent unless the `groups-openmls` feature is on.
    #[cfg(feature = "groups-openmls")]
    fn random_fill_02(dest: &mut [u8]) -> Result<(), getrandom02::Error> {
        // SAFETY: `dest` is a valid, exclusively borrowed writable slice; the host writes only within it.
        unsafe { random_fill_raw(dest.as_mut_ptr(), dest.len()) };
        Ok(())
    }
    #[cfg(feature = "groups-openmls")]
    getrandom02::register_custom_getrandom!(random_fill_02);
}

#[cfg(not(target_arch = "wasm32"))]
mod host {
    #[cfg(feature = "scope-engines")]
    pub fn monotonic_ms() -> Option<u64> {
        static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        START
            .get_or_init(std::time::Instant::now)
            .elapsed()
            .as_millis()
            .try_into()
            .ok()
    }

    pub fn now_ms() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }
}

/// Release modules keep the two-import ABI (ADR-0187 point 4: only `random_fill` and `now_ms`). With same-Wi-Fi delivery they time
/// typing hints (ADR-0288) against the wall clock, held non-decreasing so a clock step back only stretches a hint (ADR-0343).
#[cfg(all(feature = "local-delivery", not(feature = "scope-engines")))]
fn steady_ms() -> Option<u64> {
    thread_local! {
        static LAST: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
    }
    let now = host::now_ms();
    Some(LAST.with(|last| {
        let t = last.get().max(now);
        last.set(t);
        t
    }))
}

thread_local! {
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static BRIDGE: RefCell<Option<Bridge<Rng>>> = const { RefCell::new(None) };
}

type Rng = om_core::crypto::rng::SystemRng;

/// Reserve an input buffer of `len` bytes and return its address for the host to fill (at most 34 MiB: one 16 MiB
/// attachment as hex, ADR-0422, plus the rest of the command).
#[unsafe(no_mangle)]
pub extern "C" fn om_in_alloc(len: u32) -> *mut u8 {
    INPUT.with(|b| {
        let mut b = b.borrow_mut();
        let n = (len as usize).min(34 << 20);
        b.clear();
        b.resize(n, 0);
        b.as_mut_ptr()
    })
}

/// Address of the response of the last `om_call`.
#[unsafe(no_mangle)]
pub extern "C" fn om_out_ptr() -> *const u8 {
    OUTPUT.with(|b| b.borrow().as_ptr())
}

/// Run the command in the input buffer; returns the response length (the response is in the output buffer).
#[unsafe(no_mangle)]
pub extern "C" fn om_call(len: u32) -> u32 {
    let request: Vec<u8> = INPUT.with(|b| {
        let b = b.borrow();
        b[..(len as usize).min(b.len())].to_vec()
    });
    let response = BRIDGE.with(|slot| {
        let mut slot = slot.borrow_mut();
        let bridge = slot.get_or_insert_with(|| {
            let bridge = system_bridge(host::now_ms);
            #[cfg(feature = "scope-engines")]
            let bridge = bridge.with_runtime_clock(host::monotonic_ms);
            #[cfg(all(feature = "local-delivery", not(feature = "scope-engines")))]
            let bridge = bridge.with_runtime_clock(steady_ms);
            bridge
        });
        bridge.handle(&request)
    });
    OUTPUT.with(|o| {
        let mut o = o.borrow_mut();
        *o = response;
        o.len() as u32
    })
}

/// Consume one committed key-install effect. Returns a pointer to 64 raw bytes (send then receive),
/// or null. The host copies and wipes those bytes before calling another export.
#[unsafe(no_mangle)]
pub extern "C" fn om_call_keys(len: u32) -> *mut u8 {
    INPUT.with(|input| {
        let mut input = input.borrow_mut();
        let keys = BRIDGE.with(|slot| {
            slot.borrow_mut()
                .as_mut()?
                .take_call_keys(input.get(..len as usize)?)
        });
        let Some(keys) = keys else {
            return std::ptr::null_mut();
        };
        input.resize(64, 0);
        input[..32].copy_from_slice(keys.send());
        input[32..].copy_from_slice(keys.receive());
        input.as_mut_ptr()
    })
}

/// Consume the profile's pending group-call key changes (ADR-0293). Returns null when there are none; otherwise a
/// pointer to a 4-byte big-endian length `n` followed by `n` bytes of records, each:
/// tag (1 send, 2 receive, 3 forget, 4 description, 5 forward), conversation-id length (1 byte), conversation id, call
/// id (16), then for receive, forget, description and forward the sender DeviceID (16), then for send and receive the
/// SFrame key id (8, big-endian) and the base key (32), and for description (ADR-0300) the kind (1 offer, 2 answer,
/// 3 ice_update), a 2-byte big-endian length and the opened session description. For forward (ADR-0305): a 2-byte
/// big-endian length and the host Home's HTTPS origin, the room id (16), this device's seat capability (32), its seat
/// (1), the seat count (1), then per seat its index (1), DeviceID (16) and join number (1). The host copies and wipes those bytes before calling another export.
#[unsafe(no_mangle)]
pub extern "C" fn om_group_call_keys(len: u32) -> *mut u8 {
    INPUT.with(|input| {
        let mut input = input.borrow_mut();
        let keys = BRIDGE.with(|slot| {
            slot.borrow_mut()
                .as_mut()?
                .take_group_call_keys(input.get(..len as usize)?)
        });
        let Some(keys) = keys else {
            return std::ptr::null_mut();
        };
        let Ok(n) = u32::try_from(keys.len()) else {
            return std::ptr::null_mut();
        };
        // Grow the shared buffer before copying any key into it, so a reallocation moves only the request bytes.
        input.clear();
        input.resize(4 + keys.len(), 0);
        input[..4].copy_from_slice(&n.to_be_bytes());
        input[4..].copy_from_slice(&keys);
        input.as_mut_ptr()
    })
}

/// Link-and-run proof of the OpenMLS engine (ADR-0187, proposed). Returns 0 on success. Not product ABI; gated.
#[cfg(feature = "groups-openmls")]
#[unsafe(no_mangle)]
pub extern "C" fn om_groups_selftest() -> u32 {
    crate::groups_selftest::run()
}
