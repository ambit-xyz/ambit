use anchor_lang::prelude::*;

use crate::{common::*, states::*};

#[derive(Accounts)]
pub struct RemoveContextRule<'info> {
    pub authority: Signer<'info>,

    #[account(mut)]
    pub smart_account: Account<'info, SmartAccount>,

    #[account(has_one = smart_account @ AmbitError::RuleNotFound)]
    pub owner_rule: Account<'info, ContextRule>,

    #[account(
        mut,
        close = rent_receiver,
        has_one = smart_account @ AmbitError::RuleNotFound
    )]
    pub rule: Account<'info, ContextRule>,

    /// CHECK: any account the owner names to take back the rule's rent.
    #[account(mut)]
    pub rent_receiver: UncheckedAccount<'info>,
}

impl RemoveContextRule<'_> {
    pub fn remove_context_rule(&mut self) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        self.owner_rule.require_owner(self.authority.key, now)?;

        if self.rule.is_default() {
            self.smart_account.default_rule_removed()?;
        }

        emit!(RuleRemoved {
            account: self.smart_account.key(),
            rule_id: self.rule.id,
        });
        Ok(())
    }
}
