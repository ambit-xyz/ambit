use anchor_lang::prelude::*;

pub mod payees;
pub mod spending_limit;

pub use payees::*;
pub use spending_limit::*;

/// What a policy sees of a transfer. Every field is read from on-chain accounts.
pub struct Payment {
    pub mint: Pubkey,
    pub destination_mint: Pubkey,
    pub payee: Pubkey,
    pub amount: u64,
    pub now: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub enum Policy {
    Payees(PayeesPolicy),
    SpendingLimit(SpendingLimitPolicy),
}

impl Policy {
    pub fn enforce(&mut self, payment: &Payment) -> Result<()> {
        match self {
            Policy::Payees(policy) => policy.enforce(payment),
            Policy::SpendingLimit(policy) => policy.enforce(payment),
        }
    }
}

/// A policy as the owner submits it: the stored policy without its run-time state.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub enum PolicyConfig {
    Payees(PayeesPolicy),
    SpendingLimit(SpendingLimitConfig),
}

impl PolicyConfig {
    pub fn space(&self) -> usize {
        1 + match self {
            PolicyConfig::Payees(policy) => policy.space(),
            PolicyConfig::SpendingLimit(_) => SpendingLimitPolicy::SPACE,
        }
    }

    pub fn validate(&self) -> Result<()> {
        match self {
            PolicyConfig::Payees(policy) => policy.validate(),
            PolicyConfig::SpendingLimit(config) => config.validate(),
        }
    }

    /// Policies run in this order, so a payment that breaks several reports the same one first.
    pub fn rank(&self) -> u8 {
        match self {
            PolicyConfig::Payees(_) => 0,
            PolicyConfig::SpendingLimit(_) => 1,
        }
    }
}

impl From<PolicyConfig> for Policy {
    fn from(config: PolicyConfig) -> Self {
        match config {
            PolicyConfig::Payees(policy) => Policy::Payees(policy),
            PolicyConfig::SpendingLimit(config) => Policy::SpendingLimit(config.into()),
        }
    }
}

#[cfg(test)]
pub mod test_util {
    use super::*;
    use crate::common::AmbitError;

    pub fn payment(payee: Pubkey, amount: u64, now: i64) -> Payment {
        let mint = Pubkey::new_unique();
        Payment {
            mint,
            destination_mint: mint,
            payee,
            amount,
            now,
        }
    }

    pub fn assert_refused(result: Result<()>, expected: AmbitError) {
        match result {
            Err(Error::AnchorError(error)) => {
                assert_eq!(error.error_code_number, u32::from(expected))
            }
            other => panic!("expected {expected:?}, got {other:?}"),
        }
    }
}
