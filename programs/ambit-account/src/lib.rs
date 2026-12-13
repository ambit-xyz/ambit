//! `ambit-account`: a smart account for SPL tokens.
//!
//! The account holds funds in a vault and decides what may leave through context rules. The
//! owner's Default rule manages rules and withdraws. A Token rule lets its signers transfer one
//! mint, and only while every policy on the rule passes. The program has no admin instruction.

use anchor_lang::prelude::*;

pub mod common;
pub mod states;

declare_id!("AWaTJxjsVFv7txTpTtbjoW8m4ztMD79NeNHfF3fSZTEq");

#[program]
pub mod ambit_account {}
