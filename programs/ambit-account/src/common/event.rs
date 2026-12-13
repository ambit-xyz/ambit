use anchor_lang::prelude::*;

use crate::states::RuleSigner;

#[event]
pub struct AccountCreated {
    pub account: Pubkey,
    pub vault: Pubkey,
    pub owner: RuleSigner,
}

#[event]
pub struct RuleAdded {
    pub account: Pubkey,
    pub rule_id: u32,
    pub mandate_hash: Option<[u8; 32]>,
}

#[event]
pub struct RuleRemoved {
    pub account: Pubkey,
    pub rule_id: u32,
}

#[event]
pub struct Transferred {
    pub account: Pubkey,
    pub rule_id: u32,
    pub mint: Pubkey,
    pub to_owner: Pubkey,
    pub amount: u64,
}
