// SPDX-License-Identifier: MPL-2.0
//! Autonomous plugins as `local_component` services (`plugins` slice 5, sans-IO, engineering only behind
//! `scope-engines`). Sources: PLUGIN_AND_APP_EXTENSION_ARCHITECTURE.md "Plugins that act on their own",
//! SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md (`local_component`), ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md section 2
//! rules 6 and 7, ADR-0129 items 1, 2, 4 and 7, ADR-0266 rule 8, and ADR-0287.
//!
//! A plugin reaches a conversation in exactly two ways, and neither is an account-authored event it made on its own:
//!
//! * **Per-send confirmation** ([`crate::plugin_host::PluginHost::send_message`]): account-authored, one host prompt over
//!   the exact content and destination per send, consumed once.
//! * **As its own service** (this module): the event names the component's ServicePrincipal as author, the receiving
//!   rule [`validate_service_event`] accepts it, and every reader sees it labelled as automation (or "Alice · via X"
//!   under a live `RepresentationGrant`). An event naming an account or a bridge as author is refused here before
//!   anything is signed ([`ComponentError::AccountAuthorRefused`]).
//!
//! Rules enforced here:
//! * A component is account state. Only an active account control device creates one, and creating it yields the
//!   non-suppressible notice for the account's other devices ([`Notice`]); there is no way to create one without it.
//!   Any device of the account revokes it in one step; a revoked component never comes back, and its ServiceID and
//!   installation are never reused by another component.
//! * The endpoint credential stays in the DeviceVault under the component's own purpose label
//!   ([`vault_purpose`]). This module never holds key bytes: it asks a [`SealedSigner`] to sign, and the plugin's code
//!   has no path to the signer or to the signature input beyond the event it proposed.
//! * Acting needs a fired automation rule ([`fire`]): the installation's trigger grant, loop lineage and rate budget of
//!   `service_automation` bound what the component can do without a person.
//! * Taint still binds. An invocation that read plaintext may post only into the conversation its plaintext came from;
//!   anywhere else is egress and passes [`check_tainted_egress`] or is refused.
//!
//! Constructions under delegation, not audited text: the vault purpose label format and the bound on components per
//! account ([`MAX_COMPONENTS`]). Recorded in ADR-0287.

use crate::plugin_host::{EgressFacts, PluginError, PluginHost, check_tainted_egress};
use crate::service_authorship::{
    AuthorError, Authorship, GrantTable, SignerRole, validate_service_event,
};
use crate::service_automation::{Lineage, OutputGuard, Rule, Skip};
use crate::service_control::{InstallationTable, ServiceChain};
use om_codec::{Registry, Value};
use std::collections::{BTreeMap, BTreeSet};

/// Components one account keeps, live and revoked together (revoked ones stay as tombstones).
pub const MAX_COMPONENTS: usize = 64;
/// `principal_kind` 2: a ServicePrincipal.
const SERVICE_PRINCIPAL: u64 = 2;

/// The implementation-private DeviceVault purpose label for one component's endpoint credential. It never appears on
/// the wire (DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION.md section 4); one label per plugin keeps each credential apart.
pub fn vault_purpose(plugin_id: &[u8; 32]) -> String {
    format!("om:v1:plugin-component:{}", crate::crypto::hex(plugin_id))
}

/// Signs with a credential sealed in the DeviceVault. Implemented by the vault host, never by plugin code. Returns
/// `None` when no credential is sealed under `purpose`.
pub trait SealedSigner {
    fn sign(&self, purpose: &str, message: &[u8]) -> Option<Vec<u8>>;
}

/// One `local_component` ServicePrincipal, as synced account state.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Component {
    pub plugin_id: [u8; 32],
    pub installation_id: [u8; 16],
    pub service_id: [u8; 32],
    /// The service endpoint whose credential the vault seals under [`vault_purpose`].
    pub endpoint: Vec<u8>,
    pub created_by: Vec<u8>,
    pub created_at: u64,
    pub revoked: bool,
}

/// The authenticated notice every other active device of the account shows. It has no field that could hide it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    pub kind: NoticeKind,
    pub plugin_id: [u8; 32],
    pub service_id: [u8; 32],
    pub device: Vec<u8>,
    pub at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoticeKind {
    Created,
    Revoked,
}

impl Notice {
    /// Model fact: this notice cannot be suppressed by settings, themes, plugins or the plugin that caused it.
    pub fn suppressible(&self) -> bool {
        false
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ComponentError {
    /// Created by anything other than an active account control device.
    Issuer,
    /// The revocation did not come from a device of the account.
    RevokeSigner,
    /// The installation, ServiceID or endpoint already belongs to a component, live or revoked.
    Reused,
    Unknown,
    Revoked,
    TooMany,
    /// The proposed event does not decode as a `ConversationEvent`.
    Malformed,
    /// The event names an account or a bridge as its author. A component only ever speaks as its own service.
    AccountAuthorRefused,
    /// The event names another service as its author.
    WrongService,
    /// The receiving rule would refuse it (endpoint, installation, representation grant or scope).
    NotAccepted(AuthorError),
    /// The automation rule did not fire.
    NotFired(Skip),
    /// The plugin host refused (terminated plugin, or tainted output to another conversation).
    Plugin(PluginError),
    /// No credential is sealed for this component.
    NoCredential,
}

/// The components of one account.
#[derive(Debug, Default)]
pub struct Components {
    by_install: BTreeMap<[u8; 16], Component>,
    services: BTreeSet<[u8; 32]>,
    endpoints: BTreeSet<Vec<u8>>,
}

impl Components {
    pub fn new() -> Self {
        Self::default()
    }

    /// Records a new component. `signer` is what the caller verified about the device that signed the account-state
    /// change. The returned notice must reach every other active device; the component is account state from now on.
    pub fn create(&mut self, c: Component, signer: SignerRole) -> Result<Notice, ComponentError> {
        if signer != SignerRole::ControlDevice || c.created_by.is_empty() || c.revoked {
            return Err(ComponentError::Issuer);
        }
        if self.by_install.contains_key(&c.installation_id)
            || self.services.contains(&c.service_id)
            || self.endpoints.contains(&c.endpoint)
        {
            return Err(ComponentError::Reused);
        }
        if self.by_install.len() >= MAX_COMPONENTS {
            return Err(ComponentError::TooMany);
        }
        let notice = Notice {
            kind: NoticeKind::Created,
            plugin_id: c.plugin_id,
            service_id: c.service_id,
            device: c.created_by.clone(),
            at: c.created_at,
        };
        self.services.insert(c.service_id);
        self.endpoints.insert(c.endpoint.clone());
        self.by_install.insert(c.installation_id, c);
        Ok(notice)
    }

    /// Revokes a component from any device of the account. Revocation is permanent and idempotent.
    pub fn revoke(
        &mut self,
        installation_id: &[u8; 16],
        device: &[u8],
        signer: SignerRole,
        at: u64,
    ) -> Result<Notice, ComponentError> {
        if !matches!(
            signer,
            SignerRole::ControlDevice | SignerRole::MessagingDevice
        ) || device.is_empty()
        {
            return Err(ComponentError::RevokeSigner);
        }
        let c = self
            .by_install
            .get_mut(installation_id)
            .ok_or(ComponentError::Unknown)?;
        c.revoked = true;
        Ok(Notice {
            kind: NoticeKind::Revoked,
            plugin_id: c.plugin_id,
            service_id: c.service_id,
            device: device.to_vec(),
            at,
        })
    }

    /// Rebuilds the registry from the host's stored account state, revoked tombstones included. It applies the same
    /// reuse and size rules as [`Self::create`] and yields no notice: a stored component was announced when it was made.
    pub fn restore(stored: Vec<Component>) -> Result<Self, ComponentError> {
        if stored.len() > MAX_COMPONENTS {
            return Err(ComponentError::TooMany);
        }
        let mut out = Self::new();
        for c in stored {
            if c.created_by.is_empty() {
                return Err(ComponentError::Issuer);
            }
            if out.by_install.contains_key(&c.installation_id)
                || !out.services.insert(c.service_id)
                || !out.endpoints.insert(c.endpoint.clone())
            {
                return Err(ComponentError::Reused);
            }
            out.by_install.insert(c.installation_id, c);
        }
        Ok(out)
    }

    /// Every component, revoked tombstones included, in installation order: what the host stores.
    pub fn all(&self) -> impl Iterator<Item = &Component> {
        self.by_install.values()
    }

    pub fn get(&self, installation_id: &[u8; 16]) -> Option<&Component> {
        self.by_install.get(installation_id)
    }

    /// The live components, for the Connected services list.
    pub fn live(&self) -> impl Iterator<Item = &Component> {
        self.by_install.values().filter(|c| !c.revoked)
    }
}

/// Proof that the component's automation rule fired for this action. Only [`fire`] makes one.
#[derive(Debug)]
pub struct Fired {
    lineage: Lineage,
}

impl Fired {
    /// The lineage the component's output carries.
    pub fn lineage(&self) -> &Lineage {
        &self.lineage
    }
}

/// The component's automation rule decides whether it may act on a trigger event of `class` with `lineage`.
pub fn fire(
    rule: &mut Rule,
    class: u8,
    lineage: &Lineage,
    now: u64,
) -> Result<Fired, ComponentError> {
    rule.trigger(class, lineage, now)
        .map(|lineage| Fired { lineage })
        .map_err(ComponentError::NotFired)
}

/// What the receivers know about the service, to check the event exactly as they will.
pub struct ServiceView<'a> {
    pub chain: &'a ServiceChain,
    pub installs: &'a InstallationTable,
    pub grants: &'a GrantTable,
}

/// Where the event goes, as the host knows it. `into_taint_source` is true only when the destination is the
/// conversation the invocation's plaintext came from; otherwise `egress` carries the host's facts about the destination.
pub struct Destination<'a> {
    pub room: &'a (u64, Vec<u8>),
    pub into_taint_source: bool,
    pub egress: EgressFacts,
}

/// A service-authored event, signed with the sealed credential, and how every reader labels it.
#[derive(Debug, PartialEq, Eq)]
pub struct ComponentEvent {
    pub event: Vec<u8>,
    pub signature: Vec<u8>,
    pub authorship: Authorship,
    pub lineage: Lineage,
}

/// The component proposes `event` (a canonical `ConversationEvent`). The host checks it the way receivers will and
/// signs it with the sealed credential. Nothing here can produce an account-authored event.
#[allow(clippy::too_many_arguments)]
pub fn author(
    components: &Components,
    installation_id: &[u8; 16],
    host: &PluginHost,
    fired: Fired,
    outputs: &mut OutputGuard,
    event: &[u8],
    to: &Destination<'_>,
    view: &ServiceView<'_>,
    now: u64,
    signer: &dyn SealedSigner,
) -> Result<ComponentEvent, ComponentError> {
    let c = components
        .get(installation_id)
        .ok_or(ComponentError::Unknown)?;
    if c.revoked {
        return Err(ComponentError::Revoked);
    }
    if host.is_terminated() {
        return Err(ComponentError::Plugin(PluginError::HostPolicyDenied));
    }
    let v = Registry::w4()
        .check("ConversationEvent", event, false)
        .map_err(|_| ComponentError::Malformed)?;
    let author = v.get(5).ok_or(ComponentError::Malformed)?;
    match author.get(0) {
        Some(Value::Uint(SERVICE_PRINCIPAL)) => {}
        Some(Value::Uint(_)) => return Err(ComponentError::AccountAuthorRefused),
        _ => return Err(ComponentError::Malformed),
    }
    if !matches!(author.get(1), Some(Value::Bytes(b)) if b.as_slice() == c.service_id.as_slice()) {
        return Err(ComponentError::WrongService);
    }
    if host.is_tainted() && !to.into_taint_source {
        check_tainted_egress(&to.egress).map_err(ComponentError::Plugin)?;
    }
    let authorship = validate_service_event(
        event,
        &c.endpoint,
        to.room,
        now,
        view.chain,
        view.installs,
        view.grants,
    )
    .map_err(ComponentError::NotAccepted)?;
    // ADR-0297: the output's identity is where it goes, what kind it is and what it says, not its id or clock.
    let identity: Vec<u8> = [4u64, 8, 11]
        .iter()
        .flat_map(|k| v.get(*k).map(om_codec::cbor::encode).unwrap_or_default())
        .collect();
    outputs
        .admit(&fired.lineage.root_invocation, &identity)
        .map_err(ComponentError::NotFired)?;
    let signature = signer
        .sign(&vault_purpose(&c.plugin_id), event)
        .ok_or(ComponentError::NoCredential)?;
    Ok(ComponentEvent {
        event: event.to_vec(),
        signature,
        authorship,
        lineage: fired.lineage,
    })
}
