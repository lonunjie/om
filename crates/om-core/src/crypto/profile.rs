// SPDX-License-Identifier: MPL-2.0
//! CryptoProfile table, negotiation and downgrade floor.
//!
//! This is the one place that knows which CryptoProfiles exist, what `security_generation` each one has per
//! conversation type, and how two devices pick a profile. Everything else asks here instead of comparing ids.
//!
//! * The table mirrors `spec/registries/om-crypto-profiles.json` (frozen, ADR-0119); a unit test fails if they drift.
//! * Profiles are ordered only by `security_generation`, separately per conversation type (ADR-0107, ADR-0126). A
//!   profile id is an allocation number, never a strength (ADR-0165 rule 2).
//! * Selection is ADR-0165 rule 3: mutual intersection, then local policy, lifecycle, conversation type and floor;
//!   highest generation; deprecated avoided when an equal-or-better non-deprecated candidate exists; smallest id breaks
//!   an equal-generation tie; an empty set is a safe failure, never a fallback.
//! * The floor is CRYPTOGRAPHY_AND_AGILITY.md "Downgrade floor": a generation that only rises, except that a validated
//!   SecurityAdvisory marking a profile forbidden moves it to the lowest non-forbidden profile of equal or higher
//!   generation, and stops sending when there is none. The restored 1:1 floor is ADR-0120 K3 with ADR-0161.
//! * A migration target follows ADR-0281: equal generation is a lateral replacement and is allowed only away from a
//!   deprecated or forbidden profile (G-V19-8).

/// The conversation type a `security_generation` is read for. The two axes are never compared with each other.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConversationType {
    OneToOne,
    Group,
}

/// Registry lifecycle (PROTOCOL_EXTENSIBILITY.md §6), plus the registry's `reserved` and `test_only` markers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Reserved,
    Experimental,
    Allowed,
    Preferred,
    Deprecated,
    Forbidden,
    TestOnly,
}

impl Status {
    /// The registry's spelling.
    pub fn name(self) -> &'static str {
        match self {
            Status::Reserved => "reserved",
            Status::Experimental => "experimental",
            Status::Allowed => "allowed",
            Status::Preferred => "preferred",
            Status::Deprecated => "deprecated",
            Status::Forbidden => "forbidden",
            Status::TestOnly => "test_only",
        }
    }
}

/// One registry row, as far as negotiation and the floor need it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Profile {
    pub id: u64,
    pub name: Option<&'static str>,
    pub status: Status,
    /// `security_generation.one_to_one`; absent means the profile cannot be used for 1:1 conversations.
    pub one_to_one: Option<u64>,
    /// `security_generation.group`; absent means the profile cannot be used for groups.
    pub group: Option<u64>,
}

impl Profile {
    pub fn generation(&self, t: ConversationType) -> Option<u64> {
        match t {
            ConversationType::OneToOne => self.one_to_one,
            ConversationType::Group => self.group,
        }
    }
}

/// `spec/registries/om-crypto-profiles.json`, registry_version 1.
pub const REGISTRY: &[Profile] = &[
    Profile {
        id: 0,
        name: None,
        status: Status::Reserved,
        one_to_one: None,
        group: None,
    },
    Profile {
        id: 1,
        name: Some("OM-Crypto-v1"),
        status: Status::Experimental,
        one_to_one: Some(1),
        group: None,
    },
    Profile {
        id: 2,
        name: Some("OM-Group-Classical-v1"),
        status: Status::Experimental,
        one_to_one: None,
        group: Some(1),
    },
    Profile {
        id: 3,
        name: Some("OM-Group-HybridPQ-Draft-v1"),
        status: Status::Experimental,
        one_to_one: None,
        group: Some(2),
    },
    Profile {
        id: 4,
        name: Some("OM-Group-HybridPQ-Draft-Large-v1"),
        status: Status::Experimental,
        one_to_one: None,
        group: Some(2),
    },
    Profile {
        id: 65535,
        name: Some("insecure-test-profile"),
        status: Status::TestOnly,
        one_to_one: Some(0),
        group: None,
    },
];

/// The registry's experimental/test id range, never accepted by a production build.
pub const TEST_RANGE: core::ops::RangeInclusive<u64> = 65280..=65535;

/// A profile table. [`CURRENT`] is the registry this build implements; tests build synthetic ones so the rules are
/// pinned before a second profile is registered.
#[derive(Clone, Copy, Debug)]
pub struct Registry(pub &'static [Profile]);

/// The registry this build implements.
pub const CURRENT: Registry = Registry(REGISTRY);

impl Registry {
    pub fn get(&self, id: u64) -> Option<&'static Profile> {
        self.0.iter().find(|p| p.id == id)
    }

    /// The `security_generation` of `id` for `t` if this build may use the profile for `t` at all: it is registered,
    /// outside the test range, not reserved, not registry-forbidden and not test-only, and it has an entry for `t`.
    /// Local policy (a validated SecurityAdvisory) is applied separately.
    pub fn usable_generation(&self, id: u64, t: ConversationType) -> Option<u64> {
        if TEST_RANGE.contains(&id) {
            return None;
        }
        let p = self.get(id)?;
        match p.status {
            Status::Reserved | Status::Forbidden | Status::TestOnly => None,
            Status::Experimental | Status::Allowed | Status::Preferred | Status::Deprecated => {
                p.generation(t)
            }
        }
    }

    fn admissible(
        &self,
        id: u64,
        t: ConversationType,
        floor: u64,
        forbidden: &[u64],
    ) -> Option<u64> {
        if forbidden.contains(&id) {
            return None;
        }
        self.usable_generation(id, t).filter(|g| *g >= floor)
    }

    fn deprecated(&self, id: u64) -> bool {
        self.get(id).is_some_and(|p| p.status == Status::Deprecated)
    }

    /// Whether a session, message or group epoch under `id` may be accepted for a conversation of type `t` whose
    /// floor is `floor`. `forbidden` lists the ids a validated SecurityAdvisory has marked forbidden.
    pub fn admits(&self, floor: u64, id: u64, t: ConversationType, forbidden: &[u64]) -> bool {
        self.admissible(id, t, floor, forbidden).is_some()
    }

    /// The floor after `id` has been accepted: the floor only rises.
    pub fn raised(&self, floor: u64, id: u64, t: ConversationType) -> u64 {
        self.usable_generation(id, t)
            .map_or(floor, |g| floor.max(g))
    }

    /// ADR-0120 K3 with ADR-0161: after a restore, the 1:1 floor is the maximum of the restored per-peer generation
    /// and the `security_generation.one_to_one` of the AccountControlState `minimum_crypto_profile`. `None` when the
    /// ACS names a profile this build cannot use for 1:1, which a verifier never authorizes (control.rs `model_of`).
    pub fn restored_one_to_one_floor(
        &self,
        restored: u64,
        acs_minimum_crypto_profile: u64,
    ) -> Option<u64> {
        self.usable_generation(acs_minimum_crypto_profile, ConversationType::OneToOne)
            .map(|g| restored.max(g))
    }

    /// ADR-0165 rule 3. `local` is what this device supports, `peer` the authenticated capability set of the other
    /// side (for a group, the intersection over every roster device), `floor` the conversation's current generation
    /// floor and `forbidden` the ids a validated SecurityAdvisory has marked forbidden. Every conforming device
    /// computes the same answer from the same inputs, whatever order the lists come in.
    pub fn select(
        &self,
        t: ConversationType,
        local: &[u64],
        peer: &[u64],
        floor: u64,
        forbidden: &[u64],
    ) -> Selection {
        let mut best: Option<(u64, bool, u64)> = None; // (generation, deprecated, id)
        for &id in local {
            if !peer.contains(&id) {
                continue;
            }
            let Some(g) = self.admissible(id, t, floor, forbidden) else {
                continue;
            };
            let dep = self.deprecated(id);
            let better = match best {
                None => true,
                Some((bg, bdep, bid)) => {
                    g > bg || (g == bg && ((bdep && !dep) || (bdep == dep && id < bid)))
                }
            };
            if better {
                best = Some((g, dep, id));
            }
        }
        match best {
            Some((generation, _, profile)) => Selection::Selected {
                profile,
                generation,
            },
            None => Selection::NoCommonProfile,
        }
    }

    /// The floor after a validated SecurityAdvisory marks `forbidden`: the only floor movement that is not an
    /// increase, and it never goes lower.
    pub fn floor_after_advisory(
        &self,
        floor: u64,
        t: ConversationType,
        forbidden: &[u64],
    ) -> AfterAdvisory {
        self.0
            .iter()
            .filter_map(|p| self.admissible(p.id, t, floor, forbidden))
            .min()
            .map_or(AfterAdvisory::StopSending, AfterAdvisory::Continue)
    }

    /// ADR-0281 rule 4 (G-V19-8). A target of higher generation is always an upgrade. A target of equal generation is
    /// a replacement and is allowed only when the current profile is deprecated or forbidden and the target is not
    /// deprecated. The floor itself never moves lower, so an equal-generation replacement leaves it where it is.
    /// Returns the target's generation.
    pub fn migration_allowed(
        &self,
        t: ConversationType,
        current: u64,
        target: u64,
        floor: u64,
        forbidden: &[u64],
    ) -> Result<u64, MigrationRefusal> {
        if current == target {
            return Err(MigrationRefusal::NoChange);
        }
        let tg = self
            .admissible(target, t, floor, forbidden)
            .ok_or(MigrationRefusal::TargetNotAdmissible)?;
        let Some(cg) = self.get(current).and_then(|p| p.generation(t)) else {
            // The current profile has no generation here, so nothing is known to be lost by leaving it.
            return Ok(tg);
        };
        if tg > cg {
            return Ok(tg);
        }
        if tg < cg {
            return Err(MigrationRefusal::Downgrade);
        }
        let retiring = forbidden.contains(&current)
            || self
                .get(current)
                .is_some_and(|p| matches!(p.status, Status::Deprecated | Status::Forbidden));
        if !retiring {
            return Err(MigrationRefusal::LateralWithoutRetirement);
        }
        if self.deprecated(target) {
            return Err(MigrationRefusal::TargetDeprecated);
        }
        Ok(tg)
    }
}

pub fn get(id: u64) -> Option<&'static Profile> {
    CURRENT.get(id)
}

/// [`Registry::usable_generation`] on the registry this build implements.
pub fn usable_generation(id: u64, t: ConversationType) -> Option<u64> {
    CURRENT.usable_generation(id, t)
}

/// Result of ADR-0165 negotiation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Selection {
    Selected {
        profile: u64,
        generation: u64,
    },
    /// The candidate set is empty. The caller migrates or reinitializes, stays read/export-only, or fails safely
    /// according to the underlying protocol. It never invents a fallback profile.
    NoCommonProfile,
}

/// The floor after a validated SecurityAdvisory marks profiles forbidden.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AfterAdvisory {
    /// Keep sending at this floor: the lowest generation, at or above the old floor, of a profile still allowed.
    Continue(u64),
    /// No non-forbidden profile of equal or higher generation exists. The conversation stops sending and says so
    /// until one does.
    StopSending,
}

/// Why a profile migration (a new 1:1 session profile, or a group migration transition, ADR-0175) is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MigrationRefusal {
    /// The target is unknown, test-only, forbidden, has no entry for this conversation type, or is below the floor.
    TargetNotAdmissible,
    /// The target's generation is lower than the current profile's.
    Downgrade,
    /// Same generation, but the current profile is neither deprecated nor forbidden: a lateral move buys nothing and
    /// would let an authorized device flip a group between equal profiles.
    LateralWithoutRetirement,
    /// Same generation, and the target is itself deprecated.
    TargetDeprecated,
    /// The target is the current profile.
    NoChange,
}

#[cfg(test)]
mod tests {
    use super::ConversationType::{Group, OneToOne};
    use super::*;
    const C: Registry = CURRENT;

    #[test]
    fn table_matches_the_frozen_registry() {
        let raw = include_str!("../../../../spec/registries/om-crypto-profiles.json");
        let v: serde_json::Value = serde_json::from_str(raw).unwrap();
        let rows = v["profiles"].as_array().unwrap();
        assert_eq!(
            rows.len(),
            REGISTRY.len(),
            "a registry profile is missing from REGISTRY"
        );
        for row in rows {
            let id = row["id"].as_u64().unwrap();
            let p = get(id).unwrap_or_else(|| panic!("profile {id} missing from REGISTRY"));
            assert_eq!(row["name"].as_str(), p.name, "name of {id}");
            assert_eq!(
                row["status"].as_str().unwrap(),
                p.status.name(),
                "status of {id}"
            );
            let sg = &row["security_generation"];
            assert_eq!(
                sg["one_to_one"].as_u64(),
                p.one_to_one,
                "one_to_one generation of {id}"
            );
            assert_eq!(sg["group"].as_u64(), p.group, "group generation of {id}");
            if let Some(obj) = sg.as_object() {
                for k in obj.keys() {
                    assert!(
                        k == "one_to_one" || k == "group",
                        "unknown conversation type {k} on {id}"
                    );
                }
            }
        }
        assert_eq!(super::super::PROFILE_V1, 1);
    }

    #[test]
    fn v1_for_one_to_one_and_classical_for_groups() {
        assert_eq!(usable_generation(1, OneToOne), Some(1));
        assert_eq!(
            usable_generation(1, Group),
            None,
            "profile 1 has no group generation"
        );
        assert_eq!(usable_generation(0, OneToOne), None, "0 is reserved");
        assert_eq!(
            usable_generation(65535, OneToOne),
            None,
            "test-only profile"
        );
        assert_eq!(usable_generation(65283, OneToOne), None, "test range");
        assert_eq!(
            usable_generation(2, OneToOne),
            None,
            "profile 2 is group-only"
        );
        assert_eq!(
            usable_generation(2, Group),
            Some(1),
            "profile 2 is the classical group profile (ADR-0286 section 9)"
        );
        assert_eq!(
            usable_generation(3, Group),
            Some(2),
            "profile 3 is the hybrid post-quantum group profile (ADR-0306 rule 2)"
        );
        assert_eq!(
            usable_generation(3, OneToOne),
            None,
            "profile 3 is group-only"
        );
        assert_eq!(
            usable_generation(4, Group),
            Some(2),
            "profile 4 is profile 3 with a higher limit (ADR-0314 decision 3)"
        );
        assert_eq!(
            usable_generation(4, OneToOne),
            None,
            "profile 4 is group-only"
        );
        assert_eq!(usable_generation(5, Group), None, "unregistered");
    }

    #[test]
    fn floor_admits_and_only_rises() {
        assert!(C.admits(0, 1, OneToOne, &[]));
        assert!(C.admits(1, 1, OneToOne, &[]));
        assert!(!C.admits(2, 1, OneToOne, &[]), "below the floor");
        assert!(!C.admits(1, 1, OneToOne, &[1]), "advisory-forbidden");
        assert!(
            !C.admits(0, 65535, OneToOne, &[]),
            "generation 0 test profile never admitted"
        );
        assert_eq!(C.raised(0, 1, OneToOne), 1);
        assert_eq!(
            C.raised(5, 1, OneToOne),
            5,
            "accepting a lower profile never lowers the floor"
        );
        assert_eq!(
            C.raised(3, 999, OneToOne),
            3,
            "unknown profile leaves the floor"
        );
    }

    #[test]
    fn restore_takes_the_maximum_with_the_acs_minimum() {
        assert_eq!(C.restored_one_to_one_floor(0, 1), Some(1));
        assert_eq!(C.restored_one_to_one_floor(4, 1), Some(4));
        assert_eq!(
            C.restored_one_to_one_floor(0, 65535),
            None,
            "test profile in an ACS is never authorized"
        );
        assert_eq!(C.restored_one_to_one_floor(0, 0), None);
    }

    #[test]
    fn select_v1_and_fail_safely_without_a_common_profile() {
        assert_eq!(
            C.select(OneToOne, &[1], &[1], 1, &[]),
            Selection::Selected {
                profile: 1,
                generation: 1
            }
        );
        assert_eq!(
            C.select(OneToOne, &[1], &[], 0, &[]),
            Selection::NoCommonProfile
        );
        assert_eq!(
            C.select(OneToOne, &[1], &[1], 2, &[]),
            Selection::NoCommonProfile,
            "floor"
        );
        assert_eq!(
            C.select(OneToOne, &[1], &[1], 0, &[1]),
            Selection::NoCommonProfile,
            "advisory"
        );
        assert_eq!(
            C.select(Group, &[1], &[1], 0, &[]),
            Selection::NoCommonProfile,
            "no group generation"
        );
        assert_eq!(
            C.select(OneToOne, &[65535], &[65535], 0, &[]),
            Selection::NoCommonProfile,
            "test-only"
        );
    }

    #[test]
    fn advisory_moves_the_floor_only_up_or_stops() {
        assert_eq!(
            C.floor_after_advisory(1, OneToOne, &[]),
            AfterAdvisory::Continue(1)
        );
        assert_eq!(
            C.floor_after_advisory(0, OneToOne, &[]),
            AfterAdvisory::Continue(1),
            "lowest admissible at or above"
        );
        assert_eq!(
            C.floor_after_advisory(1, OneToOne, &[1]),
            AfterAdvisory::StopSending
        );
        assert_eq!(
            C.floor_after_advisory(2, OneToOne, &[]),
            AfterAdvisory::StopSending,
            "never lower"
        );
    }

    #[test]
    fn migration_rules_on_the_real_table() {
        assert_eq!(
            C.migration_allowed(OneToOne, 1, 1, 1, &[]),
            Err(MigrationRefusal::NoChange)
        );
        assert_eq!(
            C.migration_allowed(OneToOne, 1, 65535, 0, &[]),
            Err(MigrationRefusal::TargetNotAdmissible)
        );
        assert_eq!(
            C.migration_allowed(Group, 0, 1, 0, &[]),
            Err(MigrationRefusal::TargetNotAdmissible)
        );
    }
}

/// The same rules over a synthetic table, so they are pinned before a second profile is registered. These mirror
/// `verification/bounded/protocol_evolution_adr0165.py` and ADR-0281.
#[cfg(test)]
mod synthetic {
    use super::ConversationType::{Group, OneToOne};
    use super::Status::*;
    use super::*;

    const fn p(id: u64, status: Status, o: Option<u64>, g: Option<u64>) -> Profile {
        Profile {
            id,
            name: None,
            status,
            one_to_one: o,
            group: g,
        }
    }

    const R: Registry = Registry(&[
        p(1, Experimental, Some(1), None),
        p(2, Preferred, None, Some(1)),
        p(3, Allowed, Some(2), None),
        p(7, Allowed, Some(2), None),
        p(9, Deprecated, Some(3), Some(2)),
        p(11, Allowed, Some(3), None),
        p(12, Forbidden, Some(4), Some(4)),
        p(13, Deprecated, None, Some(2)),
        p(14, Allowed, None, Some(2)),
        p(15, Deprecated, None, Some(2)),
        p(100, Allowed, Some(1), Some(2)),
        p(65290, Allowed, Some(9), Some(9)),
    ]);

    fn sel(
        t: ConversationType,
        local: &[u64],
        peer: &[u64],
        floor: u64,
        forbidden: &[u64],
    ) -> Option<u64> {
        match R.select(t, local, peer, floor, forbidden) {
            Selection::Selected {
                profile,
                generation,
            } => {
                assert_eq!(R.get(profile).unwrap().generation(t), Some(generation));
                Some(profile)
            }
            Selection::NoCommonProfile => None,
        }
    }

    #[test]
    fn higher_generation_beats_lower_id() {
        assert_eq!(sel(OneToOne, &[1, 3], &[3, 1], 0, &[]), Some(3));
        assert_eq!(sel(Group, &[2, 100], &[2, 100], 0, &[]), Some(100));
        assert_eq!(
            sel(OneToOne, &[1, 100], &[1, 100], 0, &[]),
            Some(1),
            "id is no strength"
        );
    }

    #[test]
    fn equal_generation_smallest_id_wins_in_any_order() {
        assert_eq!(sel(OneToOne, &[7, 3], &[3, 7], 0, &[]), Some(3));
        assert_eq!(sel(OneToOne, &[3, 7], &[7, 3], 0, &[]), Some(3));
    }

    #[test]
    fn deprecated_loses_at_equal_generation_but_survives_alone() {
        assert_eq!(sel(OneToOne, &[9, 11], &[11, 9], 0, &[]), Some(11));
        assert_eq!(sel(OneToOne, &[11, 9], &[9, 11], 0, &[]), Some(11));
        assert_eq!(sel(OneToOne, &[9], &[9], 3, &[]), Some(9));
        assert_eq!(
            sel(OneToOne, &[9, 3], &[9, 3], 0, &[]),
            Some(9),
            "a higher generation still wins"
        );
        assert_eq!(
            sel(Group, &[13, 15], &[15, 13], 0, &[]),
            Some(13),
            "two deprecated: smallest id"
        );
    }

    #[test]
    fn only_the_mutual_intersection_counts() {
        assert_eq!(sel(OneToOne, &[1, 11], &[1], 0, &[]), Some(1));
        assert_eq!(sel(OneToOne, &[1], &[11], 0, &[]), None);
    }

    #[test]
    fn conversation_types_never_mix() {
        assert_eq!(sel(Group, &[1, 3], &[1, 3], 0, &[]), None);
        assert_eq!(sel(OneToOne, &[2], &[2], 0, &[]), None);
    }

    #[test]
    fn registry_forbidden_test_range_floor_and_advisory_exclude() {
        assert_eq!(
            sel(OneToOne, &[12, 11], &[12, 11], 0, &[]),
            Some(11),
            "registry-forbidden"
        );
        assert_eq!(
            sel(OneToOne, &[65290, 1], &[65290, 1], 0, &[]),
            Some(1),
            "test range"
        );
        assert_eq!(sel(OneToOne, &[1, 3], &[1, 3], 2, &[3]), None);
        assert_eq!(sel(OneToOne, &[1, 3, 7], &[1, 3, 7], 2, &[3]), Some(7));
    }

    #[test]
    fn advisory_floor_moves_to_equal_or_higher_never_lower() {
        assert_eq!(
            R.floor_after_advisory(2, OneToOne, &[3]),
            AfterAdvisory::Continue(2),
            "7 is still generation 2"
        );
        assert_eq!(
            R.floor_after_advisory(2, OneToOne, &[3, 7]),
            AfterAdvisory::Continue(3)
        );
        assert_eq!(
            R.floor_after_advisory(3, OneToOne, &[9, 11]),
            AfterAdvisory::StopSending
        );
        assert_eq!(
            R.floor_after_advisory(1, Group, &[2]),
            AfterAdvisory::Continue(2)
        );
    }

    #[test]
    fn floor_only_rises() {
        assert_eq!(R.raised(0, 11, OneToOne), 3);
        assert_eq!(R.raised(3, 1, OneToOne), 3);
        assert!(!R.admits(3, 3, OneToOne, &[]));
        assert!(
            R.admits(3, 9, OneToOne, &[]),
            "deprecated is still admitted for continuity"
        );
    }

    #[test]
    fn migration_upgrades_and_equal_generation_replacement() {
        assert_eq!(R.migration_allowed(Group, 2, 14, 1, &[]), Ok(2), "upgrade");
        assert_eq!(
            R.migration_allowed(Group, 14, 2, 1, &[]),
            Err(MigrationRefusal::Downgrade)
        );
        assert_eq!(
            R.migration_allowed(Group, 14, 2, 2, &[]),
            Err(MigrationRefusal::TargetNotAdmissible),
            "floor"
        );
        assert_eq!(
            R.migration_allowed(Group, 14, 100, 2, &[]),
            Err(MigrationRefusal::LateralWithoutRetirement),
            "equal generation, current not retiring"
        );
        assert_eq!(
            R.migration_allowed(Group, 13, 14, 2, &[]),
            Ok(2),
            "away from deprecated"
        );
        assert_eq!(
            R.migration_allowed(Group, 14, 100, 2, &[14]),
            Ok(2),
            "away from advisory-forbidden"
        );
        assert_eq!(
            R.migration_allowed(Group, 13, 15, 2, &[]),
            Err(MigrationRefusal::TargetDeprecated)
        );
        assert_eq!(
            R.migration_allowed(Group, 14, 14, 2, &[]),
            Err(MigrationRefusal::NoChange)
        );
        assert_eq!(
            R.migration_allowed(Group, 13, 12, 2, &[]),
            Err(MigrationRefusal::TargetNotAdmissible)
        );
        assert_eq!(
            R.migration_allowed(Group, 99, 14, 0, &[]),
            Ok(2),
            "unknown current"
        );
    }

    #[test]
    fn restore_floor_is_the_maximum() {
        assert_eq!(R.restored_one_to_one_floor(0, 11), Some(3));
        assert_eq!(R.restored_one_to_one_floor(4, 11), Some(4));
        assert_eq!(
            R.restored_one_to_one_floor(0, 2),
            None,
            "group-only profile is no 1:1 floor"
        );
    }
}
