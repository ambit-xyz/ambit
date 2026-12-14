use anchor_lang::prelude::*;

use crate::{common::*, states::*, utils::all_distinct};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct AddContextRuleArgs {
    pub context: RuleContext,
    pub name: [u8; 32],
    pub valid_until: Option<i64>,
    pub signers: Vec<RuleSigner>,
    pub policies: Vec<PolicyConfig>,
}

impl AddContextRuleArgs {
    fn validate(&self, now: i64) -> Result<()> {
        require!(
            (1..=MAX_SIGNERS).contains(&self.signers.len()) && all_distinct(&self.signers),
            AmbitError::InvalidSigners
        );
        self.signers.iter().try_for_each(RuleSigner::validate)?;

        let kinds: Vec<u8> = self.policies.iter().map(PolicyConfig::rank).collect();
        match self.context {
            // An owner rule that could expire or refuse would be a way to lock the account.
            RuleContext::Default => {
                require!(self.valid_until.is_none(), AmbitError::InvalidValidUntil);
                require!(kinds.is_empty(), AmbitError::InvalidPolicies);
            }
            RuleContext::Token { .. } => {
                require!(
                    self.valid_until.is_some_and(|end| end > now),
                    AmbitError::InvalidValidUntil
                );
                require!(
                    (1..=MAX_POLICIES).contains(&kinds.len()) && all_distinct(&kinds),
                    AmbitError::InvalidPolicies
                );
            }
        }

        self.policies.iter().try_for_each(PolicyConfig::validate)?;
        if let (Some(per_payment), Some(per_period)) = (self.max_per_payment(), self.period_limit())
        {
            require!(per_payment <= per_period, AmbitError::InvalidLimits);
        }
        Ok(())
    }

    fn max_per_payment(&self) -> Option<u64> {
        self.policies.iter().find_map(|policy| match policy {
            PolicyConfig::Payees(payees) => Some(payees.max_per_payment),
            PolicyConfig::SpendingLimit(_) => None,
        })
    }

    fn period_limit(&self) -> Option<u64> {
        self.policies.iter().find_map(|policy| match policy {
            PolicyConfig::SpendingLimit(config) => Some(config.limit),
            PolicyConfig::Payees(_) => None,
        })
    }
}

#[derive(Accounts)]
#[instruction(args: AddContextRuleArgs)]
pub struct AddContextRule<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    pub authority: Signer<'info>,

    #[account(mut)]
    pub smart_account: Account<'info, SmartAccount>,

    #[account(has_one = smart_account @ AmbitError::RuleNotFound)]
    pub owner_rule: Account<'info, ContextRule>,

    #[account(
        init,
        payer = payer,
        space = ContextRule::space(&args.signers, &args.policies),
        seeds = [
            ContextRule::SEED,
            smart_account.key().as_ref(),
            &smart_account.next_rule_id.to_le_bytes()
        ],
        bump
    )]
    pub rule: Account<'info, ContextRule>,

    pub system_program: Program<'info, System>,
}

impl AddContextRule<'_> {
    pub fn add_context_rule(
        &mut self,
        args: AddContextRuleArgs,
        bumps: &AddContextRuleBumps,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        self.owner_rule.require_owner(self.authority.key, now)?;
        args.validate(now)?;

        let id = self.smart_account.take_rule_id()?;
        if args.context == RuleContext::Default {
            self.smart_account.default_rule_added()?;
        }

        let mut policies = args.policies;
        policies.sort_by_key(PolicyConfig::rank);

        self.rule.set_inner(ContextRule {
            smart_account: self.smart_account.key(),
            id,
            bump: bumps.rule,
            context: args.context,
            name: args.name,
            valid_until: args.valid_until,
            signers: args.signers,
            policies: policies.into_iter().map(Policy::from).collect(),
        });

        emit!(RuleAdded {
            account: self.smart_account.key(),
            rule_id: id,
            mandate_hash: self.rule.mandate_hash(),
        });
        Ok(())
    }
}
