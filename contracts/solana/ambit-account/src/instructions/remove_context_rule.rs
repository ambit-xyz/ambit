use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;

use crate::{common::*, states::*, utils::webauthn::WebAuthnAssertion};

#[derive(Accounts)]
pub struct RemoveContextRule<'info> {
    pub authority: Option<Signer<'info>>,

    #[account(mut)]
    pub smart_account: Account<'info, SmartAccount>,

    #[account(mut, has_one = smart_account @ AmbitError::RuleNotFound)]
    pub owner_rule: Account<'info, ContextRule>,

    /// `dup`: an owner may remove the very rule that authorizes the removal.
    #[account(
        mut,
        dup,
        close = rent_receiver,
        has_one = smart_account @ AmbitError::RuleNotFound
    )]
    pub rule: Account<'info, ContextRule>,

    /// CHECK: any account the owner names to take back the rule's rent.
    #[account(mut)]
    pub rent_receiver: UncheckedAccount<'info>,

    /// CHECK: the instructions sysvar, by address. Needed for a passkey approval only.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: Option<UncheckedAccount<'info>>,
}

impl RemoveContextRule<'_> {
    pub fn remove_context_rule(&mut self, assertion: Option<WebAuthnAssertion>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let authorization = Authorization::new(
            self.authority.as_ref(),
            self.instructions.as_ref(),
            assertion.as_ref(),
        )?;
        let action = self.action();
        let owner_rule = self.owner_rule.key();
        self.owner_rule
            .authorize_owner(&owner_rule, &authorization, &action, now)?;

        if self.rule.is_default() {
            self.smart_account.default_rule_removed()?;
        }

        emit!(RuleRemoved {
            account: self.smart_account.key(),
            rule_id: self.rule.id,
        });
        Ok(())
    }

    /// A passkey approves removing this rule and who takes its rent.
    fn action(&self) -> [u8; 32] {
        hashv(&[
            b"remove_context_rule",
            self.rule.key().as_ref(),
            self.rent_receiver.key.as_ref(),
        ])
        .to_bytes()
    }
}
