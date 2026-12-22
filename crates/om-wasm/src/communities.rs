// SPDX-License-Identifier: MPL-2.0
//! Engineering-only, profile-scoped observations for ADR-0273.

use crate::publications::{
    Key, MAX_CONTROL_STATES, MAX_HANDLES, MAX_SAFE_INTEGER, control_approvers, done, envelope,
    fixed_hex, outcome, refused,
};
use om_core::api::ProfileExecutionContext;
use om_core::community_directory::{self as directory, Directory};
use om_core::crypto::hex;
use om_core::room_control::{ControllerAccount, KIND_ACCOUNT};
use om_core::space_control::{self, SpaceChain};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const SPACE_CONTROL: &str = "OM-SPACE-CONTROL-SIG-v1";

#[derive(Default)]
pub struct Handles {
    spaces: BTreeMap<Key, Space>,
    directories: BTreeMap<String, Directory>,
}

struct Space {
    chain: SpaceChain,
    controls: usize,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum SpaceOp {
    Open,
    Close,
    AcceptState {
        signed: String,
    },
    /// An optional, caller-observed reachability snapshot, used only to label governance.
    View {
        live_accounts: Option<Vec<String>>,
    },
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlaceKind {
    Community,
    Room,
    Publication,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OfferUses {
    OneTime,
    Limited,
    Reusable,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum DirectoryOp {
    Observe {
        place: PlaceKind,
        id: String,
        name: String,
        description: Option<String>,
    },
    ObserveOffer {
        place: PlaceKind,
        id: String,
        incarnation: String,
        approval_required: bool,
        uses: Option<OfferUses>,
        expires_at_ms: Option<u64>,
    },
    WithdrawOffer {
        place: PlaceKind,
        id: String,
        target: String,
    },
    Withdraw {
        place: PlaceKind,
        id: String,
    },
    List,
}

fn space_state(
    space: &mut Space,
    accounts: &[ControllerAccount],
    signed: &str,
) -> Result<&'static str, &'static str> {
    let (body, entries) = envelope(signed, 131072)?;
    let state = space_control::SpaceState::from_body(&body).map_err(|_| "malformed")?;
    let approvers = control_approvers(accounts, SPACE_CONTROL, &body, &entries)?;
    if state.version == u64::MAX {
        // The Core reducer checks successors with version + 1.
        return Err("malformed");
    }
    if space.controls >= MAX_CONTROL_STATES {
        return Err("quota");
    }
    use space_control::{ControlError as E, ControlOutcome as O};
    match space.chain.accept(state, &approvers) {
        Ok(O::Duplicate) => Ok("duplicate"),
        Ok(result) => {
            space.controls += 1;
            Ok(if result == O::Forked {
                "forked"
            } else {
                "accepted"
            })
        }
        Err(error) => Err(match error {
            E::WrongSpace => "wrong_space",
            E::MissingPrev => "missing_prev",
            E::UnknownPrev => "unknown_prev",
            E::BadVersion => "bad_version",
            E::Governance => "governance",
            E::NotAuthorized => "not_authorized",
            E::Ceiling => "ceiling",
            E::Protected => "protected",
            E::Rollback => "rollback",
            E::Frozen => "frozen",
        }),
    }
}

fn space_view(space: &Space, reader: Option<[u8; 32]>, live: Option<Vec<String>>) -> Value {
    let live = match live {
        Some(ids) if ids.len() <= 64 => {
            let Some(principals) = ids
                .iter()
                .map(|id| fixed_hex::<32>(id).map(|id| (KIND_ACCOUNT, id.to_vec())))
                .collect::<Option<BTreeSet<_>>>()
            else {
                return refused("malformed");
            };
            Some(principals)
        }
        Some(_) => return refused("malformed"),
        None => None,
    };
    let head = space.chain.head().filter(|_| !space.chain.is_frozen());
    let member = head
        .and_then(|head| reader.map(|id| head.members.contains_key(&(KIND_ACCOUNT, id.to_vec()))));
    let governance = if space.chain.is_frozen() {
        Some("conflict")
    } else {
        head.zip(live.as_ref()).map(|(h, live)| {
            if h.governance_reachable(live) {
                "active"
            } else {
                "orphaned"
            }
        })
    };
    json!({
        "governance": governance,
        "head": head.map(|head| json!({
            "hash": hex(&head.hash),
            "version": head.version.to_string(),
            "member": member,
            "governanceThreshold": head.threshold,
            "links": head.links.iter().filter(|_| member == Some(true)).filter_map(|(kind, id)| {
                let kind = match kind { 1 => "room", 2 => "publication", 3 => "community", _ => return None };
                Some(json!({ "kind": kind, "id": hex(id) }))
            }).collect::<Vec<_>>(),
        })),
    })
}

impl Handles {
    pub fn close_profile(&mut self, profile: &str) {
        self.spaces.retain(|(owner, _), _| owner != profile);
        self.directories.remove(profile);
    }

    pub fn space_do(
        &mut self,
        ctx: &ProfileExecutionContext,
        handle: &str,
        op: SpaceOp,
        accounts: &[ControllerAccount],
        reader: Option<[u8; 32]>,
    ) -> Value {
        let Some(id) = fixed_hex(handle) else {
            return refused("malformed");
        };
        let key = (ctx.profile_id.clone(), id);
        match op {
            SpaceOp::Open => {
                if self.spaces.len() >= MAX_HANDLES && !self.spaces.contains_key(&key) {
                    return refused("too_many_handles");
                }
                self.spaces.entry(key).or_insert_with(|| Space {
                    chain: SpaceChain::new(id),
                    controls: 0,
                });
                done()
            }
            SpaceOp::Close => json!({ "done": self.spaces.remove(&key).is_some() }),
            op => {
                let Some(space) = self.spaces.get_mut(&key) else {
                    return refused("unknown_handle");
                };
                match op {
                    SpaceOp::AcceptState { signed } => {
                        space_state(space, accounts, &signed).map_or_else(refused, outcome)
                    }
                    SpaceOp::View { live_accounts } => space_view(space, reader, live_accounts),
                    _ => unreachable!(),
                }
            }
        }
    }

    pub fn directory_do(&mut self, ctx: &ProfileExecutionContext, op: DirectoryOp) -> Value {
        if !self.directories.contains_key(&ctx.profile_id) {
            if !matches!(&op, DirectoryOp::Observe { .. }) {
                return match op {
                    DirectoryOp::List => json!({ "entries": [] }),
                    DirectoryOp::Withdraw { .. } => json!({ "done": false }),
                    _ => refused("unknown_place"),
                };
            }
            if self.directories.len() >= MAX_HANDLES {
                return refused("too_many_handles");
            }
        }
        let directory = self.directories.entry(ctx.profile_id.clone()).or_default();
        let result = match op {
            DirectoryOp::List => {
                return json!({ "entries": directory.list().map(directory_entry).collect::<Vec<_>>() });
            }
            DirectoryOp::Observe {
                place,
                id,
                name,
                description,
            } => parse_place(place, &id)
                .and_then(|place| directory.observe(place, &name, description.as_deref()))
                .map(|()| done()),
            DirectoryOp::Withdraw { place, id } => {
                parse_place(place, &id).map(|place| json!({ "done": directory.withdraw(place) }))
            }
            DirectoryOp::ObserveOffer {
                place,
                id,
                incarnation,
                approval_required,
                uses,
                expires_at_ms,
            } => {
                if expires_at_ms.is_some_and(|ms| ms > MAX_SAFE_INTEGER) {
                    return refused("malformed");
                }
                parse_place(place, &id)
                    .and_then(|place| {
                        directory.observe_offer(
                            place,
                            directory::Terms {
                                incarnation: fixed_hex(&incarnation)
                                    .ok_or(directory::Error::Malformed)?,
                                approval_required,
                                uses: uses.map(Into::into),
                                expires_at_ms,
                            },
                        )
                    })
                    .map(|target| json!({ "target": hex(&target) }))
            }
            DirectoryOp::WithdrawOffer { place, id, target } => parse_place(place, &id)
                .and_then(|place| {
                    directory.withdraw_offer(
                        place,
                        fixed_hex(&target).ok_or(directory::Error::Malformed)?,
                    )
                })
                .map(|()| done()),
        };
        result.unwrap_or_else(|error| {
            refused(match error {
                directory::Error::Limit => "quota",
                directory::Error::Malformed => "malformed",
                directory::Error::UnknownPlace => "unknown_place",
                directory::Error::StaleTarget => "stale_target",
            })
        })
    }
}

fn parse_place(kind: PlaceKind, id: &str) -> Result<directory::Place, directory::Error> {
    Ok((
        match kind {
            PlaceKind::Community => directory::Kind::Community,
            PlaceKind::Room => directory::Kind::Room,
            PlaceKind::Publication => directory::Kind::Publication,
        },
        fixed_hex(id).ok_or(directory::Error::Malformed)?,
    ))
}

impl From<OfferUses> for directory::Uses {
    fn from(value: OfferUses) -> Self {
        match value {
            OfferUses::OneTime => Self::OneTime,
            OfferUses::Limited => Self::Limited,
            OfferUses::Reusable => Self::Reusable,
        }
    }
}

fn directory_entry(((kind, id), entry): (&directory::Place, &directory::Entry)) -> Value {
    json!({
        "kind": match kind {
            directory::Kind::Community => "community",
            directory::Kind::Room => "room",
            directory::Kind::Publication => "publication",
        },
        "id": hex(id), "name": entry.name, "description": entry.description, "source": "host_observed",
        "offer": entry.offer.as_ref().map(|offer| json!({
            "target": hex(&offer.target), "approvalRequired": offer.terms.approval_required,
            "expiresAtMs": offer.terms.expires_at_ms,
            "uses": offer.terms.uses.map(|uses| match uses {
                directory::Uses::OneTime => "one_time",
                directory::Uses::Limited => "limited",
                directory::Uses::Reusable => "reusable",
            }),
        })),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::publications::tests::*;
    use om_core::crypto::cbor::V;
    use om_core::crypto::sig;

    #[test]
    fn signed_space_vectors_use_prior_state_and_report_governance() {
        let vectors = bodies();
        let signer = test_signer(1);
        let accounts = [account(&signer)];
        let mut handles = Handles::default();
        let ctx = ctx();
        let id = hex(&OBJECT);
        assert_eq!(
            handles.space_do(&ctx, &id, SpaceOp::Open, &[], None),
            done()
        );
        let genesis = body(&vectors, "space-minimal");
        let populated = body(&vectors, "space-populated");
        let accept = |handles: &mut Handles, body: &[u8], accounts: &[ControllerAccount]| {
            let signed = signed(SPACE_CONTROL, body, sig::ROLE_CONTROLLER, &DEVICE, &signer);
            handles.space_do(&ctx, &id, SpaceOp::AcceptState { signed }, accounts, None)
        };
        assert_eq!(
            accept(&mut handles, &genesis, &[]),
            refused("unknown_signer")
        );
        assert_eq!(
            accept(&mut handles, &genesis, &accounts),
            outcome("accepted")
        );
        assert_eq!(
            accept(&mut handles, &genesis, &accounts),
            outcome("duplicate")
        );
        assert_eq!(
            accept(&mut handles, &populated, &accounts),
            refused("unknown_prev")
        );
        let view = |handles: &mut Handles, live_accounts| {
            handles.space_do(
                &ctx,
                &id,
                SpaceOp::View { live_accounts },
                &[],
                Some(ACCOUNT),
            )
        };
        assert_eq!(view(&mut handles, Some(vec![]))["governance"], "orphaned");
        assert_eq!(
            view(&mut handles, Some(vec![hex(&ACCOUNT)]))["governance"],
            "active"
        );
        assert_eq!(view(&mut handles, None)["head"]["member"], true);

        let hash = sig::ds_hash(space_control::LBL_CONTROL_HASH, &genesis);
        let next = with_fields(&populated, [(3, V::U(2)), (4, sig::digest(&hash))]);
        let other = with_fields(&next, [(5, V::M(vec![(0, V::T("Other".into()))]))]);
        assert_eq!(accept(&mut handles, &next, &accounts), outcome("accepted"));
        assert!(
            !view(&mut handles, None)["head"]["links"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        let outsider = handles.space_do(
            &ctx,
            &id,
            SpaceOp::View {
                live_accounts: None,
            },
            &[],
            Some([77; 32]),
        );
        assert_eq!(outsider["head"]["member"], false);
        assert_eq!(outsider["head"]["links"], json!([]));
        assert_eq!(
            accept(&mut handles, &genesis, &accounts),
            refused("rollback")
        );
        assert_eq!(accept(&mut handles, &other, &accounts), outcome("forked"));
        assert_eq!(
            view(&mut handles, Some(vec![hex(&ACCOUNT)])),
            json!({ "head": null, "governance": "conflict" })
        );
        assert_eq!(
            handles.space_do(&ctx, &id, SpaceOp::Close, &[], None),
            done()
        );
        assert_eq!(view(&mut handles, None), refused("unknown_handle"));
    }
}
