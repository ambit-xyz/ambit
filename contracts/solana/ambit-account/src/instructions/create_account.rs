use anchor_lang::prelude::*;

use crate::{common::*, states::*};

#[derive(Accounts)]
#[instruction(account_id: [u8; 32], owner_signer: RuleSigner)]
pub struct CreateAccount<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = SmartAccount::SPACE,
        seeds = [SmartAccount::SEED, account_id.as_ref()],
        bump
    )]
    pub smart_account: Account<'info, SmartAccount>,

    /// CHECK: PDA with no data. It is the authority of the account's token accounts.
    #[account(seeds = [SmartAccount::VAULT_SEED, smart_account.key().as_ref()], bump)]
    pub vault: UncheckedAccount<'info>,

    #[account(
        init,
        payer = payer,
        space = ContextRule::space(&[owner_signer], &[]),
        seeds = [
            ContextRule::SEED,
            smart_account.key().as_ref(),
            &ContextRule::OWNER_RULE_ID.to_le_bytes()
        ],
        bump
    )]
    pub owner_rule: Account<'info, ContextRule>,

    pub system_program: Program<'info, System>,
}

impl CreateAccount<'_> {
    pub fn create_account(
        &mut self,
        account_id: [u8; 32],
        owner_signer: RuleSigner,
        bumps: &CreateAccountBumps,
    ) -> Result<()> {
        owner_signer.validate()?;

        self.smart_account.set_inner(SmartAccount {
            version: ACCOUNT_VERSION,
            account_id,
            bump: bumps.smart_account,
            vault_bump: bumps.vault,
            next_rule_id: ContextRule::OWNER_RULE_ID,
            default_rule_count: 0,
        });
        let id = self.smart_account.take_rule_id()?;
        self.smart_account.default_rule_added()?;

        self.owner_rule.set_inner(ContextRule {
            smart_account: self.smart_account.key(),
            id,
            bump: bumps.owner_rule,
            context: RuleContext::Default,
            name: [0; 32],
            valid_until: None,
            nonce: 0,
            signers: vec![owner_signer],
            policies: Vec::new(),
        });

        emit!(AccountCreated {
            account: self.smart_account.key(),
            vault: self.vault.key(),
            owner: owner_signer,
        });
        Ok(())
    }
}
