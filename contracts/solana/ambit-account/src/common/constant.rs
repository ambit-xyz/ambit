use anchor_lang::prelude::Pubkey;

pub const DISCRIMINATOR_SIZE: usize = 8;

pub const INSTRUCTIONS_SYSVAR_ID: Pubkey = solana_sdk_ids::sysvar::instructions::ID;

pub const ACCOUNT_VERSION: u8 = 1;

pub const MAX_SIGNERS: usize = 4;
pub const SECP256R1_PUBKEY_SIZE: usize = 33;

/// First input of every passkey challenge, so an assertion made for another purpose never fits.
pub const PASSKEY_CHALLENGE_DOMAIN: &[u8] = b"ambit-account:passkey:v1";
pub const MAX_POLICIES: usize = 2;
pub const MAX_PAYEES: usize = 20;

/// Spends a period cap remembers inside one window. A rule that reaches it refuses payments
/// until the oldest spend ages out.
pub const MAX_HISTORY: usize = 256;
