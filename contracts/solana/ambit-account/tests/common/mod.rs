#![allow(dead_code, clippy::result_large_err)]

use ambit_account::{
    accounts, common::AmbitError, instruction, instructions::AddContextRuleArgs, states::*, ID,
};
use anchor_lang::{
    prelude::Pubkey, solana_program::instruction::Instruction, system_program, AccountDeserialize,
    InstructionData, ToAccountMetas,
};
use anchor_spl::token::{self, TokenAccount};
use litesvm::{types::TransactionResult, LiteSVM};
use litesvm_token::{CreateAssociatedTokenAccount, CreateMint, MintTo};
use solana_clock::Clock;
use solana_keypair::Keypair;
use solana_signer::Signer as _;
use solana_transaction::Transaction;

pub const USDC: u64 = 1_000_000;
pub const SOL: u64 = 1_000_000_000;
pub const DAY: u32 = 86_400;
pub const START: i64 = 1_800_000_000;

pub const VAULT_FUNDING: u64 = 1_000 * USDC;
pub const MAX_PER_PAYMENT: u64 = 10 * USDC;
pub const MAX_PER_PERIOD: u64 = 25 * USDC;
pub const MANDATE_HASH: [u8; 32] = [0xA1; 32];

/// One funded smart account with its owner, an agent key and a payee, on a local SVM.
pub struct World {
    pub svm: LiteSVM,
    pub owner: Keypair,
    pub agent: Keypair,
    pub mint: Pubkey,
    pub account: Pubkey,
    pub owner_rule: Pubkey,
    pub vault: Pubkey,
    pub vault_tokens: Pubkey,
    pub payee: Pubkey,
    pub payee_tokens: Pubkey,
}

impl World {
    pub fn new() -> Self {
        let mut svm = LiteSVM::new();
        let program = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../target/deploy/ambit_account.so"
        );
        svm.add_program_from_file(ID, program)
            .expect("run `anchor build` before the tests");

        let owner = funded_keypair(&mut svm);
        let agent = funded_keypair(&mut svm);
        let mint = create_mint(&mut svm, &owner);

        let mut world = Self {
            svm,
            owner,
            agent,
            mint,
            account: Pubkey::default(),
            owner_rule: Pubkey::default(),
            vault: Pubkey::default(),
            vault_tokens: Pubkey::default(),
            payee: Pubkey::new_unique(),
            payee_tokens: Pubkey::default(),
        };
        world.set_time(START);

        let owner = world.owner.insecure_clone();
        world.account = world.create_account(&owner, [1; 32]).unwrap();
        world.owner_rule = rule_address(&world.account, ContextRule::OWNER_RULE_ID);
        world.vault = vault_address(&world.account);
        world.vault_tokens = world.token_account(&world.vault.clone(), &mint);
        world.payee_tokens = world.token_account(&world.payee.clone(), &mint);
        world.mint_to(&mint, &world.vault_tokens.clone(), VAULT_FUNDING);
        world
    }

    pub fn create_account(
        &mut self,
        owner: &Keypair,
        account_id: [u8; 32],
    ) -> Result<Pubkey, AmbitFailure> {
        self.create_account_for(owner, account_id, RuleSigner::Ed25519(owner.pubkey()))
    }

    pub fn create_account_for(
        &mut self,
        payer: &Keypair,
        account_id: [u8; 32],
        owner_signer: RuleSigner,
    ) -> Result<Pubkey, AmbitFailure> {
        let account = account_address(&account_id);
        let accounts = accounts::CreateAccount {
            payer: payer.pubkey(),
            smart_account: account,
            vault: vault_address(&account),
            owner_rule: rule_address(&account, ContextRule::OWNER_RULE_ID),
            system_program: system_program::ID,
        };
        let data = instruction::CreateAccount {
            account_id,
            owner_signer,
        };
        self.send(instruction(accounts, data), &[payer])?;
        Ok(account)
    }

    /// A mandate rule for the agent: one payee, 10 USDC per payment, 25 USDC per day, 30 days.
    pub fn mandate(&self) -> AddContextRuleArgs {
        AddContextRuleArgs {
            context: RuleContext::Token { mint: self.mint },
            name: *b"mandate-0001____________________",
            valid_until: Some(START + 30 * i64::from(DAY)),
            signers: vec![RuleSigner::Ed25519(self.agent.pubkey())],
            policies: vec![
                PolicyConfig::Payees(PayeesPolicy {
                    mandate_hash: MANDATE_HASH,
                    max_per_payment: MAX_PER_PAYMENT,
                    payees: vec![self.payee],
                }),
                PolicyConfig::SpendingLimit(SpendingLimitConfig {
                    limit: MAX_PER_PERIOD,
                    period_seconds: DAY,
                }),
            ],
        }
    }

    /// A second owner rule for `signer`.
    pub fn default_rule(&self, signer: &Pubkey) -> AddContextRuleArgs {
        AddContextRuleArgs {
            context: RuleContext::Default,
            name: [0; 32],
            valid_until: None,
            signers: vec![RuleSigner::Ed25519(*signer)],
            policies: Vec::new(),
        }
    }

    pub fn add_mandate(&mut self) -> Pubkey {
        self.add_rule(self.mandate()).unwrap()
    }

    pub fn add_rule(&mut self, args: AddContextRuleArgs) -> Result<Pubkey, AmbitFailure> {
        let owner = self.owner.insecure_clone();
        self.add_rule_as(&owner, self.owner_rule, args)
    }

    pub fn add_rule_as(
        &mut self,
        authority: &Keypair,
        owner_rule: Pubkey,
        args: AddContextRuleArgs,
    ) -> Result<Pubkey, AmbitFailure> {
        let rule = rule_address(&self.account, self.smart_account().next_rule_id);
        let accounts = accounts::AddContextRule {
            payer: authority.pubkey(),
            authority: authority.pubkey(),
            smart_account: self.account,
            owner_rule,
            rule,
            system_program: system_program::ID,
        };
        self.send(
            instruction(accounts, instruction::AddContextRule { args }),
            &[authority],
        )?;
        Ok(rule)
    }

    pub fn remove_rule(&mut self, rule: Pubkey) -> TransactionResult {
        let owner = self.owner.insecure_clone();
        self.remove_rule_as(&owner, self.owner_rule, rule)
    }

    pub fn remove_rule_as(
        &mut self,
        authority: &Keypair,
        owner_rule: Pubkey,
        rule: Pubkey,
    ) -> TransactionResult {
        let accounts = accounts::RemoveContextRule {
            authority: authority.pubkey(),
            smart_account: self.account,
            owner_rule,
            rule,
            rent_receiver: authority.pubkey(),
        };
        self.send(
            instruction(accounts, instruction::RemoveContextRule {}),
            &[authority],
        )
    }

    /// The agent pays `amount` of the mandate mint to `destination` under `rule`.
    pub fn pay(&mut self, rule: Pubkey, destination: Pubkey, amount: u64) -> TransactionResult {
        let agent = self.agent.insecure_clone();
        self.transfer_as(
            &agent,
            self.transfer_accounts(&agent, rule, destination),
            amount,
        )
    }

    pub fn transfer_accounts(
        &self,
        authority: &Keypair,
        rule: Pubkey,
        destination: Pubkey,
    ) -> accounts::Transfer {
        accounts::Transfer {
            authority: authority.pubkey(),
            smart_account: self.account,
            rule,
            vault: self.vault,
            mint: self.mint,
            source: self.vault_tokens,
            destination,
            token_program: token::ID,
        }
    }

    pub fn transfer_as(
        &mut self,
        authority: &Keypair,
        accounts: accounts::Transfer,
        amount: u64,
    ) -> TransactionResult {
        self.send(
            instruction(accounts, instruction::Transfer { amount }),
            &[authority],
        )
    }

    /// Sends one instruction. The first signer pays the fee.
    pub fn send(&mut self, instruction: Instruction, signers: &[&Keypair]) -> TransactionResult {
        self.svm.expire_blockhash();
        let transaction = Transaction::new_signed_with_payer(
            &[instruction],
            Some(&signers[0].pubkey()),
            signers,
            self.svm.latest_blockhash(),
        );
        self.svm.send_transaction(transaction)
    }

    pub fn new_mint(&mut self) -> Pubkey {
        let owner = self.owner.insecure_clone();
        create_mint(&mut self.svm, &owner)
    }

    pub fn token_account(&mut self, wallet: &Pubkey, mint: &Pubkey) -> Pubkey {
        let owner = self.owner.insecure_clone();
        CreateAssociatedTokenAccount::new(&mut self.svm, &owner, mint)
            .owner(wallet)
            .send()
            .unwrap()
    }

    pub fn mint_to(&mut self, mint: &Pubkey, token_account: &Pubkey, amount: u64) {
        let owner = self.owner.insecure_clone();
        MintTo::new(&mut self.svm, &owner, mint, token_account, amount)
            .send()
            .unwrap();
    }

    pub fn funded_keypair(&mut self) -> Keypair {
        funded_keypair(&mut self.svm)
    }

    pub fn set_time(&mut self, unix_timestamp: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp = unix_timestamp;
        self.svm.set_sysvar(&clock);
    }

    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    pub fn advance(&mut self, seconds: i64) {
        self.set_time(self.now() + seconds);
    }

    pub fn balance(&self, token_account: &Pubkey) -> u64 {
        self.read::<TokenAccount>(token_account).amount
    }

    pub fn smart_account(&self) -> SmartAccount {
        self.read(&self.account)
    }

    pub fn rule(&self, rule: &Pubkey) -> ContextRule {
        self.read(rule)
    }

    pub fn exists(&self, address: &Pubkey) -> bool {
        self.svm
            .get_account(address)
            .is_some_and(|account| account.lamports > 0)
    }

    fn read<T: AccountDeserialize>(&self, address: &Pubkey) -> T {
        let account = self.svm.get_account(address).expect("account exists");
        T::try_deserialize(&mut account.data.as_slice()).expect("account decodes")
    }
}

pub type AmbitFailure = litesvm::types::FailedTransactionMetadata;

pub fn account_address(account_id: &[u8; 32]) -> Pubkey {
    Pubkey::find_program_address(&[SmartAccount::SEED, account_id], &ID).0
}

pub fn vault_address(account: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[SmartAccount::VAULT_SEED, account.as_ref()], &ID).0
}

pub fn rule_address(account: &Pubkey, rule_id: u32) -> Pubkey {
    let seeds = [ContextRule::SEED, account.as_ref(), &rule_id.to_le_bytes()];
    Pubkey::find_program_address(&seeds, &ID).0
}

pub fn spending_history(rule: &ContextRule) -> &[Spend] {
    rule.policies
        .iter()
        .find_map(|policy| match policy {
            Policy::SpendingLimit(limit) => Some(limit.history.as_slice()),
            Policy::Payees(_) => None,
        })
        .unwrap_or_default()
}

pub fn assert_refused<T: std::fmt::Debug>(result: Result<T, AmbitFailure>, expected: AmbitError) {
    assert_error_code(result, u32::from(expected));
}

/// For refusals raised by Anchor's own account checks rather than by the program.
pub fn assert_error_code<T: std::fmt::Debug>(result: Result<T, AmbitFailure>, expected: u32) {
    use solana_instruction::error::InstructionError::Custom;
    use solana_transaction::TransactionError::InstructionError;

    let failure = result.expect_err("the transaction should be refused");
    match failure.err {
        InstructionError(_, Custom(code)) => assert_eq!(code, expected, "{:#?}", failure.meta.logs),
        other => panic!("expected error {expected}, got {other:?}"),
    }
}

fn instruction(accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
    Instruction {
        program_id: ID,
        accounts: accounts.to_account_metas(None),
        data: data.data(),
    }
}

fn funded_keypair(svm: &mut LiteSVM) -> Keypair {
    let keypair = Keypair::new();
    svm.airdrop(&keypair.pubkey(), 100 * SOL).unwrap();
    keypair
}

fn create_mint(svm: &mut LiteSVM, authority: &Keypair) -> Pubkey {
    CreateMint::new(svm, authority).decimals(6).send().unwrap()
}
