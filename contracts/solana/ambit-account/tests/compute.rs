mod common;

use ambit_account::{common::*, states::*};
use anchor_lang::prelude::Pubkey;
use common::{passkey::*, *};

/// Default compute budget of one instruction. A payment must fit without a budget request.
const DEFAULT_COMPUTE_UNITS: u64 = 200_000;

/// The most expensive payment a rule allows: the payee is last in a full list and the history
/// has one free slot.
#[test]
fn the_worst_case_payment_fits_the_default_compute_budget() {
    let mut world = World::new();
    let mut args = world.mandate();
    for policy in &mut args.policies {
        match policy {
            PolicyConfig::Payees(payees) => {
                payees.payees = (1..MAX_PAYEES).map(|_| Pubkey::new_unique()).collect();
                payees.payees.push(world.payee);
            }
            PolicyConfig::SpendingLimit(limit) => limit.limit = u64::MAX,
        }
    }
    let rule = world.add_rule(args).unwrap();

    let mut first = 0;
    let mut last = 0;
    for payment in 0..MAX_HISTORY {
        let units = world
            .pay(rule, world.payee_tokens, 1)
            .unwrap()
            .compute_units_consumed;
        if payment == 0 {
            first = units;
        }
        last = units;
    }

    let rule_size = world.svm.get_account(&rule).unwrap().data.len();
    let rent = world.svm.minimum_balance_for_rent_exemption(rule_size);
    println!("empty history: {first} CU, full history: {last} CU");
    println!("rule account: {rule_size} bytes, {rent} lamports rent");

    assert!(last < DEFAULT_COMPUTE_UNITS);
}

#[test]
fn a_passkey_approval_fits_the_default_compute_budget() {
    let mut world = World::new();
    let passkey = Passkey::new(1);
    let owner_rule = world.add_passkey_owner(&passkey);
    let amount = 40 * USDC;
    let action = transfer_action(&world.mint, &world.payee_tokens, amount);
    let approval = world.approval(&passkey, &owner_rule, action);

    let units = world
        .transfer_approved(owner_rule, world.payee_tokens, amount, approval)
        .unwrap()
        .compute_units_consumed;

    println!("passkey withdrawal: {units} CU");
    assert!(units < DEFAULT_COMPUTE_UNITS);
}
