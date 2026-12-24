// SPDX-License-Identifier: MPL-2.0
//! ADR-0378 with devices that were linked without a lane of their own, as every earlier version did: a new chat travels
//! in a chat they share. This test sets a process-global switch, so it is a test binary of its own.

mod common;

use common::linked_world::{CAROL, DAVE, LAPTOP, PHONE, World};
use om_core::runtime::TEST_NO_LANE;
use std::sync::atomic::Ordering;

#[test]
fn devices_linked_without_a_lane_hand_over_new_chats_in_a_shared_one() {
    TEST_NO_LANE.store(true, Ordering::SeqCst);
    for starter in [LAPTOP, PHONE] {
        let mut w = World::new(&format!("nolane{starter}"));
        w.meet(LAPTOP, CAROL);
        w.link(PHONE);
        let (chat, daves) = w.meet(starter, DAVE);
        w.settle();
        w.everyone_talks(&chat, &[LAPTOP, PHONE], DAVE, &daves);
    }
    // The limit the ADR states: no lane and no shared chat is no path, and the link itself is not harmed.
    let mut w = World::new("nolane-nochat");
    w.link(PHONE);
    let (chat, _) = w.meet(LAPTOP, CAROL);
    w.settle();
    assert_eq!(w.chats(LAPTOP), vec![chat]);
    assert!(w.chats(PHONE).is_empty());
}
