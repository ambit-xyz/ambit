use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};
use solana_sha256_hasher::hashv;

use crate::{common::*, states::*, utils::webauthn::WebAuthnAssertion};

#[derive(Accounts)]
pub struct Transfer<'info> {
    pub authority: Option<Signer<'info>>,

    /// Checked against `AMBIT_SIGNER` for a Token rule. Left out for a Default rule.
    pub ambit_signer: Option<Signer<'info>>,

    pub smart_account: Account<'info, SmartAccount>,

    /// CHECK: read and matched to the smart account by `ContextRule::load`.
    #[account(mut)]
    pub rule: UncheckedAccount<'info>,

    /// CHECK: PDA with no data. It signs for the vault's token accounts.
    #[account(
        seeds = [SmartAccount::VAULT_SEED, smart_account.key().as_ref()],
        bump = smart_account.vault_bump
    )]
    pub vault: UncheckedAccount<'info>,

    pub mint: Account<'info, Mint>,

    #[account(mut, token::mint = mint, token::authority = vault)]
    pub source: Account<'info, TokenAccount>,

    #[account(mut)]
    pub destination: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,

    /// CHECK: the instructions sysvar, by address. Needed for a passkey approval only.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: Option<UncheckedAccount<'info>>,
}

impl Transfer<'_> {
    pub fn transfer(&mut self, amount: u64, assertion: Option<WebAuthnAssertion>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let smart_account = self.smart_account.key();

        let mut rule = ContextRule::load(&self.rule, &smart_account)?;
        rule.require_active(now)?;
        let authorization = Authorization::new(
            self.authority.as_ref(),
            self.instructions.as_ref(),
            assertion.as_ref(),
        )?;
        rule.authorize(self.rule.key, &authorization, &self.action(amount))?;
        rule.require_ambit_signer(self.ambit_signer.as_ref().map(|signer| signer.key))?;
        rule.require_context(&self.mint.key())?;
        rule.enforce_policies(&Payment {
            mint: self.mint.key(),
            destination_mint: self.destination.mint,
            payee: self.destination.owner,
            amount,
            now,
        })?;
        rule.store(&self.rule)?;

        let vault_seeds: &[&[u8]] = &[
            SmartAccount::VAULT_SEED,
            smart_account.as_ref(),
            &[self.smart_account.vault_bump],
        ];
        token::transfer_checked(
            CpiContext::new_with_signer(
                self.token_program.key(),
                TransferChecked {
                    from: self.source.to_account_info(),
                    mint: self.mint.to_account_info(),
                    to: self.destination.to_account_info(),
                    authority: self.vault.to_account_info(),
                },
                &[vault_seeds],
            ),
            amount,
            self.mint.decimals,
        )?;

        emit!(Transferred {
            account: smart_account,
            rule_id: rule.id,
            mint: self.mint.key(),
            to_owner: self.destination.owner,
            amount,
        });
        Ok(())
    }

    /// A passkey approves this amount of this mint to this token account.
    fn action(&self, amount: u64) -> [u8; 32] {
        hashv(&[
            b"transfer",
            self.mint.key().as_ref(),
            self.destination.key().as_ref(),
            &amount.to_le_bytes(),
        ])
        .to_bytes()
    }
}
