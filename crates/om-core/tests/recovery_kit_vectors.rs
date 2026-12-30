// SPDX-License-Identifier: MPL-2.0
//! Core against the independent Python encoder for recovery kit delivery (ADR-0451):
//! verification/vectors/recovery-kit-delivery-v1.json.

use om_core::crypto::{cbor, unhex};
use om_core::recovery::{RecoveryPolicy, RecoveryRoot};
use om_core::recovery_record::{
    KitTransfer, MAX_KIT_BYTES, RecoveryKit, admit_delivered_kit, kit_ack_binding,
    kit_transfer_digest,
};
use serde_json::Value;

fn vectors() -> Value {
    serde_json::from_str(include_str!(
        "../../../verification/vectors/recovery-kit-delivery-v1.json"
    ))
    .unwrap()
}

fn bytes(v: &Value, key: &str) -> Vec<u8> {
    unhex(v[key].as_str().unwrap()).unwrap()
}

fn array<const N: usize>(v: &Value, key: &str) -> [u8; N] {
    bytes(v, key).try_into().unwrap()
}

#[test]
fn core_builds_and_admits_the_same_bytes() {
    let v = vectors();
    let (root, account) = (array::<32>(&v, "root"), array::<32>(&v, "account_id"));
    let epoch = v["epoch"].as_u64().unwrap();
    let policy =
        RecoveryPolicy::default_for(RecoveryRoot::from_bytes(root).auth_public_key(epoch), epoch);
    assert_eq!(policy.body(), bytes(&v, "policy"));
    let mut kit = RecoveryKit::make(
        &root,
        array(&v, "scope"),
        "home.example",
        None,
        epoch,
        array(&v, "inbox_cap"),
        None,
    );
    kit.certify(&root, &account, &policy, [8; 32]);
    let encoded = kit.to_bytes();
    assert_eq!(encoded, bytes(&v, "kit"));
    assert!(admit_delivered_kit(&account, &policy, &encoded).is_ok());

    let digest = kit_transfer_digest(&account, epoch, &policy.hash(), &encoded);
    assert_eq!(digest.to_vec(), bytes(&v, "digest"));
    let transfer = KitTransfer {
        transfer_id: array(&v, "transfer_id"),
        account_id: account,
        from: array(&v, "source"),
        to: array(&v, "target"),
        epoch,
        commitment: policy.hash(),
        digest,
    };
    let send = transfer.send_message(&encoded, &policy.body());
    assert_eq!(send, bytes(&v, "send"));
    assert_eq!(
        KitTransfer::from_message(&cbor::decode(&send).unwrap()),
        Some(transfer)
    );
    assert_eq!(transfer.ack_message(), bytes(&v, "ack"));
    assert_eq!(
        kit_ack_binding(
            &account,
            &transfer.from,
            &transfer.to,
            epoch,
            &digest,
            &transfer.transfer_id
        ),
        bytes(&v, "ack_binding")
    );

    // A 253-character Beacon name does not fit the old kit bound, and still fits the certified one.
    let long = bytes(&v, "long_host_kit");
    assert!(long.len() > MAX_KIT_BYTES);
    assert!(admit_delivered_kit(&account, &policy, &long).is_ok());
}

#[test]
fn a_kit_the_policy_did_not_sign_for_is_refused() {
    let v = vectors();
    let account = array::<32>(&v, "account_id");
    let policy = RecoveryPolicy::from_body(&bytes(&v, "policy")).unwrap();
    let refused = v["refused"].as_object().unwrap();
    assert_eq!(refused.len(), 9);
    for (name, kit) in refused {
        let kit = unhex(kit.as_str().unwrap()).unwrap();
        assert!(
            admit_delivered_kit(&account, &policy, &kit).is_err(),
            "{name}"
        );
    }
    assert!(admit_delivered_kit(&[0x12; 32], &policy, &bytes(&v, "kit")).is_err());
    assert!(RecoveryKit::from_bytes(&vec![0; 8193]).is_err());
}
