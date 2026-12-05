use solana_program::program_error::ProgramError;

/// Custom deterministic error codes for the Turgalium Intelligence Program.
#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IntelError {
    /// Instruction data is malformed or has unexpected length.
    InvalidInstructionData = 6000,
    /// Protocol fee basis points MUST always be 0.
    NonZeroProtocolFee = 6001,
    /// Missing required signer signature.
    MissingRequiredSignature = 6002,
    /// Signer does not match the engine authority.
    UnauthorizedAuthority = 6003,
    /// Derived PDA does not match the provided account key.
    InvalidPda = 6004,
    /// Account is already initialized.
    AlreadyInitialized = 6005,
    /// Account discriminator or version does not match expected type.
    InvalidAccountData = 6006,
    /// Account owner is not this program.
    InvalidAccountOwner = 6007,
    /// Regime code must be in 0..=3.
    InvalidRegimeCode = 6008,
    /// A policy weight is outside [MIN_WEIGHT_BPS, MAX_WEIGHT_BPS].
    WeightOutOfBounds = 6009,
    /// Sum of all 8 policy weights must equal 10_000 bps.
    InvalidWeightSum = 6010,
    /// Single-epoch shift for a weight exceeded MAX_WEIGHT_SHIFT_BPS (500 bps).
    WeightShiftExceedsCap = 6011,
    /// Policy hash cannot be all-zero.
    ZeroPolicyHash = 6012,
    /// Strategy key hash or output mint cannot be all-zero.
    InvalidStrategyKey = 6013,
    /// APY or APR exceeds the 250% (25_000 bps) hard cap.
    ApyExceedsHardCap = 6014,
    /// Submitted APY is inconsistent with APR and compounding periods.
    AprApyInconsistent = 6015,
    /// Risk tier exceeds MAX_RISK_TIER (4).
    InvalidRiskTier = 6016,
    /// Regime bitmask must be non-zero and within 0x01..=0x0F.
    InvalidRegimeMask = 6017,
    /// Score bps must be <= 10_000.
    InvalidScore = 6018,
    /// Boolean flag byte must be 0 or 1.
    InvalidBooleanFlag = 6019,
    /// Strategy snapshot is stale relative to max_staleness_slots.
    StaleStrategySnapshot = 6020,
    /// Strategy APY is below the caller's min_apy_bps threshold.
    ApyBelowMinimum = 6021,
    /// Strategy risk tier exceeds the caller's max_risk_tier threshold.
    RiskTierExceedsMaximum = 6022,
    /// Strategy does not have 1-click execution enabled.
    OneClickDisabled = 6023,
    /// Checked arithmetic overflow or underflow.
    MathOverflow = 6024,
    /// System program account is required to allocate a new PDA account.
    InvalidSystemProgram = 6025,
}

impl From<IntelError> for ProgramError {
    fn from(e: IntelError) -> Self {
        ProgramError::Custom(e as u32)
    }
}
