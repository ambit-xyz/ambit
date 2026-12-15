use ambit_account::{
    common::PASSKEY_CHALLENGE_DOMAIN,
    instructions::AddContextRuleArgs,
    states::RuleSigner,
    utils::{base64url, webauthn::WebAuthnAssertion},
};
use anchor_lang::{
    prelude::{borsh, Pubkey},
    solana_program::instruction::Instruction,
};
use p256::ecdsa::{signature::Signer as _, Signature, SigningKey};
use solana_sdk_ids::secp256r1_program;
use solana_sha256_hasher::{hash, hashv};

use super::World;

pub const USER_PRESENT: u8 = 0x01;
pub const USER_VERIFIED: u8 = 0x04;

const SIGNATURE_OFFSET: u16 = 16;
const PUBLIC_KEY_OFFSET: u16 = SIGNATURE_OFFSET + 64;
const MESSAGE_OFFSET: u16 = PUBLIC_KEY_OFFSET + 33;
const SAME_INSTRUCTION: u16 = u16::MAX;

const CLIENT_DATA_TAIL: &[u8] = br#"","origin":"https://app.example","crossOrigin":false}"#;

/// What a client sends for one passkey approval: the precompile instruction that verifies the
/// signature, and the assertion for the program.
#[derive(Clone)]
pub struct Approval {
    pub verification: Instruction,
    pub assertion: WebAuthnAssertion,
}

/// A software authenticator.
pub struct Passkey(SigningKey);

impl Passkey {
    pub fn new(seed: u8) -> Self {
        Self(SigningKey::from_slice(&[seed; 32]).unwrap())
    }

    pub fn public_key(&self) -> [u8; 33] {
        let point = self.0.verifying_key().to_encoded_point(true);
        point.as_bytes().try_into().unwrap()
    }

    pub fn signer(&self) -> RuleSigner {
        RuleSigner::Secp256r1(self.public_key())
    }

    /// Answers a signing request for `challenge` the way a browser and a passkey do.
    pub fn approve(&self, challenge: &[u8; 32]) -> Approval {
        let user_verified = authenticator_data(USER_PRESENT | USER_VERIFIED);
        self.sign(&user_verified, "webauthn.get", challenge)
    }

    pub fn sign(&self, authenticator_data: &[u8], kind: &str, challenge: &[u8; 32]) -> Approval {
        let client_data = [
            format!(r#"{{"type":"{kind}","challenge":""#).as_bytes(),
            &base64url::encode(challenge),
            CLIENT_DATA_TAIL,
        ]
        .concat();
        let message = [authenticator_data, hash(&client_data).as_ref()].concat();

        let signature: Signature = self.0.sign(&message);
        // The precompile accepts only the low-S form of a signature.
        let signature = signature.normalize_s().unwrap_or(signature);
        Approval {
            verification: verification(&self.public_key(), &signature.to_bytes(), &message),
            assertion: WebAuthnAssertion {
                client_data_tail: CLIENT_DATA_TAIL.to_vec(),
            },
        }
    }
}

impl World {
    /// The approval of `action` by `passkey` under `rule`, at the rule's current nonce.
    pub fn approval(&self, passkey: &Passkey, rule: &Pubkey, action: [u8; 32]) -> Approval {
        passkey.approve(&challenge(rule, self.rule(rule).nonce, &action))
    }

    /// Makes `passkey` a second owner of the account. Returns its Default rule.
    pub fn add_passkey_owner(&mut self, passkey: &Passkey) -> Pubkey {
        let mut args = self.default_rule(&Pubkey::default());
        args.signers = vec![passkey.signer()];
        self.add_rule(args).unwrap()
    }
}

pub fn challenge(rule: &Pubkey, nonce: u64, action: &[u8; 32]) -> [u8; 32] {
    hashv(&[
        PASSKEY_CHALLENGE_DOMAIN,
        rule.as_ref(),
        &nonce.to_le_bytes(),
        action,
    ])
    .to_bytes()
}

pub fn add_rule_action(rule: &Pubkey, args: &AddContextRuleArgs) -> [u8; 32] {
    let args = borsh::to_vec(args).unwrap();
    hashv(&[b"add_context_rule", rule.as_ref(), &args]).to_bytes()
}

pub fn remove_rule_action(rule: &Pubkey, rent_receiver: &Pubkey) -> [u8; 32] {
    hashv(&[
        b"remove_context_rule",
        rule.as_ref(),
        rent_receiver.as_ref(),
    ])
    .to_bytes()
}

pub fn transfer_action(mint: &Pubkey, destination: &Pubkey, amount: u64) -> [u8; 32] {
    hashv(&[
        b"transfer",
        mint.as_ref(),
        destination.as_ref(),
        &amount.to_le_bytes(),
    ])
    .to_bytes()
}

pub fn authenticator_data(flags: u8) -> Vec<u8> {
    let relying_party_hash = [0x52; 32];
    let signature_counter = [0; 4];
    [&relying_party_hash[..], &[flags], &signature_counter].concat()
}

/// An instruction for the secp256r1 precompile that carries its own key, signature and message.
pub fn verification(public_key: &[u8; 33], signature: &[u8], message: &[u8]) -> Instruction {
    let offsets = [
        SIGNATURE_OFFSET,
        SAME_INSTRUCTION,
        PUBLIC_KEY_OFFSET,
        SAME_INSTRUCTION,
        MESSAGE_OFFSET,
        message.len() as u16,
        SAME_INSTRUCTION,
    ];
    let mut data = vec![1, 0];
    data.extend(offsets.iter().flat_map(|field| field.to_le_bytes()));
    data.extend(signature);
    data.extend(public_key);
    data.extend(message);
    Instruction {
        program_id: secp256r1_program::ID,
        accounts: Vec::new(),
        data,
    }
}
