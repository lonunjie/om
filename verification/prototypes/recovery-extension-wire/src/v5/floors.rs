// SPDX-License-Identifier: Apache-2.0
//! `RK2-04`: restart, lineage, migration, capacity and retention of the durable record floors
//! (ADR-0225 section 3). A fixture model on the Core freshness rule; the product table is not reachable from here.

use super::*;
use om_core::recovery_record::{Freshness, RecordKeys, freshness};
use std::collections::BTreeMap;

const CAPACITY: usize = 16;
const RETENTION_DAYS: u64 = 400;

#[derive(Clone)]
struct Floor {
    account: String,
    generation: u64,
    digest: String,
    cancelled_days: Option<u64>,
}

/// The empty locator marks an older entry that knows only its scope.
type Table = BTreeMap<(String, String), Floor>;

fn text(value: &Value, field: &str) -> String {
    value[field].as_str().unwrap_or_default().into()
}

fn load(rows: &Value) -> Table {
    rows.as_array()
        .unwrap()
        .iter()
        .map(|row| {
            let floor = Floor {
                account: text(row, "account"),
                generation: row["generation"].as_u64().unwrap(),
                digest: text(row, "digest"),
                cancelled_days: row["cancelled_days"].as_u64(),
            };
            ((text(row, "scope"), text(row, "locator")), floor)
        })
        .collect()
}

fn store(table: &Table) -> Value {
    table
        .iter()
        .map(|((scope, locator), floor)| {
            json!({
                "scope": scope,
                "locator": (!locator.is_empty()).then_some(locator),
                "account": floor.account,
                "generation": floor.generation,
                "digest": floor.digest,
                "cancelled_days": floor.cancelled_days
            })
        })
        .collect()
}

fn accept(table: &mut Table, step: &Value) -> &'static str {
    if !step["checks_pass"].as_bool().unwrap() {
        return "refused";
    }
    let account = text(step, "account");
    let key = (text(step, "scope"), text(step, "locator"));
    let older_key = (key.0.clone(), String::new());
    let own = table.get(&key).cloned();
    if own.as_ref().is_some_and(|floor| floor.account != account) {
        return "conflict";
    }
    let older = table
        .get(&older_key)
        .filter(|floor| floor.account == account)
        .cloned();
    if own.is_none() && older.is_none() && table.len() >= CAPACITY {
        return "table_full";
    }
    let incoming = Floor {
        account,
        generation: step["generation"].as_u64().unwrap(),
        digest: text(step, "digest"),
        cancelled_days: None,
    };
    let held = match (own, older.clone()) {
        (Some(a), Some(b)) if b.generation > a.generation => Some(b),
        (Some(a), _) => Some(a),
        (None, b) => b,
    };
    // The step names the record by its content digest, so equality stands in for the plaintext comparison.
    let verdict = match &held {
        None => Freshness::Newer,
        Some(f) if f.generation == incoming.generation && f.digest != incoming.digest => {
            Freshness::Equivocation
        }
        Some(f) => {
            let same = sha256(&[b"same"]);
            freshness(Some((f.generation, same)), incoming.generation, b"same")
        }
    };
    let (keep, result) = match verdict {
        Freshness::Equivocation => return "conflict",
        Freshness::Stale => (held.unwrap(), "older_record"),
        Freshness::Newer | Freshness::Same => (incoming, "accepted"),
    };
    if older.is_some() {
        table.remove(&older_key);
    }
    table.insert(
        key,
        Floor {
            cancelled_days: None,
            ..keep
        },
    );
    result
}

fn apply(table: &mut Table, step: &Value) -> &'static str {
    let key = (text(step, "scope"), text(step, "locator"));
    match step["operation"].as_str().unwrap() {
        "record" => return accept(table, step),
        "restart" => {
            let stored = store(table).to_string();
            *table = load(&serde_json::from_str(&stored).unwrap());
        }
        "cancel" => table.get_mut(&key).unwrap().cancelled_days = Some(0),
        "days_pass" => {
            let days = step["days"].as_u64().unwrap();
            table.retain(|_, floor| {
                if let Some(elapsed) = &mut floor.cancelled_days {
                    *elapsed += days;
                }
                floor.cancelled_days.is_none_or(|n| n < RETENTION_DAYS)
            });
        }
        "forget" => assert!(table.remove(&key).unwrap().cancelled_days.is_some()),
        other => panic!("unknown operation {other}"),
    }
    "done"
}

#[test]
fn rk2_04_floors_survive_restart_migration_and_capacity() {
    let vector = &vector("RK2-04")["floors"];
    let scenarios = vector.as_object().unwrap();
    assert_eq!(scenarios.len(), 4);
    for (name, scenario) in scenarios {
        let mut table = load(&scenario["initial"]);
        for (at, step) in scenario["steps"].as_array().unwrap().iter().enumerate() {
            let result = apply(&mut table, step);
            assert_eq!(step["result"], result, "{name} step {at}");
            assert_eq!(step["entries"], table.len(), "{name} step {at}");
            assert!(table.len() <= CAPACITY);
        }
        assert_eq!(store(&table), scenario["final"], "{name}");
    }
    // The two real lineages are the locators of two different roots at one scope.
    let scope: [u8; 32] = std::array::from_fn(|i| 0xa0 + i as u8);
    let rows = scenarios["lineage_and_scope"]["final"].as_array().unwrap();
    for root in [ROOT, [0x99; 32]] {
        let locator = hex(&RecordKeys::derive(&root, &scope).locator);
        assert!(
            rows.iter()
                .any(|row| row["locator"] == locator && row["scope"] == hex(&scope))
        );
    }
}
