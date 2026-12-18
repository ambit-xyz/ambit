use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;

use super::{Authorization, Payment, Policy, PolicyConfig};
use crate::{common::*, utils::secp256r1::VerifiedMessage};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum RuleContext {
    /// Owner scope: manage rules and transfer any mint the vault holds.
    Default,
    /// Transfer of one mint, under the rule's policies. Nothing else.
    Token { mint: Pubkey },
}

impl RuleContext {
    pub const SPACE: usize = 1 + 32;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum RuleSigner {
    Ed25519(Pubkey),
    /// A passkey, as a compressed secp256r1 public key.
    Secp256r1([u8; 33]),
}

impl RuleSigner {
    pub fn space(&self) -> usize {
        1 + match self {
            RuleSigner::Ed25519(_) => 32,
            RuleSigner::Secp256r1(_) => SECP256R1_PUBKEY_SIZE,
        }
    }

    pub fn validate(&self) -> Result<()> {
        match self {
            // The Ambit signer on a rule could act alone: as an owner, or as the agent of a
            // Token rule whose second signature it also gives.
            RuleSigner::Ed25519(key) => {
                require_keys_neq!(*key, AMBIT_SIGNER, AmbitError::InvalidSigners);
            }
            RuleSigner::Secp256r1(key) => {
                let compressed_point = matches!(key[0], 0x02 | 0x03);
                require!(compressed_point, AmbitError::InvalidSigners);
            }
        }
        Ok(())
    }
}

#[account]
#[derive(Debug)]
pub struct ContextRule {
    pub smart_account: Pubkey,
    pub id: u32,
    pub bump: u8,
    pub context: RuleContext,
    pub name: [u8; 32],
    pub valid_until: Option<i64>,
    /// Passkey approvals the rule has accepted. Each challenge commits to the current value.
    pub nonce: u64,
    pub signers: Vec<RuleSigner>,
    pub policies: Vec<Policy>,
}

impl ContextRule {
    pub const SEED: &'static [u8] = b"rule";
    pub const OWNER_RULE_ID: u32 = 0;

    const FIXED_SPACE: usize =
        DISCRIMINATOR_SIZE + 32 + 4 + 1 + RuleContext::SPACE + 32 + (1 + 8) + 8 + 4 + 4;

    pub fn space(signers: &[RuleSigner], policies: &[PolicyConfig]) -> usize {
        Self::FIXED_SPACE
            + signers.iter().map(RuleSigner::space).sum::<usize>()
            + policies.iter().map(PolicyConfig::space).sum::<usize>()
    }

    /// Reads a rule passed as a plain account, so a missing, closed or foreign rule is reported
    /// as `RuleNotFound` rather than as a framework error.
    pub fn load(info: &AccountInfo, smart_account: &Pubkey) -> Result<Self> {
        require_keys_eq!(*info.owner, crate::ID, AmbitError::RuleNotFound);
        let rule = Self::try_deserialize(&mut &info.try_borrow_data()?[..])
            .map_err(|_| AmbitError::RuleNotFound)?;
        require_keys_eq!(rule.smart_account, *smart_account, AmbitError::RuleNotFound);
        Ok(rule)
    }

    pub fn store(&self, info: &AccountInfo) -> Result<()> {
        let mut data = info.try_borrow_mut_data()?;
        let mut writer: &mut [u8] = &mut data;
        self.try_serialize(&mut writer)
    }

    pub fn is_default(&self) -> bool {
        self.context == RuleContext::Default
    }

    pub fn require_active(&self, now: i64) -> Result<()> {
        let expired = self.valid_until.is_some_and(|end| now > end);
        require!(!expired, AmbitError::RuleExpired);
        Ok(())
    }

    pub fn require_signer(&self, signer: &RuleSigner) -> Result<()> {
        require!(self.signers.contains(signer), AmbitError::NoSigner);
        Ok(())
    }

    /// A Token rule pays only in a transaction the Ambit signer signed. A Default rule never
    /// needs it: an owner signer alone withdraws.
    pub fn require_ambit_signer(&self, ambit_signer: Option<&Pubkey>) -> Result<()> {
        let signed = self.is_default() || ambit_signer == Some(&AMBIT_SIGNER);
        require!(signed, AmbitError::AmbitSignerMissing);
        Ok(())
    }

    /// Requires that a signer of the rule approved `action`. A passkey approval is used up:
    /// the nonce moves on, so the same assertion never passes twice.
    pub fn authorize(
        &mut self,
        address: &Pubkey,
        authorization: &Authorization,
        action: &[u8; 32],
    ) -> Result<()> {
        match authorization {
            Authorization::Signature(key) => self.require_signer(&RuleSigner::Ed25519(*key)),
            Authorization::Passkey {
                instructions,
                assertion,
            } => {
                let verified = VerifiedMessage::preceding(instructions)?;
                self.require_signer(&RuleSigner::Secp256r1(verified.public_key))?;
                assertion.verify(&verified.message, &self.passkey_challenge(address, action))?;
                self.nonce += 1;
                Ok(())
            }
        }
    }

    /// The authorization for rule management: an approval by a signer of an active Default rule.
    pub fn authorize_owner(
        &mut self,
        address: &Pubkey,
        authorization: &Authorization,
        action: &[u8; 32],
        now: i64,
    ) -> Result<()> {
        self.require_active(now)?;
        self.authorize(address, authorization, action)?;
        require!(self.is_default(), AmbitError::WrongContext);
        Ok(())
    }

    /// What a passkey must sign to approve `action` under the rule at `address`.
    pub fn passkey_challenge(&self, address: &Pubkey, action: &[u8; 32]) -> [u8; 32] {
        hashv(&[
            PASSKEY_CHALLENGE_DOMAIN,
            address.as_ref(),
            &self.nonce.to_le_bytes(),
            action,
        ])
        .to_bytes()
    }

    pub fn require_context(&self, mint: &Pubkey) -> Result<()> {
        match self.context {
            RuleContext::Default => Ok(()),
            RuleContext::Token { mint: allowed } => {
                require_keys_eq!(*mint, allowed, AmbitError::WrongContext);
                Ok(())
            }
        }
    }

    pub fn enforce_policies(&mut self, payment: &Payment) -> Result<()> {
        self.policies
            .iter_mut()
            .try_for_each(|policy| policy.enforce(payment))
    }

    pub fn mandate_hash(&self) -> Option<[u8; 32]> {
        self.policies.iter().find_map(|policy| match policy {
            Policy::Payees(payees) => Some(payees.mandate_hash),
            Policy::SpendingLimit(_) => None,
        })
    }
}
