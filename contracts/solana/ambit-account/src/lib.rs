//! `ambit-account`: a smart account for SPL tokens.
//!
//! The account holds funds in a vault and decides what may leave through context rules. The
//! owner's Default rule manages rules and withdraws. A Token rule lets its signers transfer one
//! mint, only in a transaction that `AMBIT_SIGNER` also signed, and only while every policy on the
//! rule passes. The program has no admin instruction.
//!
//! A rule signer is an ed25519 key that signs the transaction, or a passkey. A passkey approves
//! one action with a WebAuthn assertion that the secp256r1 precompile verifies in the instruction
//! before the program's.

use anchor_lang::prelude::*;

pub mod common;
pub mod instructions;
pub mod states;
pub mod utils;

use instructions::*;
use states::*;
use utils::webauthn::WebAuthnAssertion;

declare_id!("BN1PfPaKTbo9KcgoGcEE4qYQie94iP15fCGBXSPKB8gK");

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

    pub fn add_context_rule(
        ctx: Context<AddContextRule>,
        args: AddContextRuleArgs,
        assertion: Option<WebAuthnAssertion>,
    ) -> Result<()> {
        ctx.accounts.add_context_rule(args, assertion, &ctx.bumps)
    }

    pub fn remove_context_rule(
        ctx: Context<RemoveContextRule>,
        assertion: Option<WebAuthnAssertion>,
    ) -> Result<()> {
        ctx.accounts.remove_context_rule(assertion)
    }

    pub fn transfer(
        ctx: Context<Transfer>,
        amount: u64,
        assertion: Option<WebAuthnAssertion>,
    ) -> Result<()> {
        ctx.accounts.transfer(amount, assertion)
    }
}
