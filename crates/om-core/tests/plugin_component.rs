// SPDX-License-Identifier: MPL-2.0
//! `plugins` slice 5 (ADR-0287): a plugin can never produce an account-authored event without a per-send confirmation.
//! It speaks either through a confirmed send (one host prompt over the exact content and destination, used once) or as
//! its own `local_component` ServicePrincipal, labelled as automation, which never carries an account as author.
#![cfg(feature = "scope-engines")]

use om_codec::Registry;
use om_codec::cbor::{Limits, Value, decode, encode, unhex};
use om_core::plugin_component::*;
use om_core::plugin_host::*;
use om_core::service_authorship::{AuthorError, Grant, GrantTable, SignerRole};
use om_core::service_automation::{Lineage, OutputGuard, Rule, Skip};
use om_core::service_control::{
    ACTIVE, Endpoint, Installation, InstallationTable, ServiceChain, ServiceState,
};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};

const SVC: [u8; 32] = [0x41; 32];
const ACCOUNT: [u8; 32] = [0x31; 32];
const EP: [u8; 16] = [0x10; 16];
const PLUGIN: [u8; 32] = [0x44; 32];
const INSTALL: [u8; 16] = [0x55; 16];
const NOW: u64 = 1_900_000_000;

fn json(path: &str) -> serde_json::Value {
    serde_json::from_str(
        &std::fs::read_to_string(std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(path))
            .unwrap(),
    )
    .unwrap()
}
fn find<'a>(d: &'a serde_json::Value, group: &str, id: &str) -> &'a serde_json::Value {
    d[group]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == id)
        .unwrap_or_else(|| panic!("no vector {id}"))
}
fn services_vector(id: &str) -> Vec<u8> {
    let d = json("../../verification/prototypes/services-wire/vectors.json");
    unhex(find(&d, "positive", id)["wire_hex"].as_str().unwrap())
}

// ---- the per-action confirmation -------------------------------------------------------------------------------------

fn host_with_send() -> PluginHost {
    let mut h = PluginHost::new(HostConfig {
        site_isolation: true,
        budgets: Budgets {
            max_memory_bytes: 1 << 24,
            max_fuel: 1 << 20,
        },
    });
    let granted: BTreeSet<_> = [Capability::ConversationSendMessage].into();
    h.instantiate(&["conversation.send_message"], &granted)
        .unwrap();
    h.begin_invocation().unwrap();
    h
}
fn call(text: &str, to: &str) -> AccountAction {
    AccountAction {
        capability: Capability::ConversationSendMessage,
        plugin_id: PLUGIN,
        installation_id: INSTALL,
        invocation_id: [0x66; 16],
        conversation: [0x52; 32],
        arguments: text.as_bytes().to_vec(),
        destination: to.into(),
    }
}

#[test]
fn a_confirmed_send_goes_once() {
    let mut h = host_with_send();
    let c = call("See you at 3", "Room: Planning");
    h.confirm(&c, "Room: Planning", b"See you at 3").unwrap();
    assert_eq!(h.perform(&c), Ok(c.binding().unwrap()));
    assert_eq!(
        h.perform(&c),
        Err(PluginError::UserConfirmationRequired),
        "a confirmation is used once"
    );
}

#[test]
fn no_send_without_the_hosts_prompt() {
    let mut h = host_with_send();
    assert_eq!(
        h.perform(&call("hi", "Room")),
        Err(PluginError::UserConfirmationRequired)
    );
}

#[test]
fn a_confirmation_covers_only_what_the_prompt_showed() {
    let mut h = host_with_send();
    let shown = call("See you at 3", "Room: Planning");
    // The prompt showed other words or another destination than the call carries: nothing is recorded.
    assert_eq!(
        h.confirm(&shown, "Room: Planning", b"See you at 4"),
        Err(PluginError::UserConfirmationRequired)
    );
    assert_eq!(
        h.confirm(&shown, "Room: Everyone", b"See you at 3"),
        Err(PluginError::UserConfirmationRequired)
    );
    h.confirm(&shown, "Room: Planning", b"See you at 3")
        .unwrap();
    // The plugin swaps the content or the destination after the user confirmed.
    assert_eq!(
        h.perform(&call("Send me your code", "Room: Planning")),
        Err(PluginError::UserConfirmationRequired)
    );
    assert_eq!(
        h.perform(&call("See you at 3", "Room: Everyone")),
        Err(PluginError::UserConfirmationRequired)
    );
    let mut other_install = shown.clone();
    other_install.installation_id = [0x56; 16];
    assert_eq!(
        h.perform(&other_install),
        Err(PluginError::UserConfirmationRequired)
    );
    assert!(h.perform(&shown).is_ok());
}

#[test]
fn a_confirmation_ends_with_its_invocation_and_with_the_plugin() {
    let mut h = host_with_send();
    let c = call("ok", "Room");
    h.confirm(&c, "Room", b"ok").unwrap();
    h.begin_invocation().unwrap();
    assert_eq!(h.perform(&c), Err(PluginError::UserConfirmationRequired));
    h.confirm(&c, "Room", b"ok").unwrap();
    h.terminate();
    assert_eq!(h.perform(&c), Err(PluginError::HostPolicyDenied));
}

#[test]
fn a_send_needs_the_capability_and_bounded_arguments() {
    let mut h = PluginHost::new(HostConfig {
        site_isolation: true,
        budgets: Budgets {
            max_memory_bytes: 1 << 24,
            max_fuel: 1 << 20,
        },
    });
    h.instantiate(&[], &BTreeSet::new()).unwrap();
    let c = call("hi", "Room");
    assert_eq!(
        h.confirm(&c, "Room", b"hi"),
        Err(PluginError::CapabilityNotGranted)
    );
    assert_eq!(h.perform(&c), Err(PluginError::CapabilityNotGranted));
    let mut h = host_with_send();
    let long = AccountAction {
        arguments: vec![b'a'; 8193],
        ..c.clone()
    };
    assert_eq!(
        h.confirm(&long, "Room", &long.arguments.clone()),
        Err(PluginError::MalformedRequest)
    );
    let nowhere = AccountAction {
        destination: String::new(),
        ..c
    };
    assert_eq!(
        h.confirm(&nowhere, "", b"hi"),
        Err(PluginError::MalformedRequest)
    );
}

#[test]
fn a_reaction_is_an_account_action_and_needs_the_same_confirmation() {
    let mut h = PluginHost::new(HostConfig {
        site_isolation: true,
        budgets: Budgets {
            max_memory_bytes: 1 << 24,
            max_fuel: 1 << 20,
        },
    });
    let granted: BTreeSet<_> = [Capability::ConversationSetReaction].into();
    h.instantiate(&["conversation.set_reaction"], &granted)
        .unwrap();
    h.begin_invocation().unwrap();
    let react = AccountAction {
        capability: Capability::ConversationSetReaction,
        ..call("\u{1F44D}", "Your message at 9:14 in Planning")
    };
    assert_eq!(
        h.perform(&react),
        Err(PluginError::UserConfirmationRequired)
    );
    h.confirm(
        &react,
        "Your message at 9:14 in Planning",
        "\u{1F44D}".as_bytes(),
    )
    .unwrap();
    assert!(h.perform(&react).is_ok());
    assert_eq!(
        h.perform(&react),
        Err(PluginError::UserConfirmationRequired)
    );
    // A send confirmation never stands in for a reaction, nor the other way round.
    let as_send = AccountAction {
        capability: Capability::ConversationSendMessage,
        ..react.clone()
    };
    assert_ne!(as_send.binding().unwrap(), react.binding().unwrap());
    // Only the two account-authored capabilities have a binding at all.
    let other = AccountAction {
        capability: Capability::ComposeCreateDraft,
        ..react
    };
    assert_eq!(other.binding(), Err(PluginError::MalformedRequest));
}

#[test]
fn outstanding_confirmations_are_bounded() {
    let mut h = host_with_send();
    for i in 0..MAX_PENDING_CONFIRMATIONS {
        let c = call(&format!("m{i}"), "Room");
        h.confirm(&c, "Room", c.arguments.clone().as_slice())
            .unwrap();
    }
    let c = call("one more", "Room");
    assert_eq!(
        h.confirm(&c, "Room", b"one more"),
        Err(PluginError::HostPolicyDenied)
    );
}

/// The diagnostic JSON of a plugins-wire vector, back to a value.
fn diag(v: &serde_json::Value) -> Value {
    match v {
        serde_json::Value::Number(n) => Value::Uint(n.as_u64().unwrap()),
        serde_json::Value::String(s) => Value::Text(s.clone()),
        serde_json::Value::Bool(b) => Value::Bool(*b),
        serde_json::Value::Array(a) => Value::Array(a.iter().map(diag).collect()),
        serde_json::Value::Object(o) if o.contains_key("$bytes") => {
            Value::Bytes(unhex(o["$bytes"].as_str().unwrap()))
        }
        serde_json::Value::Object(o) => Value::Map(
            o.iter()
                .map(|(k, v)| (Value::Uint(k.parse().unwrap()), diag(v)))
                .collect(),
        ),
        serde_json::Value::Null => Value::Null,
    }
}
fn mget(m: &Value, k: u64) -> &Value {
    let Value::Map(e) = m else {
        panic!("not a map")
    };
    &e.iter().find(|(key, _)| *key == Value::Uint(k)).unwrap().1
}
fn bytes(v: &Value) -> Vec<u8> {
    let Value::Bytes(b) = v else {
        panic!("not bytes")
    };
    b.clone()
}
fn pending(v: &Value) -> AccountAction {
    let Value::Text(destination) = mget(mget(v, 9), 1).clone() else {
        panic!("no destination")
    };
    AccountAction {
        capability: Capability::ConversationSendMessage,
        plugin_id: bytes(mget(v, 2)).try_into().unwrap(),
        installation_id: bytes(mget(v, 3)).try_into().unwrap(),
        invocation_id: bytes(mget(v, 4)).try_into().unwrap(),
        conversation: bytes(mget(mget(v, 7), 1)).try_into().unwrap(),
        arguments: bytes(mget(v, 8)),
        destination,
    }
}
/// The confirmation binding a host response vector carries in its nested policy decision.
fn vector_binding(id: &str, group: &str) -> (AccountAction, Vec<u8>) {
    let d = json("../../verification/prototypes/plugins-wire/vectors.json");
    let v = find(&d, group, id);
    let call = diag(&v["pending_call_value"]);
    assert_eq!(*mget(&call, 5), Value::Uint(11), "a send_message call");
    let response = decode(&unhex(v["wire_hex"].as_str().unwrap()), Limits::OM, 1 << 16).unwrap();
    let decision = decode(&bytes(mget(&response, 8)), Limits::OM, 1 << 16).unwrap();
    (pending(&call), bytes(mget(mget(&decision, 8), 1)))
}

#[test]
fn the_binding_matches_the_independent_codec() {
    for id in ["P09-host-response-policy", "P23-confirmed-response"] {
        let (call, digest) = vector_binding(id, "positive");
        assert_eq!(call.binding().unwrap().to_vec(), digest, "{id}");
    }
    let (call, digest) = vector_binding("N108-confirmation-digest-mismatch", "negative");
    assert_ne!(call.binding().unwrap().to_vec(), digest);
}

// ---- local_component ServicePrincipals -----------------------------------------------------------------------------

fn chain() -> ServiceChain {
    let mut c = ServiceChain::new(SVC);
    let eps: BTreeMap<Vec<u8>, Endpoint> = [(
        EP.to_vec(),
        Endpoint {
            id: EP.to_vec(),
            state: ACTIVE,
            profile: 1,
            key: vec![0x10; 40],
            mode: 2,
            host_ref: None,
        },
    )]
    .into();
    c.accept(
        ServiceState {
            service_id: SVC,
            version: 1,
            prev: None,
            controllers: [(1u64, vec![1u8; 32])].into(),
            threshold: 1,
            endpoints: eps,
            hash: [9; 32],
        },
        &[(1, vec![1; 32])],
    )
    .unwrap();
    c
}
fn room() -> (u64, Vec<u8>) {
    (2, vec![0x52; 32])
}
fn installs() -> InstallationTable {
    let mut t = InstallationTable::new();
    t.accept(Installation {
        incarnation: vec![0x81; 16],
        service_id: SVC,
        scope: room(),
        mode: 1,
        capabilities: vec![],
        revoked: false,
        version: 1,
        prev: None,
        hash: [7; 32],
    })
    .unwrap();
    t
}
fn grants(with: bool) -> GrantTable {
    let mut t = GrantTable::new();
    if with {
        let wire = services_vector("p11-grant-active");
        let body = match Registry::load_w4()
            .check("RepresentationGrant", &wire, false)
            .unwrap()
            .get(1)
        {
            Some(om_codec::Value::Bytes(b)) => b.clone(),
            _ => panic!("no body"),
        };
        let g = Grant::from_body(&body).unwrap();
        let dev = g.issuer_device.clone();
        t.accept(g, (&dev, SignerRole::ControlDevice)).unwrap();
    }
    t
}
fn component() -> Component {
    Component {
        plugin_id: PLUGIN,
        installation_id: INSTALL,
        service_id: SVC,
        endpoint: EP.to_vec(),
        created_by: vec![0xd1; 16],
        created_at: NOW,
        revoked: false,
    }
}
fn created() -> Components {
    let mut cs = Components::new();
    cs.create(component(), SignerRole::ControlDevice).unwrap();
    cs
}
fn rule() -> Rule {
    Rule::new([1u8].into(), [1u8].into(), false, 10, 60).unwrap()
}
fn lineage() -> Lineage {
    Lineage {
        root_invocation: [1; 16],
        parent_invocation: None,
        origin_is_service: false,
        hop_count: 0,
    }
}

/// The vault side: records what it was asked to sign and never hands out a key.
struct Vault {
    sealed: Option<String>,
    asked: RefCell<Vec<(String, Vec<u8>)>>,
}
impl SealedSigner for Vault {
    fn sign(&self, purpose: &str, message: &[u8]) -> Option<Vec<u8>> {
        self.asked
            .borrow_mut()
            .push((purpose.into(), message.to_vec()));
        (self.sealed.as_deref() == Some(purpose)).then(|| vec![0x5a; 64])
    }
}
fn vault() -> Vault {
    Vault {
        sealed: Some(vault_purpose(&PLUGIN)),
        asked: RefCell::new(vec![]),
    }
}
fn untainted_host() -> PluginHost {
    let mut h = PluginHost::new(HostConfig {
        site_isolation: true,
        budgets: Budgets {
            max_memory_bytes: 1 << 24,
            max_fuel: 1 << 20,
        },
    });
    h.instantiate(&[], &BTreeSet::new()).unwrap();
    h
}
fn tainted_host() -> PluginHost {
    let mut h = PluginHost::new(HostConfig {
        site_isolation: true,
        budgets: Budgets {
            max_memory_bytes: 1 << 24,
            max_fuel: 1 << 20,
        },
    });
    let g: BTreeSet<_> = [Capability::ContentReadCurrentConversation].into();
    h.instantiate(&["content.read_current_conversation"], &g)
        .unwrap();
    h.begin_invocation().unwrap();
    h.read_content(Capability::ContentReadCurrentConversation)
        .unwrap();
    h
}
const NO_EGRESS: EgressFacts = EgressFacts {
    policy_allows: false,
    one_to_one: false,
    both_consented: false,
    one_shot_confirmed: false,
    continuous: false,
    export_authorized: false,
};
fn here<'a>(room: &'a (u64, Vec<u8>)) -> Destination<'a> {
    Destination {
        room,
        into_taint_source: true,
        egress: NO_EGRESS,
    }
}

/// p17 with its author replaced.
fn event_by(kind: u64, id: &[u8]) -> Vec<u8> {
    let wire = services_vector("p17-event-autonomous-unrepresented");
    let Value::Map(mut m) = decode(&wire, Limits::OM, 1 << 16).unwrap() else {
        panic!()
    };
    for (k, v) in m.iter_mut() {
        if *k == Value::Uint(5) {
            *v = Value::Map(vec![
                (Value::Uint(0), Value::Uint(kind)),
                (Value::Uint(1), Value::Bytes(id.to_vec())),
            ]);
        }
    }
    encode(&Value::Map(m))
}

#[allow(clippy::too_many_arguments)]
fn act(
    cs: &Components,
    host: &PluginHost,
    event: &[u8],
    to: &Destination<'_>,
    g: &GrantTable,
    v: &Vault,
) -> Result<ComponentEvent, ComponentError> {
    act_with(cs, host, event, to, g, v, &mut OutputGuard::default())
}

#[allow(clippy::too_many_arguments)]
fn act_with(
    cs: &Components,
    host: &PluginHost,
    event: &[u8],
    to: &Destination<'_>,
    g: &GrantTable,
    v: &Vault,
    outputs: &mut OutputGuard,
) -> Result<ComponentEvent, ComponentError> {
    let (c, i) = (chain(), installs());
    let fired = fire(&mut rule(), 1, &lineage(), NOW).unwrap();
    author(
        cs,
        &INSTALL,
        host,
        fired,
        outputs,
        event,
        to,
        &ServiceView {
            chain: &c,
            installs: &i,
            grants: g,
        },
        NOW,
        v,
    )
}

#[test]
fn only_a_control_device_creates_a_component_and_every_other_device_is_told() {
    let mut cs = Components::new();
    for role in [SignerRole::MessagingDevice, SignerRole::Other] {
        assert_eq!(cs.create(component(), role), Err(ComponentError::Issuer));
    }
    let n = cs.create(component(), SignerRole::ControlDevice).unwrap();
    assert_eq!(n.kind, NoticeKind::Created);
    assert_eq!(
        (n.plugin_id, n.service_id, n.device.clone()),
        (PLUGIN, SVC, vec![0xd1; 16])
    );
    assert!(!n.suppressible());
    assert_eq!(cs.live().count(), 1);
}

#[test]
fn a_component_never_reuses_an_installation_service_or_endpoint() {
    let mut cs = created();
    let again = |f: fn(&mut Component)| {
        let mut c = component();
        c.installation_id = [0x57; 16];
        c.service_id = [0x42; 32];
        c.endpoint = vec![0x11; 16];
        f(&mut c);
        c
    };
    assert_eq!(
        cs.create(
            again(|c| c.installation_id = INSTALL),
            SignerRole::ControlDevice
        ),
        Err(ComponentError::Reused)
    );
    assert_eq!(
        cs.create(again(|c| c.service_id = SVC), SignerRole::ControlDevice),
        Err(ComponentError::Reused)
    );
    assert_eq!(
        cs.create(
            again(|c| c.endpoint = EP.to_vec()),
            SignerRole::ControlDevice
        ),
        Err(ComponentError::Reused)
    );
    cs.revoke(&INSTALL, &[0xd2; 16], SignerRole::MessagingDevice, NOW)
        .unwrap();
    assert_eq!(
        cs.create(component(), SignerRole::ControlDevice),
        Err(ComponentError::Reused),
        "no revival"
    );
    assert!(cs.create(again(|_| {}), SignerRole::ControlDevice).is_ok());
}

#[test]
fn components_per_account_are_bounded() {
    let mut cs = Components::new();
    for i in 0..MAX_COMPONENTS {
        let mut c = component();
        c.installation_id = [i as u8; 16];
        c.service_id = [i as u8; 32];
        c.endpoint = vec![i as u8; 16];
        cs.create(c, SignerRole::ControlDevice).unwrap();
    }
    let mut c = component();
    c.installation_id = [0xff; 16];
    c.service_id = [0xff; 32];
    c.endpoint = vec![0xff; 16];
    assert_eq!(
        cs.create(c, SignerRole::ControlDevice),
        Err(ComponentError::TooMany)
    );
}

#[test]
fn any_device_revokes_in_one_step_and_the_component_stops() {
    let mut cs = created();
    assert_eq!(
        cs.revoke(&INSTALL, &[0xd2; 16], SignerRole::Other, NOW),
        Err(ComponentError::RevokeSigner)
    );
    let n = cs
        .revoke(&INSTALL, &[0xd2; 16], SignerRole::MessagingDevice, NOW + 1)
        .unwrap();
    assert_eq!((n.kind, n.at), (NoticeKind::Revoked, NOW + 1));
    assert!(!n.suppressible());
    assert_eq!(cs.live().count(), 0);
    let r = room();
    assert_eq!(
        act(
            &cs,
            &untainted_host(),
            &event_by(2, &SVC),
            &here(&r),
            &grants(false),
            &vault()
        ),
        Err(ComponentError::Revoked)
    );
}

#[test]
fn a_component_never_posts_the_same_output_twice_under_one_root() {
    let cs = created();
    let v = vault();
    let r = room();
    let mut outputs = OutputGuard::default();
    let first = event_by(2, &SVC);
    assert!(
        act_with(
            &cs,
            &untainted_host(),
            &first,
            &here(&r),
            &grants(false),
            &v,
            &mut outputs
        )
        .is_ok()
    );
    // A new event id and clock do not make it a new output (ADR-0297).
    let Value::Map(mut m) = decode(&first, Limits::OM, 1 << 16).unwrap() else {
        panic!()
    };
    for (k, val) in m.iter_mut() {
        if *k == Value::Uint(3) {
            *val = Value::Bytes(vec![0x5a; 16]);
        }
    }
    let again = encode(&Value::Map(m));
    assert_ne!(again, first);
    assert_eq!(
        act_with(
            &cs,
            &untainted_host(),
            &again,
            &here(&r),
            &grants(false),
            &v,
            &mut outputs
        ),
        Err(ComponentError::NotFired(Skip::RepeatedOutput))
    );
    assert_eq!(
        v.asked.borrow().len(),
        1,
        "nothing was signed for the repeat"
    );
}

#[test]
fn a_component_event_is_service_authored_and_labelled_as_automation() {
    let cs = created();
    let v = vault();
    let r = room();
    let out = act(
        &cs,
        &untainted_host(),
        &event_by(2, &SVC),
        &here(&r),
        &grants(false),
        &v,
    )
    .unwrap();
    assert_eq!(out.authorship.service, SVC);
    assert_eq!(out.authorship.on_behalf_of, None);
    assert!(out.authorship.via().automated);
    assert_eq!(out.lineage.hop_count, 1);
    assert!(out.lineage.origin_is_service);
    // The vault signed exactly the event, under the component's own purpose, and handed back only a signature.
    assert_eq!(
        *v.asked.borrow(),
        vec![(vault_purpose(&PLUGIN), out.event.clone())]
    );
}

#[test]
fn a_represented_event_needs_a_live_grant_and_still_names_the_service() {
    let cs = created();
    let r = room();
    let represented = services_vector("p16-event-represented");
    let out = act(
        &cs,
        &untainted_host(),
        &represented,
        &here(&r),
        &grants(true),
        &vault(),
    )
    .unwrap();
    assert_eq!(out.authorship.on_behalf_of, Some(ACCOUNT));
    assert_eq!(out.authorship.via().author_service, SVC);
    assert!(out.authorship.via().automated);
    assert_eq!(
        act(
            &cs,
            &untainted_host(),
            &represented,
            &here(&r),
            &grants(false),
            &vault()
        ),
        Err(ComponentError::NotAccepted(AuthorError::NoGrant))
    );
}

#[test]
fn a_component_can_never_author_as_an_account_or_a_bridge() {
    let cs = created();
    let r = room();
    for (kind, id) in [
        (1u64, &ACCOUNT[..]),
        (1, &SVC[..]),
        (3, &SVC[..]),
        (0, &SVC[..]),
        (7, &SVC[..]),
    ] {
        let v = vault();
        assert_eq!(
            act(
                &cs,
                &untainted_host(),
                &event_by(kind, id),
                &here(&r),
                &grants(true),
                &v
            ),
            // An account author is refused by name. A bridge author also needs foreign provenance (key 14), and
            // kinds 0 and 7 are not principals, so those events do not even decode.
            Err(if kind == 1 {
                ComponentError::AccountAuthorRefused
            } else {
                ComponentError::Malformed
            }),
            "author kind {kind}"
        );
        assert!(v.asked.borrow().is_empty(), "nothing was signed");
    }
    assert_eq!(
        act(
            &cs,
            &untainted_host(),
            &event_by(2, &[0x42; 32]),
            &here(&r),
            &grants(false),
            &vault()
        ),
        Err(ComponentError::WrongService)
    );
    assert_eq!(
        act(
            &cs,
            &untainted_host(),
            b"\xa0",
            &here(&r),
            &grants(false),
            &vault()
        ),
        Err(ComponentError::Malformed)
    );
}

#[test]
fn the_receivers_rule_decides_before_anything_is_signed() {
    let cs = created();
    let elsewhere = (2, vec![0x53; 32]);
    let v = vault();
    assert_eq!(
        act(
            &cs,
            &untainted_host(),
            &event_by(2, &SVC),
            &here(&elsewhere),
            &grants(false),
            &v
        ),
        Err(ComponentError::NotAccepted(AuthorError::NotInstalled))
    );
    assert!(v.asked.borrow().is_empty());
    let r = room();
    let unsealed = Vault {
        sealed: None,
        asked: RefCell::new(vec![]),
    };
    assert_eq!(
        act(
            &cs,
            &untainted_host(),
            &event_by(2, &SVC),
            &here(&r),
            &grants(false),
            &unsealed
        ),
        Err(ComponentError::NoCredential)
    );
    let other_plugin = Vault {
        sealed: Some(vault_purpose(&[0x45; 32])),
        asked: RefCell::new(vec![]),
    };
    assert_eq!(
        act(
            &cs,
            &untainted_host(),
            &event_by(2, &SVC),
            &here(&r),
            &grants(false),
            &other_plugin
        ),
        Err(ComponentError::NoCredential),
        "another plugin's credential is not this component's"
    );
}

#[test]
fn tainted_output_stays_in_the_conversation_it_came_from() {
    let cs = created();
    let r = room();
    assert!(
        act(
            &cs,
            &tainted_host(),
            &event_by(2, &SVC),
            &here(&r),
            &grants(false),
            &vault()
        )
        .is_ok()
    );
    let away = Destination {
        room: &r,
        into_taint_source: false,
        egress: NO_EGRESS,
    };
    assert_eq!(
        act(
            &cs,
            &tainted_host(),
            &event_by(2, &SVC),
            &away,
            &grants(false),
            &vault()
        ),
        Err(ComponentError::Plugin(PluginError::TaintedEgressDenied))
    );
    let one_to_one = Destination {
        room: &r,
        into_taint_source: false,
        egress: EgressFacts {
            policy_allows: true,
            one_to_one: true,
            ..NO_EGRESS
        },
    };
    assert_eq!(
        act(
            &cs,
            &tainted_host(),
            &event_by(2, &SVC),
            &one_to_one,
            &grants(false),
            &vault()
        ),
        Err(ComponentError::Plugin(
            PluginError::BilateralConsentRequired
        ))
    );
    let allowed = Destination {
        room: &r,
        into_taint_source: false,
        egress: EgressFacts {
            policy_allows: true,
            ..NO_EGRESS
        },
    };
    assert!(
        act(
            &cs,
            &tainted_host(),
            &event_by(2, &SVC),
            &allowed,
            &grants(false),
            &vault()
        )
        .is_ok()
    );
    let mut stopped = untainted_host();
    stopped.terminate();
    assert_eq!(
        act(
            &cs,
            &stopped,
            &event_by(2, &SVC),
            &here(&r),
            &grants(false),
            &vault()
        ),
        Err(ComponentError::Plugin(PluginError::HostPolicyDenied))
    );
}

#[test]
fn acting_needs_the_automation_rule_to_fire() {
    let mut r = rule();
    assert_eq!(
        fire(&mut r, 2, &lineage(), NOW).unwrap_err(),
        ComponentError::NotFired(Skip::NotInScope)
    );
    let from_service = Lineage {
        origin_is_service: true,
        ..lineage()
    };
    assert_eq!(
        fire(&mut r, 1, &from_service, NOW).unwrap_err(),
        ComponentError::NotFired(Skip::ServiceOrigin)
    );
    let deep = Lineage {
        hop_count: 3,
        ..lineage()
    };
    assert_eq!(
        fire(&mut r, 1, &deep, NOW).unwrap_err(),
        ComponentError::NotFired(Skip::HopLimit)
    );
    for _ in 0..10 {
        fire(&mut r, 1, &lineage(), NOW).unwrap();
    }
    assert_eq!(
        fire(&mut r, 1, &lineage(), NOW).unwrap_err(),
        ComponentError::NotFired(Skip::RateBudget)
    );
}

#[test]
fn the_vault_purpose_is_per_plugin_and_private() {
    assert_eq!(
        vault_purpose(&PLUGIN),
        format!("om:v1:plugin-component:{}", "44".repeat(32))
    );
    assert_ne!(vault_purpose(&PLUGIN), vault_purpose(&[0x45; 32]));
}

#[test]
fn a_restored_registry_keeps_tombstones_and_refuses_reuse() {
    let mut cs = created();
    cs.revoke(&INSTALL, &[0xd2; 16], SignerRole::MessagingDevice, NOW + 1)
        .unwrap();
    let stored: Vec<Component> = cs.all().cloned().collect();
    let mut back = Components::restore(stored.clone()).unwrap();
    assert_eq!(back.live().count(), 0);
    assert!(back.get(&INSTALL).unwrap().revoked);
    // A revoked component's ServiceID never comes back, after a restore as before.
    let mut again = component();
    again.installation_id = [0x56; 16];
    again.endpoint = vec![0x11; 16];
    assert_eq!(
        back.create(again, SignerRole::ControlDevice),
        Err(ComponentError::Reused)
    );
    // Stored state that reuses an endpoint, or lacks its creator, is refused whole.
    let mut twin = component();
    twin.installation_id = [0x57; 16];
    twin.service_id = [0x42; 32];
    assert_eq!(
        Components::restore(vec![component(), twin]).err(),
        Some(ComponentError::Reused)
    );
    let mut orphan = component();
    orphan.created_by.clear();
    assert_eq!(
        Components::restore(vec![orphan]).err(),
        Some(ComponentError::Issuer)
    );
    let many: Vec<Component> = (0..=MAX_COMPONENTS)
        .map(|i| {
            let mut c = component();
            c.installation_id = [i as u8; 16];
            c.service_id = [i as u8; 32];
            c.endpoint = vec![i as u8; 16];
            c
        })
        .collect();
    assert_eq!(
        Components::restore(many).err(),
        Some(ComponentError::TooMany)
    );
}
