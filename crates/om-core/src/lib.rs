// SPDX-License-Identifier: MPL-2.0
//! `om-core`: the OM Core (core_kernel, ADR-0169).
//!
//! * [`crypto`]: OM-Crypto-v1 (PQXDH + Double Ratchet, dual Ed25519/ML-DSA-65 device binding, PQ/T HPKE).
//! * [`api`]: the typed intent/query/outcome/view boundary the UI sees.
//! * [`engine`]: the sans-IO state machine ([`Core`]). It owns no storage and no network: see [`host`].
//! * [`runtime`] (test builds): an in-memory loopback provider and a synchronous driver for tests.
#![forbid(unsafe_code)]

#[cfg(all(
    feature = "production",
    any(
        feature = "insecure-test-rng",
        feature = "test-loopback",
        feature = "fuzz-entry"
    )
))]
compile_error!(
    "R-072: a `production` build must not include the insecure test RNG, the loopback test provider or the fuzz entry points"
);

#[cfg(all(feature = "production", feature = "scope-engines"))]
compile_error!("Engineering-only scoped engines are unavailable in a production build");

#[cfg(all(feature = "production", feature = "recovery-replace-quorum"))]
compile_error!(
    "Safety code replacement by two main devices awaits its sign-off (ADR-0236, ADR-0459)"
);

pub mod api;
pub mod attach;
pub mod backup;
pub mod bridge_control;
pub mod bridge_fidelity;
pub mod bridge_identity;
pub mod bridge_provenance;
pub mod bridge_room;
pub mod calls;
#[cfg(feature = "publications")]
pub mod channel;
pub mod community_directory;
pub mod control;
pub mod crypto;
pub mod direct;
pub mod discovery;
pub mod engine;
pub mod events;
pub mod evidence;
pub mod expressive;
mod flows;
pub mod groups;
pub mod host;
pub mod intro;
pub mod lan;
#[cfg(feature = "local-delivery")]
pub mod lan_async_key;
pub mod lan_first_contact;
pub mod lan_frame;
pub mod lan_route;
pub mod lan_transfer;
pub mod lists;
pub(crate) mod markup;
#[cfg(feature = "scope-engines")]
pub mod plugin_component;
pub mod plugin_control;
pub mod plugin_host;
pub mod pool;
pub mod present;
pub mod publication;
pub mod recovery;
pub mod recovery_record;
pub mod recovery_sheet;
pub mod relayset;
pub mod retire;
pub mod room_control;
pub mod room_moderation;
pub mod room_snapshot;
pub mod room_topics;
pub mod route;
pub mod service_authorship;
pub mod service_automation;
pub mod service_broker;
pub mod service_control;
pub mod service_invocation;
pub mod service_offer;
pub mod service_room_member;
pub mod space_admins;
pub mod space_binding;
pub mod space_control;
pub mod state;
pub mod typing;

#[cfg(any(test, feature = "test-loopback"))]
pub mod runtime;

/// Byte-slice entry points over the owner-recovery codecs and the link-ceremony frames, for external fuzzers (V-012).
/// Compiled only with the `fuzz-entry` feature, which a `production` build refuses (R-072).
#[cfg(feature = "fuzz-entry")]
pub use flows::recovery_fuzz as recovery_fuzz_entry;

/// Byte-slice entry points over the six scopes' decoders and two engine model tests, for external fuzzers.
/// Compiled only with both `fuzz-entry` (refused by `production`, R-072) and `scope-engines` (off in releases, ADR-0268).
#[cfg(all(feature = "fuzz-entry", feature = "scope-engines"))]
pub mod scope_fuzz;
#[cfg(all(feature = "fuzz-entry", feature = "scope-engines"))]
pub use scope_fuzz as scope_fuzz_entry;

pub use engine::Core;
pub use flows::{
    CONFIRMATION_TTL_MS, FIRST_CONTACT_MAX_CHAIN, FIRST_CONTACT_PER_DAY, FIRST_CONTACT_PER_HOUR,
    HOUR_MS, MAX_NOTICE_BYTES, build_notice, request_key_digest,
};
