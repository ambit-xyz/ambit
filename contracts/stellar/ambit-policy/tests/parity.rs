//! The pre-check parity table, `tests/fixtures/checks.json`, on the real stack: the stock account,
//! `ambit-policy` and the stock spending limit, with real signatures.
//!
//! Every row's payment must end with the contract error code the row gives in `chain`, or settle
//! when it is 0. The TypeScript pre-check runs the same rows and must give the same answer, so
//! the two cannot drift apart without one of the tests failing.

mod common;

extern crate std;

use std::{
    collections::HashMap,
    format,
    string::{String as StdString, ToString},
    vec::Vec as StdVec,
};

use common::*;
use serde_json::Value;
use soroban_sdk::{testutils::Address as _, Address};

const TABLE: &str = include_str!("../../../../tests/fixtures/checks.json");

/// The row's object `key` over the table's defaults for it.
fn with_defaults(table: &Value, row: &Value, key: &str) -> Value {
    let mut out = table["defaults"][key].clone();
    if let Some(fields) = row[key].as_object() {
        for (name, value) in fields {
            out[name] = value.clone();
        }
    }
    out
}

fn amount(v: &Value) -> i128 {
    v.as_str()
        .and_then(|s| s.parse().ok())
        .expect("an amount is a decimal string")
}

fn ledger(v: &Value) -> u32 {
    v.as_u64().expect("a ledger offset") as u32
}

/// The address a name stands for, the same one each time within a row.
fn address(w: &World, names: &mut HashMap<StdString, Address>, name: &str) -> Address {
    names
        .entry(name.to_string())
        .or_insert_with(|| Address::generate(&w.env))
        .clone()
}

/// Runs one row and returns the contract error code its payment ends with, 0 if it settles.
fn run(table: &Value, row: &Value) -> u32 {
    let start = ledger(&table["start"]);
    let m = with_defaults(table, row, "mandate");
    let p = with_defaults(table, row, "payment");

    let mut w = World::empty();
    assert_eq!(w.env.ledger().sequence(), start);
    let mut names = HashMap::new();
    names.insert("payee".to_string(), w.payee.clone());
    let payees: StdVec<Address> = m["payees"]
        .as_array()
        .expect("payees")
        .iter()
        .map(|n| address(&w, &mut names, n.as_str().expect("a payee name")))
        .collect();
    let mandate = Mandate {
        payees: payees.clone(),
        max_per_payment: amount(&m["maxPerPayment"]),
        period_cap: amount(&m["periodCap"]),
        period: ledger(&m["period"]),
        valid_until: m["validUntil"].as_u64().map(|end| start + end as u32),
    };
    let state = m["state"].as_str().expect("state");
    match state {
        "noLimit" => w.add_rule(&mandate),
        "active" | "revoked" => w.install(&mandate),
        other => panic!("unknown state {other}"),
    }

    for entry in row["history"]
        .as_array()
        .map(StdVec::as_slice)
        .unwrap_or(&[])
    {
        w.set_ledger(start + ledger(&entry["at"]));
        for _ in 0..entry["count"].as_u64().unwrap_or(1) {
            assert!(
                w.pay(&payees[0], amount(&entry["amount"])),
                "a payment of the history was refused"
            );
        }
    }
    if state == "revoked" {
        w.revoke();
    }

    w.set_ledger(start + ledger(&p["at"]));
    let to = address(&w, &mut names, p["to"].as_str().expect("to"));
    let token = match p["asset"].as_str() {
        Some("other") => w.other_token.clone(),
        _ => w.usdc.clone(),
    };
    let args = w.transfer_args(&to, amount(&p["amount"]));
    let before = w.balance(&token, &w.account);
    if w.call_token(&w.agent, &token, "transfer", args.clone()) {
        return 0;
    }
    assert_eq!(
        w.balance(&token, &w.account),
        before,
        "a refused payment moved funds"
    );
    w.refusal(&w.agent, &token, "transfer", args)
        .expect("the payment failed, but __check_auth accepts it")
}

#[test]
fn every_row_ends_on_the_chain_as_the_table_says() {
    let table: Value = serde_json::from_str(TABLE).expect("checks.json is JSON");
    // Rows the chain is never asked about, for example a payment on another network, are left
    // to the TypeScript test.
    let rows: StdVec<&Value> = table["rows"]
        .as_array()
        .expect("rows")
        .iter()
        .filter(|row| !row["chain"].is_null())
        .collect();
    // One environment per row, so the rows run side by side: a few of them make 815 payments.
    let results: StdVec<(StdString, u32, u32)> = std::thread::scope(|scope| {
        let handles: StdVec<_> = rows
            .iter()
            .map(|row| {
                let table = &table;
                std::thread::Builder::new()
                    .stack_size(32 * 1024 * 1024)
                    .spawn_scoped(scope, move || {
                        let name = row["name"].as_str().unwrap_or("?").to_string();
                        let expected = row["chain"].as_u64().expect("a code") as u32;
                        (name, expected, run(table, row))
                    })
                    .expect("thread")
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("a row panicked"))
            .collect()
    });
    let wrong: StdVec<StdString> = results
        .iter()
        .filter(|(_, expected, got)| expected != got)
        .map(|(name, expected, got)| format!("{name}: expected {expected}, got {got}"))
        .collect();
    assert!(wrong.is_empty(), "{wrong:#?}");
    assert_eq!(results.len(), rows.len());
}
