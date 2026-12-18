mod common;

use ambit_account::{common::*, states::*};
use anchor_lang::prelude::Pubkey;
use common::{passkey::*, *};
use solana_signer::Signer as _;

const AMOUNT: u64 = 40 * USDC;

/// The world's account with a passkey as a second owner.
fn passkey_owner() -> (World, Passkey, Pubkey) {
    let mut world = World::new();
    let passkey = Passkey::new(1);
    let owner_rule = world.add_passkey_owner(&passkey);
    (world, passkey, owner_rule)
}

fn withdrawal(world: &World, amount: u64) -> [u8; 32] {
    transfer_action(&world.mint, &world.payee_tokens, amount)
}

#[test]
fn a_passkey_owner_adds_a_mandate_rule() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let args = world.mandate();
    let action = add_rule_action(&world.next_rule(), &args);
    let approval = world.approval(&passkey, &owner_rule, action);

    let rule = world.add_rule_approved(owner_rule, args, approval).unwrap();

    assert_eq!(world.rule(&rule).mandate_hash(), Some(MANDATE_HASH));
    assert_eq!(world.rule(&owner_rule).nonce, 1);
    assert!(world.pay(rule, world.payee_tokens, USDC).is_ok());
}

#[test]
fn a_passkey_owner_removes_a_rule_and_names_who_takes_the_rent() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let rule = world.add_mandate();
    let rent = world.svm.get_balance(&rule).unwrap();
    let receiver = Pubkey::new_unique();
    let action = remove_rule_action(&rule, &receiver);
    let approval = world.approval(&passkey, &owner_rule, action);

    world
        .remove_rule_approved(owner_rule, rule, receiver, approval)
        .unwrap();

    assert!(!world.exists(&rule));
    assert_eq!(world.svm.get_balance(&receiver), Some(rent));
}

#[test]
fn a_passkey_owner_withdraws() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let approval = world.approval(&passkey, &owner_rule, withdrawal(&world, AMOUNT));

    world
        .transfer_approved(owner_rule, world.payee_tokens, AMOUNT, approval)
        .unwrap();

    assert_eq!(world.balance(&world.payee_tokens), AMOUNT);
}

#[test]
fn a_passkey_owner_can_remove_its_own_rule() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let receiver = Pubkey::new_unique();
    let action = remove_rule_action(&owner_rule, &receiver);
    let approval = world.approval(&passkey, &owner_rule, action);

    world
        .remove_rule_approved(owner_rule, owner_rule, receiver, approval)
        .unwrap();

    assert!(!world.exists(&owner_rule));
    assert_eq!(world.smart_account().default_rule_count, 1);
}

#[test]
fn an_approval_passes_once() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let approval = world.approval(&passkey, &owner_rule, withdrawal(&world, AMOUNT));

    world
        .transfer_approved(owner_rule, world.payee_tokens, AMOUNT, approval.clone())
        .unwrap();
    let replay = world.transfer_approved(owner_rule, world.payee_tokens, AMOUNT, approval);

    assert_refused(replay, AmbitError::PasskeyChallengeMismatch);
    assert_eq!(world.balance(&world.payee_tokens), AMOUNT);
}

#[test]
fn an_approval_covers_one_amount_and_one_destination() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let elsewhere = world.token_account(&Pubkey::new_unique(), &world.mint.clone());
    let approval = world.approval(&passkey, &owner_rule, withdrawal(&world, AMOUNT));

    let more =
        world.transfer_approved(owner_rule, world.payee_tokens, AMOUNT + 1, approval.clone());
    assert_refused(more, AmbitError::PasskeyChallengeMismatch);

    let redirected = world.transfer_approved(owner_rule, elsewhere, AMOUNT, approval);
    assert_refused(redirected, AmbitError::PasskeyChallengeMismatch);
}

#[test]
fn an_approval_covers_one_rule_definition() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let approved = world.mandate();
    let action = add_rule_action(&world.next_rule(), &approved);
    let approval = world.approval(&passkey, &owner_rule, action);

    let mut wider = world.mandate();
    wider
        .signers
        .push(RuleSigner::Ed25519(Pubkey::new_unique()));

    assert_refused(
        world.add_rule_approved(owner_rule, wider, approval),
        AmbitError::PasskeyChallengeMismatch,
    );
}

#[test]
fn an_approval_to_remove_a_rule_covers_the_rent_receiver() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let rule = world.add_mandate();
    let action = remove_rule_action(&rule, &Pubkey::new_unique());
    let approval = world.approval(&passkey, &owner_rule, action);

    let relayer = world.relayer.pubkey();
    assert_refused(
        world.remove_rule_approved(owner_rule, rule, relayer, approval),
        AmbitError::PasskeyChallengeMismatch,
    );
    assert!(world.exists(&rule));
}

#[test]
fn an_approval_given_under_one_rule_does_not_pass_under_another() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let second_rule = world.add_passkey_owner(&passkey);
    let approval = world.approval(&passkey, &second_rule, withdrawal(&world, AMOUNT));

    assert_refused(
        world.transfer_approved(owner_rule, world.payee_tokens, AMOUNT, approval),
        AmbitError::PasskeyChallengeMismatch,
    );
}

#[test]
fn a_passkey_that_is_not_on_the_rule_is_refused() {
    let (mut world, _, owner_rule) = passkey_owner();
    let stranger = Passkey::new(2);
    let approval = world.approval(&stranger, &owner_rule, withdrawal(&world, AMOUNT));

    assert_refused(
        world.transfer_approved(owner_rule, world.payee_tokens, AMOUNT, approval),
        AmbitError::NoSigner,
    );
}

#[test]
fn an_assertion_needs_its_verification_right_before_the_instruction() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let approval = world.approval(&passkey, &owner_rule, withdrawal(&world, AMOUNT));
    let relayer = world.relayer.insecure_clone();
    let transfer = instruction(
        ambit_account::accounts::Transfer {
            authority: None,
            instructions: Some(INSTRUCTIONS_SYSVAR_ID),
            ..world.transfer_accounts(&relayer, owner_rule, world.payee_tokens)
        },
        ambit_account::instruction::Transfer {
            amount: AMOUNT,
            assertion: Some(approval.assertion),
        },
    );

    let alone = world.relay(std::slice::from_ref(&transfer));
    assert_refused(alone, AmbitError::PasskeyNotVerified);

    let after = world.relay(&[transfer.clone(), approval.verification.clone()]);
    assert_refused(after, AmbitError::PasskeyNotVerified);

    let apart = world.relay(&[approval.verification, transfer.clone(), transfer]);
    assert_refused(apart, AmbitError::PasskeyNotVerified);
}

#[test]
fn a_verification_of_another_challenge_is_refused() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let approval = passkey.approve(&[9; 32]);

    assert_refused(
        world.transfer_approved(owner_rule, world.payee_tokens, AMOUNT, approval),
        AmbitError::PasskeyChallengeMismatch,
    );
}

#[test]
fn a_forged_signature_fails_the_whole_transaction() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let mut forged = world.approval(&Passkey::new(2), &owner_rule, withdrawal(&world, AMOUNT));
    let key = 16 + 64;
    forged.verification.data[key..key + 33].copy_from_slice(&passkey.public_key());

    let result = world.transfer_approved(owner_rule, world.payee_tokens, AMOUNT, forged);

    assert!(result.is_err());
    assert_eq!(world.balance(&world.payee_tokens), 0);
    assert_eq!(world.rule(&owner_rule).nonce, 0);
}

#[test]
fn an_assertion_needs_user_verification_and_the_get_ceremony() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let nonce = world.rule(&owner_rule).nonce;
    let challenge = challenge(&owner_rule, nonce, &withdrawal(&world, AMOUNT));

    let unverified = passkey.sign(
        &authenticator_data(USER_PRESENT),
        "webauthn.get",
        &challenge,
    );
    assert_refused(
        world.transfer_approved(owner_rule, world.payee_tokens, AMOUNT, unverified),
        AmbitError::InvalidPasskeyAssertion,
    );

    let user_verified = authenticator_data(USER_PRESENT | USER_VERIFIED);
    let registration = passkey.sign(&user_verified, "webauthn.create", &challenge);
    assert_refused(
        world.transfer_approved(owner_rule, world.payee_tokens, AMOUNT, registration),
        AmbitError::PasskeyChallengeMismatch,
    );
}

#[test]
fn a_passkey_on_a_mandate_rule_pays_inside_the_mandate_and_manages_nothing() {
    let (mut world, _, _) = passkey_owner();
    let passkey = Passkey::new(3);
    let mut args = world.mandate();
    args.signers = vec![passkey.signer()];
    let rule = world.add_rule(args).unwrap();

    let payment = transfer_action(&world.mint, &world.payee_tokens, USDC);
    let approval = world.approval(&passkey, &rule, payment);
    world
        .pay_approved(rule, world.payee_tokens, USDC, approval)
        .unwrap();

    let approval = world.approval(&passkey, &rule, payment);
    assert_refused(
        world.transfer_approved(rule, world.payee_tokens, USDC, approval),
        AmbitError::AmbitSignerMissing,
    );

    let above_cap = transfer_action(&world.mint, &world.payee_tokens, MAX_PER_PAYMENT + 1);
    let approval = world.approval(&passkey, &rule, above_cap);
    assert_refused(
        world.pay_approved(rule, world.payee_tokens, MAX_PER_PAYMENT + 1, approval),
        AmbitError::AmountAboveCap,
    );

    let owner_rule = world.default_rule(&Pubkey::new_unique());
    let action = add_rule_action(&world.next_rule(), &owner_rule);
    let approval = world.approval(&passkey, &rule, action);
    assert_refused(
        world.add_rule_approved(rule, owner_rule, approval),
        AmbitError::WrongContext,
    );
}

#[test]
fn a_refused_payment_does_not_use_up_the_approval() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let other_mint_tokens = {
        let mint = world.new_mint();
        world.token_account(&world.payee.clone(), &mint)
    };
    let approval = world.approval(&passkey, &owner_rule, withdrawal(&world, AMOUNT));

    let wrong_account =
        world.transfer_approved(owner_rule, other_mint_tokens, AMOUNT, approval.clone());
    assert!(wrong_account.is_err());
    assert_eq!(world.rule(&owner_rule).nonce, 0);

    assert!(world
        .transfer_approved(owner_rule, world.payee_tokens, AMOUNT, approval)
        .is_ok());
}

#[test]
fn an_instruction_with_no_signer_and_no_assertion_is_refused() {
    let (mut world, _, owner_rule) = passkey_owner();
    let relayer = world.relayer.insecure_clone();
    let transfer = instruction(
        ambit_account::accounts::Transfer {
            authority: None,
            ..world.transfer_accounts(&relayer, owner_rule, world.payee_tokens)
        },
        ambit_account::instruction::Transfer {
            amount: AMOUNT,
            assertion: None,
        },
    );

    assert_refused(world.relay(&[transfer]), AmbitError::NoSigner);
}

/// One transaction carries the rule, the verification and the client data, so a mandate
/// approved by a passkey holds fewer payees than the program allows. 13 is the most that fits
/// with this harness's client data. A longer origin lowers it.
#[test]
fn a_passkey_approved_mandate_with_13_payees_fits_a_packet() {
    let (mut world, passkey, owner_rule) = passkey_owner();
    let mut args = world.mandate();
    for policy in &mut args.policies {
        if let PolicyConfig::Payees(payees) = policy {
            payees.payees = (0..13).map(|_| Pubkey::new_unique()).collect();
        }
    }
    let action = add_rule_action(&world.next_rule(), &args);
    let approval = world.approval(&passkey, &owner_rule, action);

    assert!(world.add_rule_approved(owner_rule, args, approval).is_ok());
}
