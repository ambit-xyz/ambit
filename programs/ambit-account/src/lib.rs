//! `ambit-account`: a smart account for SPL tokens.
//!
//! The account holds funds in a vault and decides what may leave through context rules. The
//! owner's Default rule manages rules and withdraws. A Token rule lets its signers transfer one
//! mint, and only while every policy on the rule passes. The program has no admin instruction.

use anchor_lang::prelude::*;

pub mod common;
pub mod instructions;
pub mod states;
pub mod utils;

use instructions::*;
use states::*;

declare_id!("AWaTJxjsVFv7txTpTtbjoW8m4ztMD79NeNHfF3fSZTEq");

#[program]
pub mod ambit_account {
    use super::*;

    pub fn create_account(
        ctx: Context<CreateAccount>,
        account_id: [u8; 32],
        owner_signer: RuleSigner,
    ) -> Result<()> {
        ctx.accounts
            .create_account(account_id, owner_signer, &ctx.bumps)
    }

    pub fn add_context_rule(ctx: Context<AddContextRule>, args: AddContextRuleArgs) -> Result<()> {
        ctx.accounts.add_context_rule(args, &ctx.bumps)
    }

    pub fn remove_context_rule(ctx: Context<RemoveContextRule>) -> Result<()> {
        ctx.accounts.remove_context_rule()
    }

    pub fn transfer(ctx: Context<Transfer>, amount: u64) -> Result<()> {
        ctx.accounts.transfer(amount)
    }
}
