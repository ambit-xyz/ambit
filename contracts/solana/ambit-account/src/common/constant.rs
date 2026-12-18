use anchor_lang::prelude::{pubkey, Pubkey};

pub const DISCRIMINATOR_SIZE: usize = 8;

pub const INSTRUCTIONS_SYSVAR_ID: Pubkey = solana_sdk_ids::sysvar::instructions::ID;

pub const ACCOUNT_VERSION: u8 = 1;

#[cfg(all(feature = "devnet", feature = "mainnet"))]
compile_error!("build for one network: `devnet` or `mainnet`, not both");

#[cfg(feature = "mainnet")]
compile_error!("AMBIT_SIGNER has no mainnet key yet: set it before building for mainnet");

/// Ambit's key. A transfer under a Token rule passes only in a transaction this key signed, next
/// to a signer of the rule. It is a signer of no rule, so on its own it moves nothing, and a
/// Default rule never asks for it.
#[cfg(feature = "devnet")]
pub const AMBIT_SIGNER: Pubkey = pubkey!("8B9EmP53t6HxJ3dFGWGiWTgeAgzXE5tTi85QweAPRVr7");

/// The key of `LOCAL_AMBIT_SIGNER_SEED`, whose secret is public. A build with no network feature
/// must never be deployed.
#[cfg(not(any(feature = "devnet", feature = "mainnet")))]
pub const AMBIT_SIGNER: Pubkey = pubkey!("3pYhU9juSMSYob4oMcrsy38HU9PznzofiHs8qxDeWGct");

#[cfg(not(any(feature = "devnet", feature = "mainnet")))]
pub const LOCAL_AMBIT_SIGNER_SEED: [u8; 32] = [0xA5; 32];

pub const MAX_SIGNERS: usize = 4;
pub const SECP256R1_PUBKEY_SIZE: usize = 33;

/// First input of every passkey challenge, so an assertion made for another purpose never fits.
pub const PASSKEY_CHALLENGE_DOMAIN: &[u8] = b"ambit-account:passkey:v1";
pub const MAX_POLICIES: usize = 2;
pub const MAX_PAYEES: usize = 20;

/// Spends a period cap remembers inside one window. A rule that reaches it refuses payments
/// until the oldest spend ages out.
pub const MAX_HISTORY: usize = 256;
