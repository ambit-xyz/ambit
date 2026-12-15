//! Reads what the secp256r1 precompile verified.
//!
//! References:
//! - SIMD-0075, the precompile's specification (instruction data, offsets, low-S rule):
//!   <https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0075-precompile-for-secp256r1-sigverify.md>
//! - The validator's implementation, `verify` and `get_data_slice`:
//!   <https://github.com/anza-xyz/agave/blob/master/precompiles/src/secp256r1.rs>
//! - `Secp256r1SignatureOffsets` and the layout constants:
//!   <https://github.com/anza-xyz/solana-sdk/blob/master/secp256r1-program/src/lib.rs>

use anchor_lang::prelude::*;
use solana_instructions_sysvar::get_instruction_relative;
use solana_sdk_ids::secp256r1_program;

use crate::common::*;

const OFFSETS_START: usize = 2;
const OFFSETS_SIZE: usize = 14;
/// The precompile's marker for data held in its own instruction.
const SAME_INSTRUCTION: u16 = u16::MAX;

/// A message the secp256r1 precompile verified for `public_key` in this transaction.
#[derive(Debug, PartialEq, Eq)]
pub struct VerifiedMessage {
    pub public_key: [u8; SECP256R1_PUBKEY_SIZE],
    pub message: Vec<u8>,
}

impl VerifiedMessage {
    /// Reads the instruction right before the current one. A transaction with a failing
    /// precompile instruction never runs, so finding it there means the signature is valid.
    pub fn preceding(instructions: &AccountInfo) -> Result<Self> {
        let instruction = get_instruction_relative(-1, instructions)
            .map_err(|_| AmbitError::PasskeyNotVerified)?;
        require_keys_eq!(
            instruction.program_id,
            secp256r1_program::ID,
            AmbitError::PasskeyNotVerified
        );
        Self::parse(&instruction.data).ok_or(AmbitError::PasskeyNotVerified.into())
    }

    /// Takes the first signature entry of the precompile's instruction data.
    fn parse(data: &[u8]) -> Option<Self> {
        let offsets = data.get(OFFSETS_START..OFFSETS_START + OFFSETS_SIZE)?;
        let field = |index: usize| u16::from_le_bytes([offsets[2 * index], offsets[2 * index + 1]]);
        let [_, _, key_offset, key_instruction, message_offset, message_size, message_instruction] =
            std::array::from_fn(field);

        // The precompile can verify bytes of another instruction. Those are not the bytes here.
        if [key_instruction, message_instruction] != [SAME_INSTRUCTION; 2] {
            return None;
        }

        let slice = |offset: u16, size: usize| {
            let start = usize::from(offset);
            data.get(start..start.checked_add(size)?)
        };
        Some(Self {
            public_key: slice(key_offset, SECP256R1_PUBKEY_SIZE)?.try_into().ok()?,
            message: slice(message_offset, usize::from(message_size))?.to_vec(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: [u8; SECP256R1_PUBKEY_SIZE] = [0x02; SECP256R1_PUBKEY_SIZE];
    const MESSAGE: &[u8] = b"signed bytes";
    const KEY_OFFSET: u16 = 80;
    const MESSAGE_OFFSET: u16 = 113;

    fn instruction_data(offsets: [u16; 7]) -> Vec<u8> {
        let mut data = vec![1, 0];
        data.extend(offsets.iter().flat_map(|field| field.to_le_bytes()));
        data.extend([0; 64]);
        data.extend(KEY);
        data.extend(MESSAGE);
        data
    }

    fn offsets() -> [u16; 7] {
        [
            16,
            SAME_INSTRUCTION,
            KEY_OFFSET,
            SAME_INSTRUCTION,
            MESSAGE_OFFSET,
            MESSAGE.len() as u16,
            SAME_INSTRUCTION,
        ]
    }

    #[test]
    fn reads_the_key_and_the_message() {
        let verified = VerifiedMessage::parse(&instruction_data(offsets())).unwrap();
        assert_eq!(verified.public_key, KEY);
        assert_eq!(verified.message, MESSAGE);
    }

    #[test]
    fn refuses_a_key_or_message_held_in_another_instruction() {
        for field in [3, 6] {
            let mut offsets = offsets();
            offsets[field] = 0;
            assert_eq!(VerifiedMessage::parse(&instruction_data(offsets)), None);
        }
    }

    #[test]
    fn refuses_offsets_outside_the_data() {
        let mut past_the_end = offsets();
        past_the_end[5] += 1;
        assert_eq!(
            VerifiedMessage::parse(&instruction_data(past_the_end)),
            None
        );

        let mut overflowing = offsets();
        overflowing[2] = u16::MAX;
        assert_eq!(VerifiedMessage::parse(&instruction_data(overflowing)), None);

        assert_eq!(VerifiedMessage::parse(&[1, 0, 16]), None);
    }
}
