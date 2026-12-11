// SPDX-License-Identifier: MPL-2.0
//! Byte-slice entry points over the decoders and host state machines of the six scopes authorized on 2026-11-23, for
//! external fuzzers (the evidence slices of their build plans). Compiled only with `fuzz-entry` and `scope-engines`;
//! a `production` build refuses `fuzz-entry` (R-072) and `scope-engines` (ADR-0268).
//!
//! Each entry returns `Ok(())` when the input was accepted and a stable refusal code otherwise. It panics only when a
//! stated invariant fails, and that panic is the finding:
//!
//! * a product decoder accepts only bytes the frozen registry accepts, and the registry's strict decode re-encodes to
//!   exactly its input;
//! * the plugin host performs an account action exactly when a confirmation for that exact action is outstanding in
//!   the current invocation (ADR-0266 rule 8, ADR-0286), checked against a model of the rule;
//! * the `local_component` registry never reuses an installation, ServiceID or endpoint, never exceeds its bound,
//!   creates only from a control device and never un-revokes (ADR-0286 item 3).

use crate::bridge_control;
use crate::bridge_identity;
use crate::lan_frame;
use crate::plugin_component::{Component, ComponentError, Components, MAX_COMPONENTS};
use crate::plugin_control;
use crate::plugin_host::{AccountAction, Budgets, Capability, HostConfig, PluginError, PluginHost};
use crate::publication;
use crate::service_authorship::{self, SignerRole};
use crate::service_control;
use crate::space_control;
use om_codec::Registry;
use om_codec::cbor::{Limits, decode, encode};
use std::collections::{BTreeMap, BTreeSet};

pub type Outcome = Result<(), &'static str>;

/// A fuzz entry point.
pub type Entry = fn(&[u8]) -> Outcome;

/// Every entry point, by the target name the fuzz harness and the seed corpus use.
pub const TARGETS: &[(&str, Entry)] = &[
    ("services", services),
    ("bridges", bridges),
    ("plugins", plugins),
    ("spaces", spaces),
    ("lan", lan),
    ("plugin_confirm", plugin_confirm),
    ("components", components),
];

/// The registry's strict decode of `ty`, which must re-encode to exactly `input` when it accepts.
fn registry_accepts(registry: &Registry, ty: &str, input: &[u8]) -> bool {
    let ok = registry.check_body(ty, input).is_ok();
    if ok {
        let v = decode(input, Limits::OM, input.len())
            .expect("the registry accepted bytes the strict decoder refuses");
        assert_eq!(
            encode(&v),
            input,
            "{ty}: an accepted body does not re-encode to itself"
        );
    }
    ok
}

/// Runs `decoded` and checks it against the registry. Returns whether the product decoder accepted.
fn agree(registry: &Registry, ty: &str, input: &[u8], decoded: bool) -> bool {
    let registry_ok = registry_accepts(registry, ty, input);
    assert!(
        !decoded || registry_ok,
        "{ty}: the product decoder accepted bytes the registry refuses"
    );
    decoded
}

fn verdict(any: bool) -> Outcome {
    if any { Ok(()) } else { Err("refused") }
}

/// `ServiceControlState`, `ServiceInstallation` and `RepresentationGrant` bodies.
pub fn services(input: &[u8]) -> Outcome {
    let r = Registry::w4();
    let a = agree(
        r,
        "ServiceControlState",
        input,
        service_control::ServiceState::from_body(input).is_ok(),
    );
    let b = agree(
        r,
        "ServiceInstallation",
        input,
        service_control::Installation::from_body(input).is_ok(),
    );
    let c = agree(
        r,
        "RepresentationGrant",
        input,
        service_authorship::Grant::from_body(input).is_ok(),
    );
    verdict(a | b | c)
}

/// `BridgeControlState` and `ForeignIdentityLink` bodies.
pub fn bridges(input: &[u8]) -> Outcome {
    let r = Registry::w4();
    let a = agree(
        r,
        "BridgeControlState",
        input,
        bridge_control::state_from_body(input).is_ok(),
    );
    let b = agree(
        r,
        "ForeignIdentityLink",
        input,
        bridge_identity::Link::from_body(input).is_ok(),
    );
    verdict(a | b)
}

/// `PluginControlState`, `PluginPackageManifest` and plugin capability grant bodies.
pub fn plugins(input: &[u8]) -> Outcome {
    let r = Registry::w4();
    let a = agree(
        r,
        "PluginControlState",
        input,
        plugin_control::PluginState::from_body(input).is_ok(),
    );
    let b = agree(
        r,
        "PluginPackageManifest",
        input,
        plugin_control::Manifest::from_body(input).is_ok(),
    );
    let c = agree(
        r,
        "PluginCapabilityGrant",
        input,
        plugin_control::Grant::from_body(input).is_ok(),
    );
    verdict(a | b | c)
}

/// `SpaceControlState`, `PublicationControlState` and `PublicationEvent` bodies.
pub fn spaces(input: &[u8]) -> Outcome {
    let w3 = Registry::w3();
    let a = agree(
        w3,
        "SpaceControlState",
        input,
        space_control::SpaceState::from_body(input).is_ok(),
    );
    let b = agree(
        w3,
        "PublicationControlState",
        input,
        publication::ControlState::from_body(input).is_ok(),
    );
    let c = agree(
        w3,
        "PublicationEvent",
        input,
        publication::Event::from_body(input).is_ok(),
    );
    verdict(a | b | c)
}

/// LAN channel frames through the product decoder, checked against the codec's own frame check.
pub fn lan(input: &[u8]) -> Outcome {
    let codec = Registry::w1().check_lan_frame(input, lan_frame::MAX_FRAME_BYTES);
    let decoded = lan_frame::decode(input);
    assert!(
        decoded.is_err() || codec.is_ok(),
        "lan: the product decoder accepted a frame the codec refuses"
    );
    if let Ok(v) = codec {
        assert_eq!(
            encode(&v),
            input,
            "lan: an accepted frame does not re-encode to itself"
        );
    }
    verdict(decoded.is_ok())
}

// ---- the plugin host's per-action confirmation, against a model --------------------------------------------------------

const TEXTS: [&[u8]; 3] = [b"See you at 3", b"See you at 4", b""];
const PLACES: [&str; 3] = ["Room: Planning", "Room: Everyone", ""];

/// Action `i` of a small table, so that equal and nearly equal actions are both common.
fn action(i: u8) -> AccountAction {
    let capability = match i % 3 {
        0 => Capability::ConversationSendMessage,
        1 => Capability::ConversationSetReaction,
        _ => Capability::ComposeCreateDraft,
    };
    AccountAction {
        capability,
        plugin_id: [0x44; 32],
        installation_id: [0x55 ^ ((i >> 5) & 1); 16],
        invocation_id: [0x66; 16],
        conversation: [0x52; 32],
        arguments: TEXTS[usize::from((i / 3) % 3)].to_vec(),
        destination: PLACES[usize::from((i / 9) % 3)].into(),
    }
}

/// Ops, two bytes each: confirm (with what the prompt showed), perform, new invocation, terminate.
pub fn plugin_confirm(input: &[u8]) -> Outcome {
    let mut h = PluginHost::new(HostConfig {
        site_isolation: true,
        budgets: Budgets {
            max_memory_bytes: 1 << 24,
            max_fuel: 1 << 20,
        },
    });
    let granted: BTreeSet<_> = [
        Capability::ConversationSendMessage,
        Capability::ConversationSetReaction,
    ]
    .into();
    h.instantiate(
        &["conversation.send_message", "conversation.set_reaction"],
        &granted,
    )
    .map_err(|_| "instantiate")?;
    h.begin_invocation().map_err(|_| "begin")?;
    let mut model: BTreeSet<[u8; 32]> = BTreeSet::new();
    let mut terminated = false;
    let mut performed = 0usize;
    for op in input.as_chunks::<2>().0 {
        let (a, shown) = (action(op[1] & 0x3f), action(op[0] >> 2));
        match op[0] & 3 {
            0 => {
                let got = h.confirm(&a, &shown.destination, &shown.arguments);
                let binding = a.binding();
                let want = if terminated {
                    Err(PluginError::HostPolicyDenied)
                } else if !granted.contains(&a.capability) {
                    Err(PluginError::CapabilityNotGranted)
                } else if let Err(e) = binding {
                    Err(e)
                } else if shown.destination != a.destination || shown.arguments != a.arguments {
                    Err(PluginError::UserConfirmationRequired)
                } else {
                    model.insert(binding.unwrap());
                    Ok(())
                };
                assert_eq!(got, want, "confirm disagrees with the rule");
            }
            1 => {
                let got = h.perform(&a);
                let want = if terminated {
                    Err(PluginError::HostPolicyDenied)
                } else if !granted.contains(&a.capability) {
                    Err(PluginError::CapabilityNotGranted)
                } else {
                    match a.binding() {
                        Err(e) => Err(e),
                        Ok(b) if model.remove(&b) => Ok(b),
                        Ok(_) => Err(PluginError::UserConfirmationRequired),
                    }
                };
                assert_eq!(got, want, "perform disagrees with the rule");
                performed += usize::from(got.is_ok());
            }
            2 => {
                let got = h.begin_invocation();
                if terminated {
                    assert_eq!(got, Err(PluginError::HostPolicyDenied));
                } else {
                    assert_eq!(got, Ok(()));
                    model.clear();
                }
            }
            _ => {
                h.terminate();
                terminated = true;
                model.clear();
            }
        }
    }
    if performed > 0 {
        Ok(())
    } else {
        Err("nothing performed")
    }
}

// ---- the local_component registry ----------------------------------------------------------------------------------

/// Ops, three bytes each: create (installation, service, endpoint chosen from small ranges; signer role), revoke.
pub fn components(input: &[u8]) -> Outcome {
    let mut cs = Components::new();
    let mut seen: BTreeMap<[u8; 16], ([u8; 32], Vec<u8>)> = BTreeMap::new();
    let mut revoked: BTreeSet<[u8; 16]> = BTreeSet::new();
    let role = |b: u8| match b % 3 {
        0 => SignerRole::ControlDevice,
        1 => SignerRole::MessagingDevice,
        _ => SignerRole::Other,
    };
    for op in input.as_chunks::<3>().0 {
        let install = [op[1] % 80; 16];
        if op[0] & 1 == 0 {
            let service = [op[2] % 80; 32];
            let endpoint = vec![op[2] / 80, op[1] / 80];
            let c = Component {
                plugin_id: [0x44; 32],
                installation_id: install,
                service_id: service,
                endpoint: endpoint.clone(),
                created_by: if op[0] & 0x80 == 0 {
                    vec![1; 16]
                } else {
                    Vec::new()
                },
                created_at: 1,
                revoked: false,
            };
            let signer = role(op[0] >> 1);
            let got = cs.create(c, signer);
            let reused = seen.contains_key(&install)
                || seen.values().any(|(s, e)| *s == service || *e == endpoint);
            let want_err = if signer != SignerRole::ControlDevice || op[0] & 0x80 != 0 {
                Some(ComponentError::Issuer)
            } else if reused {
                Some(ComponentError::Reused)
            } else if seen.len() >= MAX_COMPONENTS {
                Some(ComponentError::TooMany)
            } else {
                None
            };
            match (got, want_err) {
                (Ok(n), None) => {
                    assert!(!n.suppressible());
                    seen.insert(install, (service, endpoint));
                }
                (Err(e), Some(w)) => assert_eq!(e, w, "create refused for the wrong reason"),
                (got, want) => panic!("create: got {got:?}, the rule says {want:?}"),
            }
        } else {
            let signer = role(op[0] >> 1);
            let got = cs.revoke(&install, &[2; 16], signer, 2);
            let allowed = matches!(
                signer,
                SignerRole::ControlDevice | SignerRole::MessagingDevice
            );
            match got {
                Ok(n) => {
                    assert!(
                        allowed && seen.contains_key(&install),
                        "revoked without authority or an unknown component"
                    );
                    assert!(!n.suppressible());
                    revoked.insert(install);
                }
                Err(ComponentError::RevokeSigner) => assert!(!allowed),
                Err(ComponentError::Unknown) => assert!(allowed && !seen.contains_key(&install)),
                Err(e) => panic!("revoke refused with {e:?}"),
            }
        }
        assert!(seen.len() <= MAX_COMPONENTS);
        for i in &revoked {
            assert!(
                cs.get(i).is_some_and(|c| c.revoked),
                "a revoked component came back"
            );
        }
        assert_eq!(cs.live().count(), seen.len() - revoked.len());
    }
    if seen.is_empty() {
        Err("nothing created")
    } else {
        Ok(())
    }
}
