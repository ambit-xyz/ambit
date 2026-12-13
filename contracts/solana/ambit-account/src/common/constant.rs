pub const DISCRIMINATOR_SIZE: usize = 8;

pub const ACCOUNT_VERSION: u8 = 1;

pub const MAX_SIGNERS: usize = 4;
pub const MAX_POLICIES: usize = 2;
pub const MAX_PAYEES: usize = 20;

/// Spends a period cap remembers inside one window. A rule that reaches it refuses payments
/// until the oldest spend ages out.
pub const MAX_HISTORY: usize = 256;
