// SPDX-License-Identifier: MPL-2.0
//! Two admins changing a community at once (ADR-0467).

use om_core::space_admins::{
    Admit, Change, Head, Id, Ids, WINDOW, admit, choices, next_log, proofs_of, resolved, view,
};

const A: Id = [1; 32];
const B: Id = [2; 32];
const C: Id = [3; 32];
const X: Id = [9; 32];

fn ids(list: &[Id]) -> Ids {
    list.iter().copied().collect()
}

fn first() -> Head {
    let mut h = Head {
        hash: [100; 32],
        version: 1,
        by: A,
        name: "Allotments".into(),
        admins: ids(&[A, B]),
        members: ids(&[C]),
        children: Vec::new(),
        log: Vec::new(),
        order: vec![A, B],
    };
    h.log = vec![Change {
        id: Some(h.hash),
        by: A,
        adds: true,
        ..Change::default()
    }];
    h
}

/// A version after `parents`, signed by `by`, changed by `edit`.
fn after(hash: u8, parents: &[&Head], by: Id, edit: impl FnOnce(&mut Head, &mut Change)) -> Head {
    let mut h = parents[0].clone();
    h.hash = [hash; 32];
    h.version = parents.iter().map(|p| p.version).max().unwrap_or(0) + 1;
    h.by = by;
    let mut change = Change {
        by,
        ..Change::default()
    };
    edit(&mut h, &mut change);
    h.log = next_log(parents, change);
    h.log[0].id = Some(h.hash);
    h
}

fn rename(name: &'static str) -> impl FnOnce(&mut Head, &mut Change) {
    move |h, c| {
        h.name = name.into();
        c.adds = true;
    }
}

fn drop_admin(who: Id) -> impl FnOnce(&mut Head, &mut Change) {
    move |h, c| {
        h.admins.remove(&who);
        h.members.insert(who);
        c.admins_removed.insert(who);
    }
}

fn make_admin(who: Id) -> impl FnOnce(&mut Head, &mut Change) {
    move |h, c| {
        h.members.remove(&who);
        h.admins.insert(who);
        h.order.push(who);
        c.admins_added.insert(who);
        c.adds = true;
    }
}

#[test]
fn two_additions_put_it_on_hold_and_a_resolution_ends_it() {
    let base = first();
    let one = after(2, &[&base], A, rename("North"));
    let two = after(3, &[&base], B, rename("South"));
    assert_eq!(
        admit(std::slice::from_ref(&one), &[], &two),
        Admit::Keep(vec![0])
    );
    let heads = [one.clone(), two.clone()];
    let held = view(&heads, &[]);
    assert!(held.conflict);
    assert_eq!(held.admins, ids(&[A, B]));
    // the same in either order
    assert_eq!(view(&[two.clone(), one.clone()], &[]), held);
    assert_eq!(choices(&heads, &[]).len(), 2);
    let kept = resolved(&heads, &[], 1);
    assert_eq!(kept.name, "South");
    assert!(!kept.conflict);

    let done = after(4, &[&one, &two], A, rename("South"));
    assert_eq!(admit(&heads, &[], &done), Admit::Keep(Vec::new()));
    assert!(!view(std::slice::from_ref(&done), &[]).conflict);
    assert_eq!(admit(std::slice::from_ref(&done), &[], &two), Admit::Known);
}

#[test]
fn removals_combine_with_an_addition_without_a_hold() {
    let base = first();
    let one = after(2, &[&base], A, |h, c| {
        h.members.remove(&C);
        c.members_removed.insert(C);
    });
    let two = after(3, &[&base], B, rename("South"));
    let both = view(&[one, two], &[]);
    assert!(!both.conflict);
    assert_eq!(both.name, "South");
    assert!(both.members.is_empty());
}

#[test]
fn two_people_let_in_at_once_are_both_in() {
    let base = first();
    let one = after(2, &[&base], A, |h, _| {
        h.members.insert(X);
    });
    let two = after(3, &[&base], B, |h, _| {
        h.members.insert([8; 32]);
    });
    let both = view(&[one, two], &[]);
    assert!(!both.conflict);
    assert_eq!(both.members, ids(&[C, [8; 32], X]));
}

#[test]
fn a_removed_admin_cannot_add() {
    let base = first();
    let removed = after(2, &[&base], A, drop_admin(B));
    let theirs = after(3, &[&base], B, make_admin(X));
    // a version that follows the removal is refused outright
    let late = after(4, &[&removed], B, make_admin(X));
    assert_eq!(
        admit(std::slice::from_ref(&removed), &[], &late),
        Admit::Refused
    );
    // one made beside it counts only for what it takes away
    assert_eq!(
        admit(std::slice::from_ref(&removed), &[], &theirs),
        Admit::Keep(vec![0])
    );
    let mut theirs = theirs;
    theirs.name = "Taken".into();
    theirs.version = 50;
    let both = view(&[removed, theirs], &[]);
    assert!(!both.conflict);
    assert_eq!(both.name, "Allotments");
    assert_eq!(both.admins, ids(&[A]));
    assert!(!both.admins.contains(&X) && !both.members.contains(&X));
}

/// A (first) takes B out. B, holding the old version, signs whatever a changed app could: no admin goes.
#[test]
fn a_removed_admin_takes_no_admin_out() {
    const D: Id = [4; 32];
    let mut base = first();
    base.admins.insert(D);
    base.order.push(D);
    let removal = after(2, &[&base], A, drop_admin(B));
    let proofs = proofs_of(&removal, &removal.order);
    assert_eq!(proofs, vec![(A, B)]);
    // against the longer-standing admin: refused outright, even claiming to be first
    let mut coup = after(3, &[&base], B, drop_admin(A));
    assert_eq!(
        admit(std::slice::from_ref(&removal), &proofs, &coup),
        Admit::Refused
    );
    coup.order = vec![B, A, D];
    assert_eq!(
        admit(std::slice::from_ref(&removal), &proofs, &coup),
        Admit::Refused
    );
    // against one made after them: kept, and void
    let mut junior = after(4, &[&base], B, drop_admin(D));
    junior.version = 30;
    assert_eq!(
        admit(std::slice::from_ref(&removal), &proofs, &junior),
        Admit::Keep(vec![0])
    );
    let both = view(&[removal.clone(), junior.clone()], &proofs);
    assert!(!both.conflict);
    assert_eq!(both.admins, ids(&[A, D]));
    // the same once another admin has built on the removal, and the log lies about who removed whom
    let on_top = after(5, &[&removal], D, rename("North"));
    junior.log.push(Change {
        id: Some([55; 32]),
        by: A,
        admins_removed: ids(&[D]),
        ..Change::default()
    });
    let both = view(&[on_top, junior], &proofs);
    assert_eq!(both.admins, ids(&[A, D]));
    assert_eq!(both.name, "North");
    // and a list that just leaves the first admin off takes nobody out
    let mut silent = after(6, &[&base], B, |h, _| {
        h.admins.remove(&A);
    });
    assert_eq!(
        admit(std::slice::from_ref(&base), &[], &silent),
        Admit::Refused
    );
    silent.version = 40;
    assert_eq!(view(&[removal, silent], &proofs).admins, ids(&[A, D]));
}

#[test]
fn two_admins_stepping_down_at_once_leaves_it_on_hold() {
    let base = first();
    let one = after(2, &[&base], A, drop_admin(A));
    let two = after(3, &[&base], B, drop_admin(B));
    let both = view(&[one, two], &[]);
    assert!(both.conflict);
    assert!(both.admins.is_empty());
}

#[test]
fn a_stranger_and_an_unconnected_version_are_refused() {
    let base = first();
    let one = after(2, &[&base], A, rename("North"));
    let stranger = after(3, &[&base], X, rename("Taken"));
    assert_eq!(
        admit(std::slice::from_ref(&one), &[], &stranger),
        Admit::Refused
    );
    let mut unconnected = after(4, &[&base], A, rename("Else"));
    unconnected.log.truncate(1);
    unconnected.log[0].parents = ids(&[[77; 32]]);
    assert_eq!(
        admit(std::slice::from_ref(&one), &[], &unconnected),
        Admit::Refused
    );
    unconnected.version = one.version + WINDOW as u64 + 1;
    assert_eq!(
        admit(std::slice::from_ref(&one), &[], &unconnected),
        Admit::Keep(Vec::new())
    );
}

#[test]
fn the_log_keeps_its_window() {
    let mut head = first();
    for n in 0..40u8 {
        head = after(120 + n, &[&head], A, rename("Again"));
    }
    assert_eq!(head.log.len(), WINDOW);
}
