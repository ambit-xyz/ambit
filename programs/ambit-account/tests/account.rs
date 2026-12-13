mod common;

use ambit_account::states::*;
use common::*;
use solana_signer::Signer as _;

#[test]
fn create_account_writes_the_account_and_its_owner_rule() {
    let world = World::new();

    let account = world.smart_account();
    assert_eq!(account.account_id, [1; 32]);
    assert_eq!(account.next_rule_id, 1);
    assert_eq!(account.default_rule_count, 1);

    let owner_rule = world.rule(&world.owner_rule);
    assert_eq!(owner_rule.smart_account, world.account);
    assert_eq!(owner_rule.id, ContextRule::OWNER_RULE_ID);
    assert_eq!(owner_rule.context, RuleContext::Default);
    assert_eq!(owner_rule.valid_until, None);
    assert_eq!(
        owner_rule.signers,
        vec![RuleSigner::Ed25519(world.owner.pubkey())]
    );
    assert!(owner_rule.policies.is_empty());
}

#[test]
fn an_account_id_cannot_be_created_twice() {
    let mut world = World::new();
    let intruder = world.funded_keypair();

    assert!(world.create_account(&intruder, [1; 32]).is_err());
    assert_eq!(
        world.rule(&world.owner_rule).signers,
        vec![RuleSigner::Ed25519(world.owner.pubkey())]
    );
}

#[test]
fn accounts_are_independent() {
    let mut world = World::new();
    let other_owner = world.funded_keypair();
    let other_account = world.create_account(&other_owner, [2; 32]).unwrap();

    assert_ne!(other_account, world.account);
    assert_ne!(vault_address(&other_account), world.vault);
    assert_eq!(world.smart_account().next_rule_id, 1);
}
