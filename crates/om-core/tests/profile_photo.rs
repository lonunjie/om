// SPDX-License-Identifier: MPL-2.0
//! The optional profile photo (ADR-0357): it reaches a contact inside their 1:1 session, a contact made later gets it
//! too, a change and a removal follow, and Core refuses anything that is not a small WebP, JPEG or PNG.

mod common;

use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

fn ids(rt: &Runtime, c: &ProfileExecutionContext) -> Vec<String> {
    let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: c.clone() });
    l.into_iter().map(|s| s.id).collect()
}

/// Connect `x` (inviter) and `y`; returns the new conversation id on each side.
fn connect(
    x: &mut Runtime,
    xc: &ProfileExecutionContext,
    y: &mut Runtime,
    yc: &ProfileExecutionContext,
    tag: &str,
) -> (String, String) {
    let (bx, by) = (ids(x, xc), ids(y, yc));
    x.dispatch(xc, &format!("inv-{tag}"), IntentBody::CreateInvite);
    x.flush_net(xc);
    let link = x
        .query::<Option<InviteView>>(Query::GetInvite {
            ctx: xc.clone(),
            operation_id: format!("inv-{tag}"),
        })
        .unwrap()
        .link;
    y.dispatch(
        yc,
        &format!("acc-{tag}"),
        IntentBody::AcceptInvitation { link },
    );
    settle_all(&mut [(&mut *x, xc), (&mut *y, yc)]);
    let intros: Vec<IntroductionRequest> = x.query(Query::GetIntroductions { ctx: xc.clone() });
    x.dispatch(
        xc,
        &format!("i-{tag}"),
        IntentBody::AcceptIntroduction {
            request_id: intros.last().unwrap().id.clone(),
        },
    );
    settle_all(&mut [(&mut *x, xc), (&mut *y, yc)]);
    let fresh = |rt: &Runtime, c, before: &[String]| {
        ids(rt, c)
            .into_iter()
            .find(|i| !before.contains(i))
            .unwrap()
    };
    (fresh(x, xc, &bx), fresh(y, yc, &by))
}

fn webp(fill: u8) -> String {
    let mut b = b"RIFF\0\0\0\0WEBPVP8 ".to_vec();
    b.resize(2000, fill);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn set_photo(
    rt: &mut Runtime,
    ctx: &ProfileExecutionContext,
    op: &str,
    data: Option<String>,
) -> Option<OutcomeClass> {
    rt.dispatch(
        ctx,
        op,
        IntentBody::SetProfilePhoto {
            media_type: data.as_ref().map(|_| "image/webp".to_string()),
            data,
        },
    );
    rt.outcome(ctx, op)
}

fn photo(rt: &Runtime, ctx: &ProfileExecutionContext, conv: Option<&str>) -> Option<String> {
    rt.query(Query::GetPhoto {
        ctx: ctx.clone(),
        conversation_id: conv.map(str::to_string),
    })
}

fn tag(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Option<String> {
    let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: ctx.clone() });
    l.into_iter()
        .find(|s| s.id == conv)
        .and_then(|s| s.photo_tag)
}

#[test]
fn a_photo_reaches_contacts_and_follows_changes() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");

    // Set before the contact exists: the contact gets it once the chat is active.
    assert_eq!(
        set_photo(&mut alice, &a, "ph1", Some(webp(1))),
        Some(OutcomeClass::Committed)
    );
    assert!(
        photo(&alice, &a, None)
            .unwrap()
            .starts_with("data:image/webp;base64,UklGR")
    );
    let (ab, ba) = connect(&mut alice, &a, &mut bob, &b, "ab");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let first = photo(&bob, &b, Some(&ba)).expect("Bob has Alice's photo");
    assert_eq!(first, photo(&alice, &a, None).unwrap());
    let t1 = tag(&bob, &b, &ba).expect("a tag");
    // Bob has none, so Alice sees initials.
    assert_eq!(
        (photo(&alice, &a, Some(&ab)), tag(&alice, &a, &ab)),
        (None, None)
    );

    // A change follows.
    assert_eq!(
        set_photo(&mut alice, &a, "ph2", Some(webp(2))),
        Some(OutcomeClass::Committed)
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_ne!(photo(&bob, &b, Some(&ba)).unwrap(), first);
    assert_ne!(tag(&bob, &b, &ba).unwrap(), t1);

    // A removal follows.
    assert_eq!(
        set_photo(&mut alice, &a, "ph3", None),
        Some(OutcomeClass::Committed)
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(
        (photo(&bob, &b, Some(&ba)), tag(&bob, &b, &ba)),
        (None, None)
    );
    assert_eq!(photo(&alice, &a, None), None);
}

#[test]
fn only_small_known_pictures_are_taken() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let too_big = {
        let mut b = b"RIFF\0\0\0\0WEBPVP8 ".to_vec();
        b.resize(40_000, 0);
        b.iter().map(|x| format!("{x:02x}")).collect::<String>()
    };
    let rejected = Some(OutcomeClass::Rejected {
        reason: RejectReason::Invalid,
    });
    assert_eq!(set_photo(&mut alice, &a, "big", Some(too_big)), rejected);
    alice.dispatch(
        &a,
        "gif",
        IntentBody::SetProfilePhoto {
            media_type: Some("image/gif".into()),
            data: Some(webp(1)),
        },
    );
    assert_eq!(alice.outcome(&a, "gif"), rejected);
    alice.dispatch(
        &a,
        "half",
        IntentBody::SetProfilePhoto {
            media_type: None,
            data: Some(webp(1)),
        },
    );
    assert_eq!(alice.outcome(&a, "half"), rejected);
    assert_eq!(photo(&alice, &a, None), None);
}

/// Alice links `phone` as a second device of her account while `carol` is already her contact.
fn link_phone(
    alice: &mut Runtime,
    a: &ProfileExecutionContext,
    carol: &mut Runtime,
    c: &ProfileExecutionContext,
    phone: &mut Runtime,
    n: &ProfileExecutionContext,
) {
    alice.dispatch(a, "offer", IntentBody::OfferDeviceLink);
    alice.flush_net(a);
    let link = alice
        .query::<Option<LinkOfferView>>(Query::GetLinkOffer {
            ctx: a.clone(),
            operation_id: "offer".into(),
        })
        .unwrap()
        .link;
    phone.dispatch(
        n,
        "ask",
        IntentBody::RequestDeviceLink {
            link,
            admission_hash: None,
        },
    );
    settle_all(&mut [(&mut *alice, a), (&mut *carol, c), (&mut *phone, n)]);
    let devices: DevicesView = alice.query(Query::GetDevices { ctx: a.clone() });
    let request_id = devices.link_requests[0].request_id.clone();
    let confirmation = common::confirmation(alice, a, "ApproveDeviceLink", &request_id);
    alice.dispatch(
        a,
        "ok",
        IntentBody::ApproveDeviceLink {
            request_id,
            confirmation,
        },
    );
    for _ in 0..3 {
        settle_all(&mut [(&mut *alice, a), (&mut *carol, c), (&mut *phone, n)]);
    }
}

#[test]
fn own_devices_keep_one_photo_and_a_new_device_of_either_side_gets_it() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice-own", &net);
    let mut carol = Runtime::new("carol-own", &net);
    let mut phone = Runtime::new("phone-own", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let c = common::create_profile(&mut carol, "p-c", "Carol");
    let n = phone.open("p-n");
    let (ac, ca) = connect(&mut alice, &a, &mut carol, &c, "ac");
    set_photo(&mut alice, &a, "a1", Some(webp(1)));
    set_photo(&mut carol, &c, "c1", Some(webp(9)));
    settle_all(&mut [(&mut alice, &a), (&mut carol, &c)]);
    let carols = photo(&carol, &c, None).unwrap();

    link_phone(&mut alice, &a, &mut carol, &c, &mut phone, &n);
    // The new device has both: her own photo from her other device, and Carol's from Carol (a contact's newly linked
    // device gets the photo).
    let on_phone = ids(&phone, &n)[0].clone();
    assert_eq!(photo(&phone, &n, None), photo(&alice, &a, None));
    assert_eq!(photo(&phone, &n, Some(&on_phone)), Some(carols));
    assert_eq!(
        photo(&alice, &a, Some(&ac)),
        photo(&carol, &c, None),
        "unchanged"
    );

    let settle = |alice: &mut Runtime, carol: &mut Runtime, phone: &mut Runtime| {
        for _ in 0..3 {
            settle_all(&mut [(&mut *alice, &a), (&mut *carol, &c), (&mut *phone, &n)]);
        }
    };
    // A change on the phone reaches the other device and the contact.
    set_photo(&mut phone, &n, "p1", Some(webp(2)));
    settle(&mut alice, &mut carol, &mut phone);
    assert_eq!(photo(&alice, &a, None), photo(&phone, &n, None));
    assert_eq!(photo(&carol, &c, Some(&ca)), photo(&phone, &n, None));
    // And a removal on the other device.
    set_photo(&mut alice, &a, "a2", None);
    settle(&mut alice, &mut carol, &mut phone);
    assert_eq!(photo(&phone, &n, None), None);
    assert_eq!(photo(&carol, &c, Some(&ca)), None);

    // Two changes made apart get the same seq: both devices end with the same one, and so does the contact.
    set_photo(&mut alice, &a, "a3", Some(webp(3)));
    set_photo(&mut phone, &n, "p3", Some(webp(4)));
    settle(&mut alice, &mut carol, &mut phone);
    let one = photo(&alice, &a, None).expect("a photo");
    assert_eq!(photo(&phone, &n, None).as_ref(), Some(&one));
    assert_eq!(photo(&carol, &c, Some(&ca)).as_ref(), Some(&one));

    // Carol's later change reaches Alice's newly linked device as well as her first one.
    set_photo(&mut carol, &c, "c2", Some(webp(5)));
    settle(&mut alice, &mut carol, &mut phone);
    assert_eq!(photo(&phone, &n, Some(&on_phone)), photo(&carol, &c, None));
}
