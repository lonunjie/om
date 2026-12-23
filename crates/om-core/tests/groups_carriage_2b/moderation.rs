// SPDX-License-Identifier: MPL-2.0
//! ADR-0371 over the relay: a pause that ends by itself, and moderation when admins act at the same time. Alice (0) made
//! the group, Bob (1) is an admin, Carol (2) a member.

use super::*;

const ALL: [usize; 3] = [0, 1, 2];
const HOUR: u64 = 3_600_000;

fn set(conv: &[u8], setting: Setting) -> GroupIntent {
    GroupIntent::RoomSetting {
        conversation_id: conv.to_vec(),
        setting,
        confirmed: false,
    }
}

fn pause(ps: &mut [P], by: usize, conv: &[u8], account: &str, hours: u64) -> u64 {
    let until = (ps[by].rt.clock.get() + hours * HOUR) / 1000;
    let setting = Setting::Timeout {
        account: account.into(),
        until: Some(until),
    };
    ps[by].dob(set(conv, setting)).unwrap();
    until
}

fn paused(p: &P, conv: &[u8], account: &str) -> Option<u64> {
    person(p, conv, account).paused_until
}

#[test]
fn a_pause_is_lifted_by_whichever_admins_device_is_there_when_it_is_over() {
    for online in [vec![0, 1, 2], vec![1, 2]] {
        let (mut ps, conv, a) = two_admins();
        talk_it_out(&mut ps, &ALL);
        let until = pause(&mut ps, 0, &conv, &a[2], 2);
        talk_it_out(&mut ps, &ALL);
        for p in &ps {
            assert_eq!(paused(p, &conv, &a[2]), Some(until));
        }
        assert!(say(&mut ps[2], &conv, "no").is_err());
        ps[1].restart();
        tick_all(&mut ps, HOUR);
        talk_it_out(&mut ps, &online);
        assert!(paused(&ps[1], &conv, &a[2]).is_some(), "an hour too early");
        tick_all(&mut ps, HOUR);
        for _ in 0..4 {
            talk_it_out(&mut ps, &online);
        }
        for i in &online {
            assert_eq!(paused(&ps[*i], &conv, &a[2]), None, "{online:?}: {i}");
        }
        one_group(&mut ps, &conv, &online, "after the pause");
    }
}

#[test]
fn a_pause_set_anew_while_another_device_lifted_the_old_one_stands() {
    let (mut ps, conv, a) = two_admins();
    talk_it_out(&mut ps, &ALL);
    pause(&mut ps, 0, &conv, &a[2], 1);
    talk_it_out(&mut ps, &ALL);
    // Apart: Alice's device lifts it because its time has come; Bob pauses Carol for a day more.
    tick_all(&mut ps, HOUR + 600_000);
    ps[0].settle_commits();
    assert_eq!(paused(&ps[0], &conv, &a[2]), None);
    let until = pause(&mut ps, 1, &conv, &a[2], 24);
    for _ in 0..3 {
        talk_it_out(&mut ps, &ALL);
        tick_all(&mut ps, 120_000);
    }
    for p in &ps {
        assert_eq!(paused(p, &conv, &a[2]), Some(until));
    }
}

#[test]
fn a_block_beats_a_settings_change_made_at_the_same_time() {
    let (mut ps, conv, a) = two_admins();
    talk_it_out(&mut ps, &ALL);
    ps[0].dob(rename(&conv, "Together")).unwrap();
    let block = Setting::Ban {
        account: a[2].clone(),
        banned: true,
        until: None,
    };
    ps[1].dob(set(&conv, block)).unwrap();
    talk_it_out(&mut ps, &ALL);
    assert_eq!(ps[2].groups(), 0, "Carol is out");
    for p in &ps[..2] {
        let d = p.detail(&conv);
        assert_eq!((d.summary.members, d.blocked.len()), (2, 1));
        assert_eq!(d.summary.name, "Together", "and the name is made again");
    }
    one_group(&mut ps, &conv, &[0, 1], "without Carol");
}
