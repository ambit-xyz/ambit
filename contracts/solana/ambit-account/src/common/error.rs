use anchor_lang::prelude::*;

/// Codes are part of the client contract: append new variants, never reorder.
#[error_code]
pub enum AmbitError {
    #[msg("The rule does not exist on this account")]
    RuleNotFound,
    #[msg("The rule has expired")]
    RuleExpired,
    #[msg("No signer of the rule signed the transaction")]
    NoSigner,
    #[msg("The rule does not cover this action")]
    WrongContext,
    #[msg("The destination is not owned by a listed payee")]
    PayeeNotAllowed,
    #[msg("The amount must be greater than zero")]
    AmountNotPositive,
    #[msg("The amount is above the cap per payment")]
    AmountAboveCap,
    #[msg("The payment would exceed the cap for the period")]
    PeriodCapReached,
    #[msg("The period history is full")]
    PeriodHistoryFull,
    #[msg("The last Default rule cannot be removed")]
    LastDefaultRule,
    #[msg("A rule needs 1 to 4 distinct signers")]
    InvalidSigners,
    #[msg("A Default rule takes no policy, a Token rule takes 1 or 2 of different kinds")]
    InvalidPolicies,
    #[msg("A payee list needs 1 to 20 distinct payees")]
    InvalidPayees,
    #[msg("Caps and the period must be positive, cap per payment at most cap per period")]
    InvalidLimits,
    #[msg("A Default rule has no end, a Token rule needs one in the future")]
    InvalidValidUntil,
    #[msg("The account cannot hold more rules")]
    RuleLimitReached,
    #[msg("No secp256r1 verification of the passkey assertion precedes the instruction")]
    PasskeyNotVerified,
    #[msg("The passkey assertion is malformed or was made without user verification")]
    InvalidPasskeyAssertion,
    #[msg("The passkey signed something other than this action at the current nonce")]
    PasskeyChallengeMismatch,
    #[msg("A transfer under a Token rule needs the signature of the Ambit signer")]
    AmbitSignerMissing,
}
