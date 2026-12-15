//! Checks a WebAuthn assertion against the challenge the program expects.
//!
//! References, Web Authentication Level 2 (W3C Recommendation):
//! - Client data serialization and its limited verification algorithm, which fix the start of
//!   the JSON: <https://www.w3.org/TR/webauthn-2/#clientdatajson-serialization>,
//!   <https://www.w3.org/TR/webauthn-2/#clientdatajson-verification>
//! - Authenticator data layout and flags: <https://www.w3.org/TR/webauthn-2/#sctn-authenticator-data>
//! - The signed message, authenticator data followed by the client data hash:
//!   <https://www.w3.org/TR/webauthn-2/#sctn-op-get-assertion>

use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;

use super::base64url;
use crate::common::*;

const HASH_SIZE: usize = 32;
const FLAGS_OFFSET: usize = 32;
/// Relying party ID hash, flags and signature counter.
const MIN_AUTHENTICATOR_DATA_SIZE: usize = 37;
const USER_PRESENT: u8 = 0x01;
const USER_VERIFIED: u8 = 0x04;

/// Browsers must write client data with `type` first and `challenge` second, so the start of
/// the JSON is known once the challenge is.
const CLIENT_DATA_PREFIX: &[u8] = br#"{"type":"webauthn.get","challenge":""#;

/// The part of a passkey's answer that the program can neither derive nor read from the
/// secp256r1 precompile. The precompile instruction carries the rest: the signature, and the
/// signed message, which is the authenticator data followed by the hash of the client data.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct WebAuthnAssertion {
    /// The client data JSON from the quote that closes the challenge to its end.
    pub client_data_tail: Vec<u8>,
}

impl WebAuthnAssertion {
    /// Checks that `signed`, a message verified for the passkey, is a `webauthn.get` over
    /// `challenge` made with user verification.
    pub fn verify(&self, signed: &[u8], challenge: &[u8; 32]) -> Result<()> {
        let authenticator_data_size = signed
            .len()
            .checked_sub(HASH_SIZE)
            .filter(|size| *size >= MIN_AUTHENTICATOR_DATA_SIZE)
            .ok_or(AmbitError::InvalidPasskeyAssertion)?;
        let (authenticator_data, client_data_hash) = signed.split_at(authenticator_data_size);

        let required = USER_PRESENT | USER_VERIFIED;
        require!(
            authenticator_data[FLAGS_OFFSET] & required == required,
            AmbitError::InvalidPasskeyAssertion
        );
        require!(
            self.client_data_hash(challenge)? == client_data_hash,
            AmbitError::PasskeyChallengeMismatch
        );
        Ok(())
    }

    /// Hash of the client data a browser writes for `challenge`. Rebuilding the JSON here means
    /// a signature over any other challenge, or another ceremony type, cannot match.
    fn client_data_hash(&self, challenge: &[u8; 32]) -> Result<[u8; HASH_SIZE]> {
        require!(
            self.client_data_tail.first() == Some(&b'"'),
            AmbitError::InvalidPasskeyAssertion
        );
        let challenge = base64url::encode(challenge);
        Ok(hashv(&[CLIENT_DATA_PREFIX, &challenge, &self.client_data_tail]).to_bytes())
    }
}

#[cfg(test)]
mod tests {
    use solana_sha256_hasher::hash;

    use super::*;
    use crate::states::test_util::assert_refused;

    const CHALLENGE: [u8; 32] = [7; 32];
    const TAIL: &str = r#"","origin":"https://example.org","crossOrigin":false}"#;

    fn assertion() -> WebAuthnAssertion {
        WebAuthnAssertion {
            client_data_tail: TAIL.as_bytes().to_vec(),
        }
    }

    fn authenticator_data(flags: u8) -> Vec<u8> {
        let mut data = vec![0xAA; MIN_AUTHENTICATOR_DATA_SIZE];
        data[FLAGS_OFFSET] = flags;
        data
    }

    /// What an authenticator signs for the client data `{"type":"<kind>","challenge":"<challenge>` + TAIL.
    fn signed(authenticator_data: &[u8], kind: &str, challenge: &[u8]) -> Vec<u8> {
        let challenge = String::from_utf8(base64url::encode(challenge)).unwrap();
        let client_data = format!(r#"{{"type":"{kind}","challenge":"{challenge}{TAIL}"#);
        [authenticator_data, hash(client_data.as_bytes()).as_ref()].concat()
    }

    fn user_verified() -> Vec<u8> {
        authenticator_data(USER_PRESENT | USER_VERIFIED)
    }

    #[test]
    fn accepts_a_user_verified_assertion_over_the_challenge() {
        let signed = signed(&user_verified(), "webauthn.get", &CHALLENGE);
        assert!(assertion().verify(&signed, &CHALLENGE).is_ok());
    }

    #[test]
    fn accepts_authenticator_data_with_extensions() {
        let mut authenticator_data = user_verified();
        authenticator_data.extend([0xEE; 20]);
        let signed = signed(&authenticator_data, "webauthn.get", &CHALLENGE);
        assert!(assertion().verify(&signed, &CHALLENGE).is_ok());
    }

    #[test]
    fn refuses_an_assertion_without_user_presence_or_verification() {
        for flags in [0, USER_PRESENT, USER_VERIFIED] {
            let signed = signed(&authenticator_data(flags), "webauthn.get", &CHALLENGE);
            assert_refused(
                assertion().verify(&signed, &CHALLENGE),
                AmbitError::InvalidPasskeyAssertion,
            );
        }
    }

    #[test]
    fn refuses_truncated_authenticator_data() {
        let signed = signed(&user_verified()[1..], "webauthn.get", &CHALLENGE);
        assert_refused(
            assertion().verify(&signed, &CHALLENGE),
            AmbitError::InvalidPasskeyAssertion,
        );
        assert_refused(
            assertion().verify(&[0; HASH_SIZE - 1], &CHALLENGE),
            AmbitError::InvalidPasskeyAssertion,
        );
    }

    #[test]
    fn refuses_a_registration_ceremony() {
        let signed = signed(&user_verified(), "webauthn.create", &CHALLENGE);
        assert_refused(
            assertion().verify(&signed, &CHALLENGE),
            AmbitError::PasskeyChallengeMismatch,
        );
    }

    #[test]
    fn refuses_another_challenge() {
        let signed = signed(&user_verified(), "webauthn.get", &[8; 32]);
        assert_refused(
            assertion().verify(&signed, &CHALLENGE),
            AmbitError::PasskeyChallengeMismatch,
        );
    }

    /// A longer challenge can encode to the expected one plus more characters. The tail must
    /// not be able to supply them.
    #[test]
    fn refuses_a_tail_that_extends_the_challenge() {
        let longer = [&CHALLENGE[..], &[0]].concat();
        let signed = signed(&user_verified(), "webauthn.get", &longer);

        let encoded = base64url::encode(&longer);
        let extension = &encoded[base64url::encode(&CHALLENGE).len()..];
        let stretched = WebAuthnAssertion {
            client_data_tail: [extension, TAIL.as_bytes()].concat(),
        };

        assert_refused(
            stretched.verify(&signed, &CHALLENGE),
            AmbitError::InvalidPasskeyAssertion,
        );
    }
}
