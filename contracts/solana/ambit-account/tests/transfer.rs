mod common;

use ambit_account::{common::*, states::*};
use anchor_lang::prelude::Pubkey;
use common::*;
use solana_signer::Signer as _;

const CONSTRAINT_SEEDS: u32 = 2006;
const CONSTRAINT_TOKEN_OWNER: u32 = 2015;

#[test]
fn the_agent_pays_a_listed_payee() {
    let mut world = World::new();
    let rule = world.add_mandate();

    world.pay(rule, world.payee_tokens, 4 * USDC).unwrap();

    assert_eq!(world.balance(&world.payee_tokens), 4 * USDC);
    assert_eq!(world.balance(&world.vault_tokens), VAULT_FUNDING - 4 * USDC);
    assert_eq!(
        spending_history(&world.rule(&rule)),
        [Spend {
            at: START,
            amount: 4 * USDC
        }]
    );
}

#[test]
fn a_refusal_moves_no_funds_and_records_nothing() {
    let mut world = World::new();
    let rule = world.add_mandate();

    let refused = world.pay(rule, world.payee_tokens, MAX_PER_PAYMENT + 1);

    assert_refused(refused, AmbitError::AmountAboveCap);
    assert_eq!(world.balance(&world.payee_tokens), 0);
    assert_eq!(world.balance(&world.vault_tokens), VAULT_FUNDING);
    assert!(spending_history(&world.rule(&rule)).is_empty());
}

#[test]
fn a_rule_of_another_account_is_refused() {
    let mut world = World::new();
    world.add_mandate();
    let agent = world.agent.insecure_clone();

    let other_account = world.create_account(&agent, [2; 32]).unwrap();
    let agent_owned_rule = rule_address(&other_account, ContextRule::OWNER_RULE_ID);

    let refused = world.pay(agent_owned_rule, world.payee_tokens, USDC);
    assert_refused(refused, AmbitError::RuleNotFound);
}

#[test]
fn an_account_that_is_not_a_rule_is_refused() {
    let mut world = World::new();
    world.add_mandate();

    for not_a_rule in [world.account, world.vault_tokens, Pubkey::new_unique()] {
        let refused = world.pay(not_a_rule, world.payee_tokens, USDC);
        assert_refused(refused, AmbitError::RuleNotFound);
    }
}

#[test]
fn a_removed_rule_no_longer_pays() {
    let mut world = World::new();
    let rule = world.add_mandate();
    world.pay(rule, world.payee_tokens, USDC).unwrap();

    world.remove_rule(rule).unwrap();

    let refused = world.pay(rule, world.payee_tokens, USDC);
    assert_refused(refused, AmbitError::RuleNotFound);
    assert_eq!(world.balance(&world.payee_tokens), USDC);
}

#[test]
fn a_rule_pays_until_its_end_and_not_after() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let end = world.mandate().valid_until.unwrap();

    world.set_time(end);
    world.pay(rule, world.payee_tokens, USDC).unwrap();

    world.set_time(end + 1);
    let refused = world.pay(rule, world.payee_tokens, USDC);
    assert_refused(refused, AmbitError::RuleExpired);
}

#[test]
fn a_key_that_is_not_on_the_rule_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let stranger = world.funded_keypair();
    let owner = world.owner.insecure_clone();

    for not_on_the_rule in [stranger, owner] {
        let accounts = world.transfer_accounts(&not_on_the_rule, rule, world.payee_tokens);
        let refused = world.transfer_as(&not_on_the_rule, accounts, USDC);
        assert_refused(refused, AmbitError::NoSigner);
    }
}

#[test]
fn a_mint_other_than_the_rules_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let other_mint = world.new_mint();
    let vault = world.vault;
    let payee = world.payee;
    let vault_other_tokens = world.token_account(&vault, &other_mint);
    let payee_other_tokens = world.token_account(&payee, &other_mint);
    world.mint_to(&other_mint, &vault_other_tokens, 100 * USDC);

    let agent = world.agent.insecure_clone();
    let mut accounts = world.transfer_accounts(&agent, rule, payee_other_tokens);
    accounts.mint = other_mint;
    accounts.source = vault_other_tokens;

    let refused = world.transfer_as(&agent, accounts, USDC);
    assert_refused(refused, AmbitError::WrongContext);
    assert_eq!(world.balance(&vault_other_tokens), 100 * USDC);
}

#[test]
fn a_destination_not_owned_by_a_payee_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let agent = world.agent.pubkey();
    let mint = world.mint;
    let unlisted_tokens = world.token_account(&Pubkey::new_unique(), &mint);
    let agent_tokens = world.token_account(&agent, &mint);

    for destination in [unlisted_tokens, agent_tokens] {
        let refused = world.pay(rule, destination, USDC);
        assert_refused(refused, AmbitError::PayeeNotAllowed);
        assert_eq!(world.balance(&destination), 0);
    }
}

#[test]
fn a_payee_account_of_another_mint_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let other_mint = world.new_mint();
    let payee = world.payee;
    let payee_other_tokens = world.token_account(&payee, &other_mint);

    let refused = world.pay(rule, payee_other_tokens, USDC);
    assert_refused(refused, AmbitError::PayeeNotAllowed);
}

#[test]
fn the_cap_per_payment_is_inclusive() {
    let mut world = World::new();
    let rule = world.add_mandate();

    world
        .pay(rule, world.payee_tokens, MAX_PER_PAYMENT)
        .unwrap();

    let refused = world.pay(rule, world.payee_tokens, MAX_PER_PAYMENT + 1);
    assert_refused(refused, AmbitError::AmountAboveCap);
}

#[test]
fn a_zero_amount_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();

    let refused = world.pay(rule, world.payee_tokens, 0);
    assert_refused(refused, AmbitError::AmountNotPositive);
}

#[test]
fn a_vault_of_another_account_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let agent = world.agent.insecure_clone();
    let other_account = world.create_account(&agent, [2; 32]).unwrap();

    let mut accounts = world.transfer_accounts(&agent, rule, world.payee_tokens);
    accounts.vault = vault_address(&other_account);

    let refused = world.transfer_as(&agent, accounts, USDC);
    assert_error_code(refused, CONSTRAINT_SEEDS);
}

#[test]
fn a_source_the_vault_does_not_own_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let agent = world.agent.insecure_clone();
    let mint = world.mint;

    let other_account = world.create_account(&agent, [2; 32]).unwrap();
    let other_vault_tokens = world.token_account(&vault_address(&other_account), &mint);
    let agent_tokens = world.token_account(&agent.pubkey(), &mint);
    world.mint_to(&mint, &other_vault_tokens, 100 * USDC);
    world.mint_to(&mint, &agent_tokens, 100 * USDC);

    for source in [other_vault_tokens, agent_tokens] {
        let mut accounts = world.transfer_accounts(&agent, rule, world.payee_tokens);
        accounts.source = source;
        let refused = world.transfer_as(&agent, accounts, USDC);
        assert_error_code(refused, CONSTRAINT_TOKEN_OWNER);
    }
}

#[test]
fn the_owner_withdraws_any_mint_to_any_destination() {
    let mut world = World::new();
    let owner = world.owner.insecure_clone();
    let mint = world.mint;
    let anyone_tokens = world.token_account(&Pubkey::new_unique(), &mint);

    let accounts = world.transfer_accounts(&owner, world.owner_rule, anyone_tokens);
    world.transfer_as(&owner, accounts, 400 * USDC).unwrap();
    assert_eq!(world.balance(&anyone_tokens), 400 * USDC);

    let other_mint = world.new_mint();
    let vault = world.vault;
    let vault_other_tokens = world.token_account(&vault, &other_mint);
    let owner_other_tokens = world.token_account(&owner.pubkey(), &other_mint);
    world.mint_to(&other_mint, &vault_other_tokens, 7);

    let mut accounts = world.transfer_accounts(&owner, world.owner_rule, owner_other_tokens);
    accounts.mint = other_mint;
    accounts.source = vault_other_tokens;
    world.transfer_as(&owner, accounts, 7).unwrap();
    assert_eq!(world.balance(&owner_other_tokens), 7);
}

#[test]
fn the_agent_cannot_withdraw_through_the_owner_rule() {
    let mut world = World::new();
    world.add_mandate();
    let agent = world.agent.insecure_clone();
    let mint = world.mint;
    let agent_tokens = world.token_account(&agent.pubkey(), &mint);

    let accounts = world.transfer_accounts(&agent, world.owner_rule, agent_tokens);
    let refused = world.transfer_as(&agent, accounts, USDC);

    assert_refused(refused, AmbitError::NoSigner);
    assert_eq!(world.balance(&agent_tokens), 0);
}

#[test]
fn a_rule_with_only_a_payee_list_has_no_period_cap() {
    let mut world = World::new();
    let mut args = world.mandate();
    args.policies.truncate(1);
    let rule = world.add_rule(args).unwrap();

    for _ in 0..5 {
        world
            .pay(rule, world.payee_tokens, MAX_PER_PAYMENT)
            .unwrap();
    }
    assert_eq!(world.balance(&world.payee_tokens), 5 * MAX_PER_PAYMENT);
}

#[test]
fn a_rule_with_only_a_period_cap_pays_anyone_up_to_the_cap() {
    let mut world = World::new();
    let mut args = world.mandate();
    args.policies.remove(0);
    let rule = world.add_rule(args).unwrap();
    let mint = world.mint;
    let anyone_tokens = world.token_account(&Pubkey::new_unique(), &mint);

    world.pay(rule, anyone_tokens, MAX_PER_PERIOD).unwrap();

    let refused = world.pay(rule, anyone_tokens, 1);
    assert_refused(refused, AmbitError::PeriodCapReached);
}
