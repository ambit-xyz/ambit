use anchor_lang::prelude::*;

use super::Payment;
use crate::common::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Spend {
    pub at: i64,
    pub amount: u64,
}

impl Spend {
    pub const SPACE: usize = 8 + 8;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct SpendingLimitConfig {
    pub limit: u64,
    pub period_seconds: u32,
}

impl SpendingLimitConfig {
    pub fn validate(&self) -> Result<()> {
        require!(
            self.limit > 0 && self.period_seconds > 0,
            AmbitError::InvalidLimits
        );
        Ok(())
    }
}

/// Cap on the total spent over a rolling window of `period_seconds`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct SpendingLimitPolicy {
    pub limit: u64,
    pub period_seconds: u32,
    pub history: Vec<Spend>,
}

impl SpendingLimitPolicy {
    pub const SPACE: usize = 8 + 4 + 4 + MAX_HISTORY * Spend::SPACE;

    pub fn enforce(&mut self, payment: &Payment) -> Result<()> {
        require!(payment.amount > 0, AmbitError::AmountNotPositive);

        let window_start = payment.now.saturating_sub(i64::from(self.period_seconds));
        self.history.retain(|spend| spend.at > window_start);

        self.history
            .iter()
            .try_fold(payment.amount, |total, spend| {
                total.checked_add(spend.amount)
            })
            .filter(|total| *total <= self.limit)
            .ok_or(AmbitError::PeriodCapReached)?;

        require!(
            self.history.len() < MAX_HISTORY,
            AmbitError::PeriodHistoryFull
        );
        self.history.push(Spend {
            at: payment.now,
            amount: payment.amount,
        });
        Ok(())
    }
}

impl From<SpendingLimitConfig> for SpendingLimitPolicy {
    fn from(config: SpendingLimitConfig) -> Self {
        Self {
            limit: config.limit,
            period_seconds: config.period_seconds,
            history: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_util::*;
    use super::*;

    const HOUR: u32 = 3600;

    fn policy(limit: u64) -> SpendingLimitPolicy {
        SpendingLimitConfig {
            limit,
            period_seconds: HOUR,
        }
        .into()
    }

    fn spend(policy: &mut SpendingLimitPolicy, amount: u64, now: i64) -> Result<()> {
        policy.enforce(&payment(Pubkey::new_unique(), amount, now))
    }

    #[test]
    fn spends_up_to_the_limit_pass() {
        let mut policy = policy(100);
        assert!(spend(&mut policy, 60, 0).is_ok());
        assert!(spend(&mut policy, 40, 1).is_ok());
        assert_eq!(policy.history.len(), 2);
    }

    #[test]
    fn a_spend_over_the_limit_is_refused_and_not_recorded() {
        let mut policy = policy(100);
        spend(&mut policy, 60, 0).unwrap();
        assert_refused(spend(&mut policy, 41, 1), AmbitError::PeriodCapReached);
        assert_eq!(policy.history.len(), 1);
    }

    #[test]
    fn a_spend_ages_out_after_one_full_period() {
        let mut policy = policy(100);
        spend(&mut policy, 100, 10).unwrap();

        let last_second_inside = 10 + i64::from(HOUR) - 1;
        assert_refused(
            spend(&mut policy, 1, last_second_inside),
            AmbitError::PeriodCapReached,
        );

        assert!(spend(&mut policy, 100, 10 + i64::from(HOUR)).is_ok());
        assert_eq!(policy.history.len(), 1);
    }

    #[test]
    fn the_window_rolls_instead_of_resetting() {
        let mut policy = policy(100);
        spend(&mut policy, 50, 0).unwrap();
        spend(&mut policy, 50, 1800).unwrap();

        let first_aged_out = i64::from(HOUR);
        assert!(spend(&mut policy, 50, first_aged_out).is_ok());
        assert_refused(
            spend(&mut policy, 1, first_aged_out + 1),
            AmbitError::PeriodCapReached,
        );
    }

    #[test]
    fn a_full_history_is_refused_until_a_spend_ages_out() {
        let mut policy = policy(u64::MAX);
        for second in 0..MAX_HISTORY as i64 {
            spend(&mut policy, 1, second).unwrap();
        }
        assert_refused(
            spend(&mut policy, 1, MAX_HISTORY as i64),
            AmbitError::PeriodHistoryFull,
        );
        assert!(spend(&mut policy, 1, i64::from(HOUR)).is_ok());
    }

    #[test]
    fn a_total_that_overflows_is_refused() {
        let mut policy = policy(u64::MAX);
        spend(&mut policy, u64::MAX, 0).unwrap();
        assert_refused(spend(&mut policy, 1, 1), AmbitError::PeriodCapReached);
    }

    #[test]
    fn zero_is_refused() {
        assert_refused(spend(&mut policy(100), 0, 0), AmbitError::AmountNotPositive);
    }

    #[test]
    fn a_zero_limit_or_period_is_invalid() {
        let zero_limit = SpendingLimitConfig {
            limit: 0,
            period_seconds: HOUR,
        };
        let zero_period = SpendingLimitConfig {
            limit: 1,
            period_seconds: 0,
        };
        assert_refused(zero_limit.validate(), AmbitError::InvalidLimits);
        assert_refused(zero_period.validate(), AmbitError::InvalidLimits);
    }
}
