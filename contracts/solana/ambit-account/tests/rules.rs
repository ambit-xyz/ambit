mod common;

use ambit_account::{common::*, states::*};
use anchor_lang::prelude::Pubkey;
use common::*;
use solana_signer::Signer as _;

const ACCOUNT_NOT_INITIALIZED: u32 = 3012;

fn payees(policy: &mut PolicyConfig) -> &mut PayeesPolicy {
    match policy {
        PolicyConfig::Payees(payees) => payees,
        PolicyConfig::SpendingLimit(_) => panic!("not a payees policy"),
    }
}

fn spending_limit(policy: &mut PolicyConfig) -> &mut SpendingLimitConfig {
    match policy {
        PolicyConfig::SpendingLimit(limit) => limit,
        PolicyConfig::Payees(_) => panic!("not a spending limit policy"),
    }
}

#[test]
fn the_owner_adds_a_mandate_rule() {
    let mut world = World::new();
    let rule_address = world.add_mandate();

    let rule = world.rule(&rule_address);
    let expected = world.mandate();
    assert_eq!(rule.smart_account, world.account);
    assert_eq!(rule.id, 1);
    assert_eq!(rule.context, RuleContext::Token { mint: world.mint });
    assert_eq!(rule.name, expected.name);
    assert_eq!(rule.valid_until, expected.valid_until);
    assert_eq!(
        rule.signers,
        vec![RuleSigner::Ed25519(world.agent.pubkey())]
    );
    assert_eq!(rule.mandate_hash(), Some(MANDATE_HASH));
    assert!(spending_history(&rule).is_empty());

    let account = world.smart_account();
    assert_eq!(account.next_rule_id, 2);
    assert_eq!(account.default_rule_count, 1);
}

#[test]
fn policies_are_stored_payees_first() {
    let mut world = World::new();
    let mut args = world.mandate();
    args.policies.reverse();

    let rule = world.add_rule(args).unwrap();

    let stored = world.rule(&rule).policies;
    assert!(matches!(stored[0], Policy::Payees(_)));
    assert!(matches!(stored[1], Policy::SpendingLimit(_)));
}

#[test]
fn several_mandates_share_one_account() {
    let mut world = World::new();
    let first = world.add_mandate();
    let second = world.add_mandate();

    assert_ne!(first, second);
    assert_eq!(world.rule(&second).id, 2);
}

#[test]
fn a_rule_id_is_not_reused_after_removal() {
    let mut world = World::new();
    let first = world.add_mandate();
    world.remove_rule(first).unwrap();

    let second = world.add_mandate();

    assert_ne!(first, second);
    assert_eq!(world.rule(&second).id, 2);
}

#[test]
fn a_rule_takes_1_to_4_distinct_signers() {
    let mut world = World::new();
    let agent = RuleSigner::Ed25519(world.agent.pubkey());
    let signers = |count: usize| {
        (0..count)
            .map(|_| RuleSigner::Ed25519(Pubkey::new_unique()))
            .collect::<Vec<_>>()
    };

    for invalid in [vec![], signers(MAX_SIGNERS + 1), vec![agent, agent]] {
        let mut args = world.mandate();
        args.signers = invalid;
        assert_refused(world.add_rule(args), AmbitError::InvalidSigners);
    }

    let mut args = world.mandate();
    args.signers = signers(MAX_SIGNERS);
    assert!(world.add_rule(args).is_ok());
}

#[test]
fn a_rule_mixes_key_and_passkey_signers() {
    let mut world = World::new();
    let signers = vec![
        RuleSigner::Ed25519(world.agent.pubkey()),
        RuleSigner::Secp256r1([0x03; 33]),
    ];

    let mut args = world.mandate();
    args.signers = signers.clone();
    let rule = world.add_rule(args).unwrap();
    assert_eq!(world.rule(&rule).signers, signers);

    let mut args = world.mandate();
    args.signers = vec![RuleSigner::Secp256r1([0x04; 33])];
    assert_refused(world.add_rule(args), AmbitError::InvalidSigners);
}

#[test]
fn a_token_rule_needs_an_end_in_the_future() {
    let mut world = World::new();

    for invalid in [None, Some(START), Some(START - 1)] {
        let mut args = world.mandate();
        args.valid_until = invalid;
        assert_refused(world.add_rule(args), AmbitError::InvalidValidUntil);
    }
}

#[test]
fn a_token_rule_needs_one_or_two_policies_of_different_kinds() {
    let mut world = World::new();

    let mut none = world.mandate();
    none.policies.clear();
    assert_refused(world.add_rule(none), AmbitError::InvalidPolicies);

    let mut same_kind = world.mandate();
    same_kind.policies[1] = same_kind.policies[0].clone();
    assert_refused(world.add_rule(same_kind), AmbitError::InvalidPolicies);

    let mut payees_only = world.mandate();
    payees_only.policies.truncate(1);
    assert!(world.add_rule(payees_only).is_ok());
}

#[test]
fn a_payee_list_takes_1_to_20_distinct_payees() {
    let mut world = World::new();
    let unique = |count: usize| (0..count).map(|_| Pubkey::new_unique()).collect::<Vec<_>>();
    let payee = world.payee;

    for invalid in [vec![], unique(MAX_PAYEES + 1), vec![payee, payee]] {
        let mut args = world.mandate();
        payees(&mut args.policies[0]).payees = invalid;
        assert_refused(world.add_rule(args), AmbitError::InvalidPayees);
    }

    let mut args = world.mandate();
    payees(&mut args.policies[0]).payees = unique(MAX_PAYEES);
    assert!(world.add_rule(args).is_ok());
}

#[test]
fn caps_must_be_positive_and_consistent() {
    let mut world = World::new();

    let mut zero_per_payment = world.mandate();
    payees(&mut zero_per_payment.policies[0]).max_per_payment = 0;

    let mut zero_per_period = world.mandate();
    spending_limit(&mut zero_per_period.policies[1]).limit = 0;

    let mut zero_period = world.mandate();
    spending_limit(&mut zero_period.policies[1]).period_seconds = 0;

    let mut payment_above_period = world.mandate();
    payees(&mut payment_above_period.policies[0]).max_per_payment = MAX_PER_PERIOD + 1;

    for invalid in [
        zero_per_payment,
        zero_per_period,
        zero_period,
        payment_above_period,
    ] {
        assert_refused(world.add_rule(invalid), AmbitError::InvalidLimits);
    }

    let mut payment_equal_to_period = world.mandate();
    payees(&mut payment_equal_to_period.policies[0]).max_per_payment = MAX_PER_PERIOD;
    assert!(world.add_rule(payment_equal_to_period).is_ok());
}

#[test]
fn a_default_rule_takes_no_end_and_no_policy() {
    let mut world = World::new();
    let second_owner = world.funded_keypair().pubkey();
    let default_rule = |world: &World| world.default_rule(&second_owner);

    let mut with_end = default_rule(&world);
    with_end.valid_until = Some(START + 1);
    assert_refused(world.add_rule(with_end), AmbitError::InvalidValidUntil);

    let mut with_policy = default_rule(&world);
    with_policy.policies = world.mandate().policies;
    assert_refused(world.add_rule(with_policy), AmbitError::InvalidPolicies);

    assert!(world.add_rule(default_rule(&world)).is_ok());
    assert_eq!(world.smart_account().default_rule_count, 2);
}

#[test]
fn the_agent_cannot_add_a_rule() {
    let mut world = World::new();
    let mandate_rule = world.add_mandate();
    let agent = world.agent.insecure_clone();

    let through_the_owner_rule = world.add_rule_as(&agent, world.owner_rule, world.mandate());
    assert_refused(through_the_owner_rule, AmbitError::NoSigner);

    let through_its_own_rule = world.add_rule_as(&agent, mandate_rule, world.mandate());
    assert_refused(through_its_own_rule, AmbitError::WrongContext);

    assert_eq!(world.smart_account().next_rule_id, 2);
}

#[test]
fn the_agent_cannot_remove_a_rule() {
    let mut world = World::new();
    let mandate_rule = world.add_mandate();
    let agent = world.agent.insecure_clone();

    let through_the_owner_rule = world.remove_rule_as(&agent, world.owner_rule, mandate_rule);
    assert_refused(through_the_owner_rule, AmbitError::NoSigner);

    let through_its_own_rule = world.remove_rule_as(&agent, mandate_rule, mandate_rule);
    assert_refused(through_its_own_rule, AmbitError::WrongContext);

    assert!(world.exists(&mandate_rule));
}

#[test]
fn an_owner_of_another_account_cannot_manage_this_one() {
    let mut world = World::new();
    let mandate_rule = world.add_mandate();
    let outsider = world.funded_keypair();
    let outsider_account = world.create_account(&outsider, [2; 32]).unwrap();
    let outsider_rule = rule_address(&outsider_account, ContextRule::OWNER_RULE_ID);

    let added = world.add_rule_as(&outsider, outsider_rule, world.mandate());
    assert_refused(added, AmbitError::RuleNotFound);

    let removed = world.remove_rule_as(&outsider, outsider_rule, mandate_rule);
    assert_refused(removed, AmbitError::RuleNotFound);
}

#[test]
fn removing_a_rule_closes_it_and_returns_the_rent() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let owner = world.owner.pubkey();
    let rent = world.svm.get_balance(&rule).unwrap();
    let before = world.svm.get_balance(&owner).unwrap();

    let fee = world.remove_rule(rule).unwrap().fee;

    assert!(!world.exists(&rule));
    assert_eq!(world.svm.get_balance(&owner).unwrap(), before + rent - fee);
    assert_eq!(world.smart_account().default_rule_count, 1);
}

#[test]
fn a_removed_rule_cannot_be_removed_again() {
    let mut world = World::new();
    let rule = world.add_mandate();
    world.remove_rule(rule).unwrap();

    assert_error_code(world.remove_rule(rule), ACCOUNT_NOT_INITIALIZED);
}

#[test]
fn the_last_default_rule_cannot_be_removed() {
    let mut world = World::new();

    assert_refused(
        world.remove_rule(world.owner_rule),
        AmbitError::LastDefaultRule,
    );
    assert!(world.exists(&world.owner_rule));
}

#[test]
fn a_second_owner_can_replace_the_first() {
    let mut world = World::new();
    let second_owner = world.funded_keypair();
    let second_owner_rule = world
        .add_rule(world.default_rule(&second_owner.pubkey()))
        .unwrap();

    world
        .remove_rule_as(&second_owner, second_owner_rule, world.owner_rule)
        .unwrap();

    assert!(!world.exists(&world.owner_rule));
    assert_eq!(world.smart_account().default_rule_count, 1);
    assert_refused(
        world.remove_rule_as(&second_owner, second_owner_rule, second_owner_rule),
        AmbitError::LastDefaultRule,
    );
    assert!(world
        .add_rule_as(&second_owner, second_owner_rule, world.mandate())
        .is_ok());
}

#[test]
fn an_owner_can_remove_its_own_rule_while_another_remains() {
    let mut world = World::new();
    let second_owner = world.funded_keypair();
    world
        .add_rule(world.default_rule(&second_owner.pubkey()))
        .unwrap();

    world.remove_rule(world.owner_rule).unwrap();

    assert!(!world.exists(&world.owner_rule));
    assert_eq!(world.smart_account().default_rule_count, 1);
}
