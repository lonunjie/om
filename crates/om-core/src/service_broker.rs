// SPDX-License-Identifier: MPL-2.0
//! Capability broker, taint and egress for services (`services_bots` slice 5;
//! SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md "Tool use and prompt-injection boundary" and "LLMs", ADR-0124 rules 1 and 2,
//! ADR-0129 rule 2). Pure policy: the host executes what the broker allows.
//!
//! * A service asks for a typed [`Tool`]. The broker runs it only when the installation was granted that tool. Text that
//!   merely looks like a tool call, or names a never-granted power, is refused ([`Refusal`]).
//! * No service ever gets keys, the vault, a shell, the filesystem, unrestricted network, account control, governance
//!   authority or the right to approve its own escalation: those have no [`Tool`] and their names are refused outright.
//! * An invocation that read plaintext is tainted. A tainted invocation has no egress unless the conversation's policy
//!   grants `plaintext_egress` (in a Room the Room policy; in a 1:1 BOTH participants).
//! * A capability added by an update waits for a human approval and never takes effect on the service's own say-so.
//! * The network tool is scoped (ADR-0291): a fetch names its URL, which must be `https`, carry no userinfo and no
//!   explicit port, and name a host the installation lists. A grant of the tool without hosts reaches nothing.
//! * A Room action proposal names its Room, which must be one the installation is scoped to (ADR-0291).
//! * One invocation makes at most [`MAX_CALLS_PER_INVOCATION`] tool requests, refused ones included (ADR-0297), so a
//!   model told to call tools in a loop stops.

use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Tool {
    CreateDraft,
    SearchSelectedLocalScope,
    FetchUrlViaScopedNetworkProvider,
    ProposeRoomAction,
}

impl Tool {
    pub fn parse(name: &str) -> Option<Self> {
        Some(match name {
            "create_draft" => Self::CreateDraft,
            "search_selected_local_scope" => Self::SearchSelectedLocalScope,
            "fetch_url_via_scoped_network_provider" => Self::FetchUrlViaScopedNetworkProvider,
            "propose_room_action" => Self::ProposeRoomAction,
            _ => return None,
        })
    }
    /// Tools that send data off the device.
    pub fn is_egress(self) -> bool {
        matches!(self, Self::FetchUrlViaScopedNetworkProvider)
    }
}

/// Tool requests one invocation may make, refused ones included (ADR-0297).
pub const MAX_CALLS_PER_INVOCATION: u32 = 8;

/// Powers no service receives by default; their names never map to a tool.
pub const NEVER: &[&str] = &[
    "private_key",
    "device_vault",
    "shell",
    "filesystem",
    "network_unrestricted",
    "account_control",
    "room_governance",
    "space_governance",
    "approve_own_escalation",
];

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    /// A power that is never granted.
    Forbidden,
    /// Not a typed tool at all (tool-looking text from a model).
    UnknownTool,
    /// A real tool the installation was not granted.
    NotGranted,
    /// Tainted invocation and the conversation policy does not allow plaintext egress.
    TaintedEgress,
    /// A targeted tool asked by name only: a fetch goes through [`Flow::fetch`] with its URL and a proposal through
    /// [`Flow::propose`] with its Room (ADR-0291).
    TargetRequired,
    /// The URL is not `https`, has userinfo or an explicit port, or names a host the installation does not list.
    OutOfNetworkScope,
    /// The proposal names a Room the installation is not scoped to.
    OutOfRoomScope,
    /// The invocation has made [`MAX_CALLS_PER_INVOCATION`] requests.
    CallBudget,
}

/// `plaintext_egress` policy of the conversation the invocation read from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EgressPolicy {
    Room { allowed: bool },
    OneToOne { me: bool, peer: bool },
}

impl EgressPolicy {
    pub fn allows(self) -> bool {
        match self {
            Self::Room { allowed } => allowed,
            Self::OneToOne { me, peer } => me && peer,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Installation {
    granted: BTreeSet<Tool>,
    awaiting_approval: BTreeSet<Tool>,
    network: BTreeSet<String>,
    rooms: BTreeSet<Vec<u8>>,
}

impl Installation {
    pub fn new(granted: impl IntoIterator<Item = Tool>) -> Self {
        Self {
            granted: granted.into_iter().collect(),
            awaiting_approval: BTreeSet::new(),
            network: BTreeSet::new(),
            rooms: BTreeSet::new(),
        }
    }

    /// The Rooms the installation acts in (ADR-0291): its own Room for a full member, the invoked Room otherwise.
    pub fn with_rooms<R: AsRef<[u8]>>(mut self, rooms: impl IntoIterator<Item = R>) -> Self {
        self.rooms = rooms.into_iter().map(|r| r.as_ref().to_vec()).collect();
        self
    }

    /// The hosts the network tool may reach (ADR-0291), compared as exact lower-case DNS names. Wildcards, IP
    /// literals and ports are not hosts and are dropped.
    pub fn with_network<S: AsRef<str>>(mut self, hosts: impl IntoIterator<Item = S>) -> Self {
        self.network = hosts
            .into_iter()
            .map(|h| h.as_ref().to_ascii_lowercase())
            .filter(|h| dns_name(h))
            .collect();
        self
    }

    pub fn network(&self) -> &BTreeSet<String> {
        &self.network
    }

    pub fn is_granted(&self, t: Tool) -> bool {
        self.granted.contains(&t)
    }

    /// An update (new version of the service) wants `wanted` tools. Dropped tools go at once; added tools wait for a
    /// human approval and are inert until then.
    pub fn update(&mut self, wanted: impl IntoIterator<Item = Tool>) {
        let wanted: BTreeSet<Tool> = wanted.into_iter().collect();
        self.granted.retain(|t| wanted.contains(t));
        self.awaiting_approval = wanted.difference(&self.granted).copied().collect();
    }

    pub fn pending(&self) -> &BTreeSet<Tool> {
        &self.awaiting_approval
    }

    /// A human approver accepts the pending growth. `by_service` is true when the approval came from a service principal
    /// or endpoint (including the requester): refused, a service never approves its own escalation.
    pub fn approve(&mut self, by_service: bool) -> Result<(), Refusal> {
        if by_service {
            return Err(Refusal::Forbidden);
        }
        let add = std::mem::take(&mut self.awaiting_approval);
        self.granted.extend(add);
        Ok(())
    }

    pub fn decline(&mut self) {
        self.awaiting_approval.clear();
    }
}

/// One running invocation and its information-flow state.
#[derive(Debug, Default)]
pub struct Flow {
    tainted: bool,
    calls: u32,
}

impl Flow {
    /// The invocation read conversation plaintext (the triggering message counts). Taint never clears.
    pub fn read_plaintext(&mut self) {
        self.tainted = true;
    }
    pub fn is_tainted(&self) -> bool {
        self.tainted
    }

    /// Requests made so far, refused ones included.
    pub fn calls(&self) -> u32 {
        self.calls
    }

    fn spend(&mut self) -> Result<(), Refusal> {
        if self.calls >= MAX_CALLS_PER_INVOCATION {
            return Err(Refusal::CallBudget);
        }
        self.calls += 1;
        Ok(())
    }

    /// Mediates one tool request by name.
    pub fn request(
        &mut self,
        ins: &Installation,
        name: &str,
        _policy: EgressPolicy,
    ) -> Result<Tool, Refusal> {
        self.spend()?;
        if NEVER.contains(&name) {
            return Err(Refusal::Forbidden);
        }
        let tool = Tool::parse(name).ok_or(Refusal::UnknownTool)?;
        if !ins.is_granted(tool) {
            return Err(Refusal::NotGranted);
        }
        if tool.is_egress() || tool == Tool::ProposeRoomAction {
            return Err(Refusal::TargetRequired);
        }
        Ok(tool)
    }

    /// Mediates one Room action proposal (ADR-0291). A proposal is never an executed governance action; the Room's own
    /// rules decide it.
    pub fn propose(&mut self, ins: &Installation, room: &[u8]) -> Result<(), Refusal> {
        self.spend()?;
        if !ins.is_granted(Tool::ProposeRoomAction) {
            return Err(Refusal::NotGranted);
        }
        if !ins.rooms.contains(room) {
            return Err(Refusal::OutOfRoomScope);
        }
        Ok(())
    }

    /// Mediates one fetch through the scoped network provider (ADR-0291). Returns the host the provider may contact.
    pub fn fetch(
        &self,
        ins: &Installation,
        url: &str,
        policy: EgressPolicy,
    ) -> Result<String, Refusal> {
        let tool = Tool::FetchUrlViaScopedNetworkProvider;
        if !ins.is_granted(tool) {
            return Err(Refusal::NotGranted);
        }
        let host = https_host(url).ok_or(Refusal::OutOfNetworkScope)?;
        if !ins.network.contains(&host) {
            return Err(Refusal::OutOfNetworkScope);
        }
        if self.tainted && !policy.allows() {
            return Err(Refusal::TaintedEgress);
        }
        Ok(host)
    }
}

/// The lower-case host of an `https` URL with no userinfo and no explicit port, or `None`. Anything ambiguous is refused
/// rather than parsed: a backslash, a percent sign or whitespace in the authority, an empty host, or an IP literal.
fn https_host(url: &str) -> Option<String> {
    let rest = url
        .get(..8)
        .filter(|p| p.eq_ignore_ascii_case("https://"))
        .map(|_| &url[8..])?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = rest[..end].to_ascii_lowercase();
    dns_name(&host).then_some(host)
}

/// A DNS name of at least two labels: letters, digits and inner hyphens, at most 253 bytes, not all digits (no IPv4
/// literal), with no trailing dot.
fn dns_name(h: &str) -> bool {
    let labels: Vec<&str> = h.split('.').collect();
    h.len() <= 253
        && labels.len() >= 2
        && labels.iter().all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
        && !labels
            .last()
            .is_some_and(|l| l.bytes().all(|b| b.is_ascii_digit()))
}
