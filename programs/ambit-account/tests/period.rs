mod common;

use ambit_account::{common::*, states::*};
use common::*;

fn period_of(policy: &mut PolicyConfig) -> &mut SpendingLimitConfig {
    match policy {
        PolicyConfig::SpendingLimit(limit) => limit,
        PolicyConfig::Payees(_) => panic!("not a spending limit policy"),
    }
}

#[test]
fn payments_up_to_the_period_cap_pass_and_the_next_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();

    for amount in [10 * USDC, 10 * USDC, 5 * USDC] {
        world.pay(rule, world.payee_tokens, amount).unwrap();
    }

    let refused = world.pay(rule, world.payee_tokens, 1);
    assert_refused(refused, AmbitError::PeriodCapReached);
    assert_eq!(world.balance(&world.payee_tokens), MAX_PER_PERIOD);
    assert_eq!(spending_history(&world.rule(&rule)).len(), 3);
}

#[test]
fn the_window_rolls_as_payments_age_out() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let day = i64::from(DAY);

    world.pay(rule, world.payee_tokens, 10 * USDC).unwrap();
    world.advance(day / 2);
    world.pay(rule, world.payee_tokens, 10 * USDC).unwrap();
    world.pay(rule, world.payee_tokens, 5 * USDC).unwrap();

    world.set_time(START + day - 1);
    let refused = world.pay(rule, world.payee_tokens, 1);
    assert_refused(refused, AmbitError::PeriodCapReached);

    world.set_time(START + day);
    world.pay(rule, world.payee_tokens, 10 * USDC).unwrap();
    let refused = world.pay(rule, world.payee_tokens, 1);
    assert_refused(refused, AmbitError::PeriodCapReached);

    let history = spending_history(&world.rule(&rule)).to_vec();
    assert_eq!(history.len(), 3);
    assert!(history.iter().all(|spend| spend.at > START));
}

#[test]
fn mandates_on_one_account_count_their_periods_separately() {
    let mut world = World::new();
    let first = world.add_mandate();
    let second = world.add_mandate();

    for amount in [10 * USDC, 10 * USDC, 5 * USDC] {
        world.pay(first, world.payee_tokens, amount).unwrap();
    }

    world.pay(second, world.payee_tokens, 10 * USDC).unwrap();
    assert_eq!(
        world.balance(&world.vault_tokens),
        VAULT_FUNDING - 35 * USDC
    );
}

#[test]
fn a_full_history_refuses_payments_until_one_ages_out() {
    let mut world = World::new();
    let mut args = world.mandate();
    period_of(&mut args.policies[1]).limit = u64::MAX;
    let rule = world.add_rule(args).unwrap();

    for _ in 0..MAX_HISTORY {
        world.pay(rule, world.payee_tokens, 1).unwrap();
        world.advance(1);
    }

    let refused = world.pay(rule, world.payee_tokens, 1);
    assert_refused(refused, AmbitError::PeriodHistoryFull);

    world.set_time(START + i64::from(DAY));
    world.pay(rule, world.payee_tokens, 1).unwrap();
    assert_eq!(spending_history(&world.rule(&rule)).len(), MAX_HISTORY);
}
