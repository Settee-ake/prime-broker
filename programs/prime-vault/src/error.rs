use pinocchio::program_error::ProgramError;

#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrimeError {
    InvalidInstructionData = 6000,
    UnauthorizedAuthority = 6001,
    UnauthorizedKeeper = 6002,
    InvalidPdaSeeds = 6003,
    InsufficientMargin = 6004,
    InsufficientCollateral = 6005,
    MaxMarketsExceeded = 6006,
    ArithmeticOverflow = 6007,
    InvalidAccountData = 6008,
    AlreadyInitialized = 6009,
    InvalidProgramId = 6010,
    AccountNotLiquidatable = 6011,
    InvalidVenueCode = 6012,
    VaultPaused = 6013,
    TimelockNotElapsed = 6014,
    NoPendingChange = 6015,
    InvalidConfig = 6016,
    AttestationLimitExceeded = 6017,
}

impl From<PrimeError> for ProgramError {
    fn from(err: PrimeError) -> Self {
        ProgramError::Custom(err as u32)
    }
}
