use anchor_lang::prelude::*;

use crate::common::*;

#[account]
#[derive(InitSpace)]
pub struct SmartAccount {
    pub version: u8,
    pub account_id: [u8; 32],
    pub bump: u8,
    pub vault_bump: u8,
    pub next_rule_id: u32,
    pub default_rule_count: u8,
}

impl SmartAccount {
    pub const SEED: &'static [u8] = b"account";
    pub const VAULT_SEED: &'static [u8] = b"vault";
    pub const SPACE: usize = DISCRIMINATOR_SIZE + Self::INIT_SPACE;

    /// Rule IDs are never reused, so a removed rule cannot be confused with a later one.
    pub fn take_rule_id(&mut self) -> Result<u32> {
        let id = self.next_rule_id;
        self.next_rule_id = id.checked_add(1).ok_or(AmbitError::RuleLimitReached)?;
        Ok(id)
    }

    pub fn default_rule_added(&mut self) -> Result<()> {
        self.default_rule_count = self
            .default_rule_count
            .checked_add(1)
            .ok_or(AmbitError::RuleLimitReached)?;
        Ok(())
    }

    pub fn default_rule_removed(&mut self) -> Result<()> {
        require!(self.default_rule_count > 1, AmbitError::LastDefaultRule);
        self.default_rule_count -= 1;
        Ok(())
    }
}
