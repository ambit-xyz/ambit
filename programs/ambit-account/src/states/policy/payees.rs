use anchor_lang::prelude::*;

use super::Payment;
use crate::common::*;

/// Payee allow-list and cap per payment. Carries the hash of the mandate the rule was built from.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct PayeesPolicy {
    pub mandate_hash: [u8; 32],
    pub max_per_payment: u64,
    pub payees: Vec<Pubkey>,
}

impl PayeesPolicy {
    pub fn space(&self) -> usize {
        32 + 8 + 4 + self.payees.len() * 32
    }

    pub fn validate(&self) -> Result<()> {
        let count = self.payees.len();
        let distinct = (1..count).all(|i| !self.payees[..i].contains(&self.payees[i]));
        require!(
            (1..=MAX_PAYEES).contains(&count) && distinct,
            AmbitError::InvalidPayees
        );
        require!(self.max_per_payment > 0, AmbitError::InvalidLimits);
        Ok(())
    }

    /// The payee is the owner recorded on the destination token account, not a value the caller
    /// supplies.
    pub fn enforce(&self, payment: &Payment) -> Result<()> {
        require!(
            payment.destination_mint == payment.mint && self.payees.contains(&payment.payee),
            AmbitError::PayeeNotAllowed
        );
        require!(payment.amount > 0, AmbitError::AmountNotPositive);
        require!(
            payment.amount <= self.max_per_payment,
            AmbitError::AmountAboveCap
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_util::*;
    use super::*;

    fn policy(payees: Vec<Pubkey>) -> PayeesPolicy {
        PayeesPolicy {
            mandate_hash: [7; 32],
            max_per_payment: 100,
            payees,
        }
    }

    #[test]
    fn a_listed_payee_within_the_cap_passes() {
        let payee = Pubkey::new_unique();
        let policy = policy(vec![Pubkey::new_unique(), payee]);
        assert!(policy.enforce(&payment(payee, 100, 0)).is_ok());
    }

    #[test]
    fn an_unlisted_payee_is_refused() {
        let policy = policy(vec![Pubkey::new_unique()]);
        let refused = policy.enforce(&payment(Pubkey::new_unique(), 1, 0));
        assert_refused(refused, AmbitError::PayeeNotAllowed);
    }

    #[test]
    fn a_destination_of_another_mint_is_refused() {
        let payee = Pubkey::new_unique();
        let policy = policy(vec![payee]);
        let mut payment = payment(payee, 1, 0);
        payment.destination_mint = Pubkey::new_unique();
        assert_refused(policy.enforce(&payment), AmbitError::PayeeNotAllowed);
    }

    #[test]
    fn zero_is_refused() {
        let payee = Pubkey::new_unique();
        let refused = policy(vec![payee]).enforce(&payment(payee, 0, 0));
        assert_refused(refused, AmbitError::AmountNotPositive);
    }

    #[test]
    fn an_amount_above_the_cap_is_refused() {
        let payee = Pubkey::new_unique();
        let refused = policy(vec![payee]).enforce(&payment(payee, 101, 0));
        assert_refused(refused, AmbitError::AmountAboveCap);
    }

    #[test]
    fn the_list_takes_1_to_20_distinct_payees() {
        let unique = |n: usize| (0..n).map(|_| Pubkey::new_unique()).collect::<Vec<_>>();
        assert!(policy(unique(1)).validate().is_ok());
        assert!(policy(unique(MAX_PAYEES)).validate().is_ok());
        assert_refused(policy(vec![]).validate(), AmbitError::InvalidPayees);
        assert_refused(
            policy(unique(MAX_PAYEES + 1)).validate(),
            AmbitError::InvalidPayees,
        );
        let twice = Pubkey::new_unique();
        assert_refused(
            policy(vec![twice, twice]).validate(),
            AmbitError::InvalidPayees,
        );
    }

    #[test]
    fn a_zero_cap_is_invalid() {
        let mut policy = policy(vec![Pubkey::new_unique()]);
        policy.max_per_payment = 0;
        assert_refused(policy.validate(), AmbitError::InvalidLimits);
    }
}
