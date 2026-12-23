// SPDX-License-Identifier: Apache-2.0
//! Offline evidence for ADR-0230 `RK2-02` and `RK2-04`. These tests have no product entry points.

mod chain;
mod floors;
mod separation;

use super::*;

fn vector(id: &str) -> Value {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../../vectors/recovery-extension-v5.json"
    ))
    .unwrap();
    assert!(vectors[id].is_object(), "missing {id}");
    vectors[id].clone()
}
