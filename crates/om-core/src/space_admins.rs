// SPDX-License-Identifier: MPL-2.0
//! More than one admin of a community (ADR-0467; SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md "Space control-state
//! convergence"; ADR-0086, ADR-0122). Pure state: no clock, no I/O, no signing.
//!
//! A device holds the **heads** of one Space: every verified version that no other one it holds follows. One head is the
//! ordinary case. Several are combined by [`view`]: what only one side added applies, what any side removed stays removed,
//! people who joined stay (membership alone carries no authority), and when two sides added different things otherwise the
//! Space is on hold until an admin from before the split resolves it.
//! Nothing is chosen by time or arrival order. The change log that says what each version followed is the registered
//! critical extension `om.critical.space-control-log.v1`.
//!
//! Admins are also ordered by when they were first made (ADR-0467 rule 7): none removes one made before them, so an
//! admin who was taken out and still signs old versions can take no admin out.
//!
//! The caller has verified each head's signature; [`Head::by`] is that verified signer, and no claim in a log replaces it.

use crate::crypto::cbor::{self, V};
use std::collections::{BTreeMap, BTreeSet};

pub const LOG_EXTENSION: &str = "om.critical.space-control-log.v1";
/// Changes a version lists, newest first.
pub const WINDOW: usize = 32;
/// Competing versions kept of one Space.
pub const MAX_HEADS: usize = 8;
/// Accounts the order of admins keeps.
pub const MAX_ORDER: usize = 256;

pub type Id = [u8; 32];
pub type Ids = BTreeSet<Id>;
/// A removal of an admin that this device verified: who signed the version that made it, and who it took out.
pub type Proof = (Id, Id);

/// One change, as a version's log tells it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Change {
    /// The version that made it. Absent only as it is written, for the newest one: that is the state carrying it.
    pub id: Option<Id>,
    /// The versions it followed: one, none for the first, two or more where it resolved competing ones.
    pub parents: Ids,
    pub by: Id,
    /// It added an admin or a group, or renamed something. Removing, and letting someone join, are not.
    pub adds: bool,
    pub admins_added: Ids,
    pub admins_removed: Ids,
    pub members_removed: Ids,
    pub members_left: Ids,
    pub children_removed: Ids,
}

/// A listed child and the evidence bytes kept with it.
pub type Child = (Id, Vec<u8>);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Head {
    pub hash: Id,
    pub version: u64,
    /// The account whose device signed it.
    pub by: Id,
    pub name: String,
    pub admins: Ids,
    /// Members who are not admins.
    pub members: Ids,
    pub children: Vec<Child>,
    /// Newest first; the first entry's id is `hash`.
    pub log: Vec<Change>,
    /// Every account that was made an admin, in the order they first were.
    pub order: Vec<Id>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct View {
    pub name: String,
    pub admins: Ids,
    pub members: Ids,
    pub children: Vec<Child>,
    /// On hold: only removals until it is resolved.
    pub conflict: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Admit {
    /// Already held or already followed.
    Known,
    /// It counts: keep these held heads (by index) and the new one.
    Keep(Vec<usize>),
    Refused,
}

/// Every version `head` is or says it follows.
fn known(head: &Head) -> Ids {
    let mut all = Ids::from([head.hash]);
    for c in &head.log {
        all.extend(c.id);
        all.extend(c.parents.iter().copied());
    }
    all
}

/// The head that speaks where one must: the highest version, then the smallest hash.
pub fn primary(heads: &[Head]) -> usize {
    (0..heads.len())
        .min_by_key(|&i| (std::cmp::Reverse(heads[i].version), heads[i].hash))
        .unwrap_or(0)
}

/// The order of admins the held heads say together. Versions that count agree on it as far as their signers go.
pub fn order(heads: &[Head]) -> Vec<Id> {
    let mut sorted: Vec<&Head> = heads.iter().collect();
    sorted.sort_by_key(|h| (std::cmp::Reverse(h.version), h.hash));
    let mut all: Vec<Id> = Vec::new();
    for id in sorted.iter().flat_map(|h| &h.order) {
        if !all.contains(id) {
            all.push(*id);
        }
    }
    all
}

fn place(order: &[Id], id: &Id) -> usize {
    order.iter().position(|x| x == id).unwrap_or(usize::MAX)
}

/// Whether `by` may take `target` out as an admin: themselves, or one made after them.
pub fn outranks(order: &[Id], by: &Id, target: &Id) -> bool {
    by == target || place(order, by) < place(order, target)
}

/// The accounts the verified removals keep out, the removals of the longest-standing admins counting first.
fn dismissed(order: &[Id], proofs: &[Proof]) -> Ids {
    let mut sorted: Vec<&Proof> = proofs
        .iter()
        .filter(|(by, t)| outranks(order, by, t))
        .collect();
    sorted.sort_by_key(|(by, target)| (place(order, by), by != target));
    let mut out = Ids::new();
    for (by, target) in sorted {
        if by == target || !out.contains(by) {
            out.insert(*target);
        }
    }
    out
}

/// The removals the newest change of `head` makes, which its signature proves.
pub fn proofs_of(head: &Head, order: &[Id]) -> Vec<Proof> {
    let Some(change) = head.log.first() else {
        return Vec::new();
    };
    (change.admins_removed.iter())
        .chain(&change.members_removed)
        .chain(&change.members_left)
        .filter(|t| order.contains(t) && outranks(order, &head.by, t))
        .map(|t| (head.by, *t))
        .collect()
}

fn everyone(h: &Head) -> Ids {
    h.admins.union(&h.members).copied().collect()
}

fn intersection(mut sets: impl Iterator<Item = Ids>) -> Ids {
    let first = sets.next().unwrap_or_default();
    sets.fold(first, |a, b| a.intersection(&b).copied().collect())
}

#[derive(Default)]
struct Branch {
    adds: bool,
    admins_added: Ids,
    admins_removed: Ids,
    members_removed: Ids,
    members_left: Ids,
    children_removed: Ids,
}

impl Branch {
    /// What `head` did in the changes that `other` picks.
    fn of(head: &Head, order: &[Id], other: impl Fn(&Id) -> bool) -> Branch {
        let mut b = Branch::default();
        for c in head
            .log
            .iter()
            .filter(|c| c.id.is_some_and(|id| other(&id)))
        {
            b.adds |= c.adds;
            b.admins_added.extend(c.admins_added.iter().copied());
            let may = |t: &&Id| outranks(order, &c.by, t);
            b.admins_removed
                .extend(c.admins_removed.iter().filter(may).copied());
            b.members_removed
                .extend(c.members_removed.iter().filter(may).copied());
            b.members_left
                .extend(c.members_left.iter().filter(may).copied());
            b.children_removed
                .extend(c.children_removed.iter().copied());
        }
        // removed and then put back on the same side is not removed
        let people = everyone(head);
        b.admins_removed.retain(|a| !head.admins.contains(a));
        b.members_removed.retain(|a| !people.contains(a));
        b.members_left.retain(|a| !people.contains(a));
        (b.children_removed).retain(|c| !head.children.iter().any(|x| x.0 == *c));
        b
    }
}

#[derive(PartialEq, Eq)]
struct Content {
    name: String,
    admins: Ids,
    children: BTreeSet<Child>,
}

/// What the held heads say together.
pub fn view(heads: &[Head], proofs: &[Proof]) -> View {
    combine(heads, proofs, None).0
}

/// The heads whose side a hold can be settled for: those that added something and still count, one of each kind.
pub fn choices(heads: &[Head], proofs: &[Proof]) -> Vec<usize> {
    combine(heads, proofs, None).1
}

/// What keeping head `keep` gives: its name, admins and children, without what any side removed, and everyone who joined.
pub fn resolved(heads: &[Head], proofs: &[Proof], keep: usize) -> View {
    combine(heads, proofs, Some(keep)).0
}

fn combine(heads: &[Head], proofs: &[Proof], keep: Option<usize>) -> (View, Vec<usize>) {
    let Some(first) = heads.get(primary(heads)) else {
        return (View::default(), Vec::new());
    };
    if heads.len() == 1 {
        let alone = View {
            name: first.name.clone(),
            admins: first.admins.clone(),
            members: first.members.clone(),
            children: first.children.clone(),
            conflict: false,
        };
        return (alone, Vec::new());
    }
    let order = order(heads);
    let common = intersection(heads.iter().map(known));
    let branches: Vec<Branch> = heads
        .iter()
        .map(|h| Branch::of(h, &order, |id| !common.contains(id)))
        .collect();
    // an admin who was taken out changes nothing about admins, and adds nothing
    let proven = dismissed(&order, proofs);
    let voided: Vec<bool> = (0..heads.len())
        .map(|i| {
            let by = heads[i].by;
            proven.contains(&by)
                || (branches.iter().enumerate()).any(|(j, b)| {
                    i != j
                        && !proven.contains(&heads[j].by)
                        && (b.admins_removed.contains(&by) || b.members_removed.contains(&by))
                })
        })
        .collect();
    // what nothing else settles is read from versions that still count, never from a voided one
    let valid: Vec<&Head> = (heads.iter().zip(&voided))
        .filter(|(_, v)| !**v)
        .map(|(h, _)| h)
        .collect();
    let first = (valid.iter().copied())
        .min_by_key(|h| (std::cmp::Reverse(h.version), h.hash))
        .unwrap_or(first);
    // from a voided side only removals of people who are no admin count
    let all_admins: Ids = (heads.iter())
        .flat_map(|h| h.admins.iter().copied())
        .collect();
    let mut admins_out = Ids::new();
    let mut admins_added = Ids::new();
    let mut people_out = Ids::new();
    let mut children_out = Ids::new();
    for (b, voided) in branches.iter().zip(&voided) {
        admins_added.extend(b.admins_added.iter().copied());
        if !*voided {
            admins_out.extend(b.admins_removed.iter().copied());
        }
        people_out.extend(
            (b.members_removed.iter().chain(&b.members_left))
                .filter(|p| !*voided || !all_admins.contains(*p))
                .copied(),
        );
        children_out.extend(b.children_removed.iter().copied());
    }
    admins_out.extend(people_out.iter().copied());
    let content = |h: &Head| Content {
        name: h.name.clone(),
        admins: h.admins.difference(&admins_out).copied().collect(),
        children: (h.children.iter())
            .filter(|c| !children_out.contains(&c.0))
            .cloned()
            .collect(),
    };
    let mut adders: Vec<Content> = Vec::new();
    let mut sides = Vec::new();
    for i in (0..heads.len()).filter(|&i| !voided[i] && branches[i].adds) {
        let c = content(&heads[i]);
        if !adders.contains(&c) {
            adders.push(c);
            sides.push(i);
        }
    }
    let kept = keep.and_then(|i| heads.get(i)).map(&content);
    let mut conflict = kept.is_none() && adders.len() > 1;
    let chosen = kept
        .as_ref()
        .or_else(|| adders.first().filter(|_| !conflict));

    // an admin stays one unless a side that counts took them out: leaving someone off a list is not removing them
    let mut base_admins: Ids = (valid.iter())
        .flat_map(|h| h.admins.iter().copied())
        .filter(|a| !admins_out.contains(a))
        .collect();
    if conflict {
        base_admins.retain(|a| !admins_added.contains(a));
    }
    let base_people = intersection(heads.iter().map(everyone));
    let base_children: BTreeSet<Id> = intersection(
        heads
            .iter()
            .map(|h| h.children.iter().map(|c| c.0).collect()),
    );
    // people who joined stay, whichever side let them in
    let mut people = base_people;
    for h in &valid {
        people.extend(everyone(h));
    }
    if let Some(h) = keep.and_then(|i| heads.get(i)) {
        people.extend(everyone(h));
    }
    people.extend(base_admins.iter().copied());
    let people: Ids = people.difference(&people_out).copied().collect();

    let (name, admins, children) = match chosen {
        Some(c) => (
            c.name.clone(),
            c.admins.clone(),
            c.children.iter().cloned().collect(),
        ),
        None => {
            let name = if conflict {
                let lowest = valid.iter().min_by_key(|h| h.hash);
                lowest.map_or_else(|| first.name.clone(), |h| h.name.clone())
            } else {
                first.name.clone()
            };
            let children = (first.children.iter())
                .filter(|c| base_children.contains(&c.0) && !children_out.contains(&c.0))
                .cloned()
                .collect();
            (name, base_admins, children)
        }
    };
    conflict |= admins.is_empty();
    let view = View {
        name,
        members: people.difference(&admins).copied().collect(),
        admins,
        children,
        conflict,
    };
    (view, sides)
}

/// Whether a version whose signature checked out counts, beside the `held` ones.
pub fn admit(held: &[Head], proofs: &[Proof], new: &Head) -> Admit {
    if held.iter().any(|h| known(h).contains(&new.hash)) {
        return Admit::Known;
    }
    let seniority = order(held);
    // the signer cannot move anyone who came before them, nor take them out
    let place_of_signer = place(&seniority, &new.by);
    if place_of_signer != usize::MAX && !new.order.starts_with(&seniority[..=place_of_signer]) {
        return Admit::Refused;
    }
    if new.log.first().is_some_and(|c| {
        (c.admins_removed.iter().chain(&c.members_removed))
            .any(|t| !outranks(&seniority, &new.by, t))
    }) {
        return Admit::Refused;
    }
    let follows = known(new);
    let (dropped, keep): (Vec<usize>, Vec<usize>) =
        (0..held.len()).partition(|&i| follows.contains(&held[i].hash));
    let now = view(held, proofs);
    if !dropped.is_empty() {
        let behind: Vec<Head> = dropped.iter().map(|&i| held[i].clone()).collect();
        let before = view(&behind, proofs);
        // a longer-standing admin is gone only where a change since says so
        let seen: Ids = behind.iter().flat_map(known).collect();
        let since = Branch::of(new, &seniority, |id| !seen.contains(id));
        let silently = before.admins.iter().any(|a| {
            !outranks(&seniority, &new.by, a)
                && !new.admins.contains(a)
                && !since.admins_removed.contains(a)
                && !since.members_removed.contains(a)
                && !since.members_left.contains(a)
        });
        return if before.admins.contains(&new.by) && !silently && keep.len() < MAX_HEADS {
            Admit::Keep(keep)
        } else {
            Admit::Refused
        };
    }
    let shared: Ids = held.iter().flat_map(known).collect();
    if follows.is_disjoint(&shared) {
        // too far ahead for the log to reach back to what is held
        let ahead = held.iter().all(|h| new.version > h.version + WINDOW as u64);
        return if ahead && now.admins.contains(&new.by) {
            Admit::Keep(Vec::new())
        } else {
            Admit::Refused
        };
    }
    // who was an admin where the two parted: today's, without those made since, with those taken out since
    let mut added = Ids::new();
    let mut removed = Ids::new();
    for h in held {
        let b = Branch::of(h, &seniority, |id| !follows.contains(id));
        added.extend(b.admins_added);
        removed.extend(b.admins_removed);
    }
    let was: Ids = (now.admins.union(&removed))
        .filter(|a| !added.contains(*a))
        .copied()
        .collect();
    if was.contains(&new.by) && keep.len() < MAX_HEADS {
        Admit::Keep(keep)
    } else {
        Admit::Refused
    }
}

/// The log of the version that follows `parents`, with `change` on top. Its id stays absent: it is the new state.
pub fn next_log(parents: &[&Head], mut change: Change) -> Vec<Change> {
    change.id = None;
    change.parents = parents.iter().map(|h| h.hash).collect();
    let mut seen = Ids::new();
    let mut log = vec![change];
    // the parents' logs in turn, one entry each, so that a resolution reaches back along every side
    for depth in 0..WINDOW {
        for parent in parents {
            if log.len() == WINDOW {
                return log;
            }
            if let Some(c) = parent.log.get(depth)
                && c.id.is_none_or(|id| seen.insert(id))
            {
                log.push(c.clone());
            }
        }
    }
    log
}

fn id_set(ids: &Ids) -> V {
    let mut items: Vec<V> = ids.iter().map(|i| V::B(i.to_vec())).collect();
    items.sort_by_key(cbor::encode);
    V::A(items)
}

/// The extension entry for a state's key 23.
pub fn log_entry(log: &[Change], order: &[Id]) -> V {
    let changes = log
        .iter()
        .map(|c| {
            let mut m = Vec::new();
            if let Some(id) = c.id {
                m.push((0, V::B(id.to_vec())));
            }
            if !c.parents.is_empty() {
                m.push((1, id_set(&c.parents)));
            }
            m.push((2, V::B(c.by.to_vec())));
            m.push((3, V::Bool(c.adds)));
            for (key, ids) in [
                (4, &c.admins_added),
                (5, &c.admins_removed),
                (6, &c.members_removed),
                (7, &c.members_left),
                (8, &c.children_removed),
            ] {
                if !ids.is_empty() {
                    m.push((key, id_set(ids)));
                }
            }
            V::M(m)
        })
        .collect();
    V::M(vec![
        (0, V::Bool(true)),
        (
            1,
            V::M(vec![
                (0, V::A(changes)),
                (1, V::A(order.iter().map(|i| V::B(i.to_vec())).collect())),
            ]),
        ),
    ])
}

fn id(v: &V) -> Option<Id> {
    v.b().ok()?.try_into().ok()
}

fn ids_at(v: &V, key: u64) -> Option<Ids> {
    match v.opt(key) {
        None => Some(Ids::new()),
        Some(V::A(items)) => items.iter().map(id).collect(),
        Some(_) => None,
    }
}

/// The log a checked state body carries, with the first entry naming the state itself. A body without one (none is
/// written by this version) reads as one change that followed `prev`.
pub fn read_log(extensions: Option<&V>, hash: Id, prev: Option<Id>, by: Id) -> Option<Vec<Change>> {
    let entry = match extensions {
        Some(V::TM(m)) => m.iter().find(|(k, _)| k == LOG_EXTENSION).map(|(_, v)| v),
        _ => None,
    };
    let Some(entry) = entry else {
        return Some(vec![Change {
            id: Some(hash),
            parents: prev.into_iter().collect(),
            by,
            adds: true,
            ..Change::default()
        }]);
    };
    let V::A(changes) = entry.get(1).ok()?.get(0).ok()? else {
        return None;
    };
    let mut log = Vec::new();
    let mut seen: BTreeMap<Id, ()> = BTreeMap::new();
    for (n, c) in changes.iter().enumerate().take(WINDOW) {
        let mut change = Change {
            id: c.opt(0).map(id).map_or(Some(None), |x| x.map(Some))?,
            parents: ids_at(c, 1)?,
            by: id(c.get(2).ok()?)?,
            adds: matches!(c.get(3).ok()?, V::Bool(true)),
            admins_added: ids_at(c, 4)?,
            admins_removed: ids_at(c, 5)?,
            members_removed: ids_at(c, 6)?,
            members_left: ids_at(c, 7)?,
            children_removed: ids_at(c, 8)?,
        };
        // only the newest goes unnamed, and it is its signer's
        if n == 0 {
            if change.id.is_some() || change.by != by {
                return None;
            }
            change.id = Some(hash);
        } else if seen.insert(change.id?, ()).is_some() {
            return None;
        }
        log.push(change);
    }
    (!log.is_empty()).then_some(log)
}

/// The order of admins a checked state body carries; a body without one names its signer alone.
pub fn read_order(extensions: Option<&V>, by: Id) -> Option<Vec<Id>> {
    let entry = match extensions {
        Some(V::TM(m)) => m.iter().find(|(k, _)| k == LOG_EXTENSION).map(|(_, v)| v),
        _ => None,
    };
    let Some(entry) = entry else {
        return Some(vec![by]);
    };
    let V::A(items) = entry.get(1).ok()?.get(1).ok()? else {
        return None;
    };
    let order: Vec<Id> = items.iter().map(id).collect::<Option<_>>()?;
    let distinct: Ids = order.iter().copied().collect();
    (distinct.len() == order.len() && order.len() <= MAX_ORDER).then_some(order)
}
