use anchor_lang::prelude::*;

use crate::{common::*, utils::webauthn::WebAuthnAssertion};

/// How an instruction shows that a signer of a rule approved it.
pub enum Authorization<'a, 'info> {
    /// An ed25519 key that signed the transaction.
    Signature(Pubkey),
    /// A passkey assertion whose signature the secp256r1 precompile verified in the
    /// instruction before this one.
    Passkey {
        instructions: &'a AccountInfo<'info>,
        assertion: &'a WebAuthnAssertion,
    },
}

impl<'a, 'info> Authorization<'a, 'info> {
    /// An assertion selects the passkey path. Without one, the authority must have signed.
    pub fn new(
        authority: Option<&Signer<'info>>,
        instructions: Option<&'a UncheckedAccount<'info>>,
        assertion: Option<&'a WebAuthnAssertion>,
    ) -> Result<Self> {
        match (assertion, instructions, authority) {
            (Some(assertion), Some(instructions), _) => Ok(Self::Passkey {
                instructions: instructions.as_ref(),
                assertion,
            }),
            (Some(_), None, _) => err!(AmbitError::PasskeyNotVerified),
            (None, _, Some(authority)) => Ok(Self::Signature(authority.key())),
            (None, _, None) => err!(AmbitError::NoSigner),
        }
    }
}
