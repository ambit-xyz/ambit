mod common;

use ambit_account::{common::*, states::*};
use anchor_lang::{prelude::Pubkey, solana_program::instruction::Instruction};
use common::*;
use solana_signer::Signer as _;

const ACCOUNT_NOT_SIGNER: u32 = 3010;

fn transfer(accounts: ambit_account::accounts::Transfer, amount: u64) -> Instruction {
    instruction(
        accounts,
        ambit_account::instruction::Transfer {
            amount,
            assertion: None,
        },
    )
}

#[test]
fn the_agent_and_the_ambit_signer_pay_together() {
    let mut world = World::new();
    let rule = world.add_mandate();

    world.pay(rule, world.payee_tokens, 4 * USDC).unwrap();

    assert_eq!(world.balance(&world.payee_tokens), 4 * USDC);
}

#[test]
fn the_agent_alone_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let agent = world.agent.insecure_clone();

    let accounts = world.transfer_accounts(&agent, rule, world.payee_tokens);
    let refused = world.transfer_as(&agent, accounts, USDC);

    assert_refused(refused, AmbitError::AmbitSignerMissing);
    assert_eq!(world.balance(&world.payee_tokens), 0);
    assert!(spending_history(&world.rule(&rule)).is_empty());
}

#[test]
fn the_ambit_signer_alone_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let ambit_signer = world.ambit_signer.insecure_clone();

    let accounts = world.payment_accounts(&ambit_signer, rule, world.payee_tokens);
    let refused = world.send(transfer(accounts, USDC), &[&ambit_signer]);

    assert_refused(refused, AmbitError::NoSigner);
    assert_eq!(world.balance(&world.payee_tokens), 0);
}

#[test]
fn another_key_in_place_of_the_ambit_signer_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let agent = world.agent.insecure_clone();
    let owner = world.owner.insecure_clone();
    let stranger = world.funded_keypair();

    for not_ambit in [stranger, owner] {
        let mut accounts = world.transfer_accounts(&agent, rule, world.payee_tokens);
        accounts.ambit_signer = Some(not_ambit.pubkey());
        let refused = world.send(transfer(accounts, USDC), &[&agent, &not_ambit]);
        assert_refused(refused, AmbitError::AmbitSignerMissing);
    }

    let mut twice = world.transfer_accounts(&agent, rule, world.payee_tokens);
    twice.ambit_signer = Some(agent.pubkey());
    let refused = world.send(transfer(twice, USDC), &[&agent]);
    assert_refused(refused, AmbitError::AmbitSignerMissing);
}

#[test]
fn the_ambit_signer_named_without_its_signature_is_refused() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let agent = world.agent.insecure_clone();

    let accounts = world.payment_accounts(&agent, rule, world.payee_tokens);
    let mut unsigned = transfer(accounts, USDC);
    let named = unsigned
        .accounts
        .iter_mut()
        .find(|account| account.pubkey == AMBIT_SIGNER)
        .unwrap();
    named.is_signer = false;

    assert_error_code(world.send(unsigned, &[&agent]), ACCOUNT_NOT_SIGNER);
}

#[test]
fn the_policies_apply_to_a_payment_the_ambit_signer_signed() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let mint = world.mint;
    let unlisted_tokens = world.token_account(&Pubkey::new_unique(), &mint);

    let unlisted = world.pay(rule, unlisted_tokens, USDC);
    assert_refused(unlisted, AmbitError::PayeeNotAllowed);

    let above_cap = world.pay(rule, world.payee_tokens, MAX_PER_PAYMENT + 1);
    assert_refused(above_cap, AmbitError::AmountAboveCap);

    for _ in 0..2 {
        world
            .pay(rule, world.payee_tokens, MAX_PER_PAYMENT)
            .unwrap();
    }
    let above_period = world.pay(rule, world.payee_tokens, MAX_PER_PAYMENT);
    assert_refused(above_period, AmbitError::PeriodCapReached);

    assert_eq!(world.balance(&world.payee_tokens), 2 * MAX_PER_PAYMENT);
}

#[test]
fn the_owner_alone_empties_the_vault_and_removes_a_mandate_rule() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let owner = world.owner.insecure_clone();
    let mint = world.mint;
    let anyone_tokens = world.token_account(&Pubkey::new_unique(), &mint);

    let accounts = world.transfer_accounts(&owner, world.owner_rule, anyone_tokens);
    world
        .send(transfer(accounts, VAULT_FUNDING), &[&owner])
        .unwrap();
    world.remove_rule(rule).unwrap();

    assert_eq!(world.balance(&world.vault_tokens), 0);
    assert_eq!(world.balance(&anyone_tokens), VAULT_FUNDING);
    assert!(!world.exists(&rule));
}

#[test]
fn the_ambit_signer_cannot_use_the_owner_rule() {
    let mut world = World::new();
    let rule = world.add_mandate();
    let ambit_signer = world.ambit_signer.insecure_clone();
    let mint = world.mint;
    let ambit_tokens = world.token_account(&AMBIT_SIGNER, &mint);

    let accounts = world.payment_accounts(&ambit_signer, world.owner_rule, ambit_tokens);
    let withdrawal = world.send(transfer(accounts, USDC), &[&ambit_signer]);
    assert_refused(withdrawal, AmbitError::NoSigner);

    let removal = world.remove_rule_as(&ambit_signer, world.owner_rule, rule);
    assert_refused(removal, AmbitError::NoSigner);
    assert!(world.exists(&rule));
}

#[test]
fn the_ambit_signer_cannot_be_a_signer_of_a_rule() {
    let mut world = World::new();
    let ambit = RuleSigner::Ed25519(AMBIT_SIGNER);
    let ambit_signer = world.ambit_signer.insecure_clone();

    let mut mandate = world.mandate();
    mandate.signers.push(ambit);
    assert_refused(world.add_rule(mandate), AmbitError::InvalidSigners);

    let owner_rule = world.default_rule(&AMBIT_SIGNER);
    assert_refused(world.add_rule(owner_rule), AmbitError::InvalidSigners);

    let account = world.create_account(&ambit_signer, [2; 32]);
    assert_refused(account, AmbitError::InvalidSigners);
}
