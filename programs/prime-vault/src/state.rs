use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::program_error::ProgramError;

use crate::error::PrimeError;

/// Synchronized with the 24-market Prime Broker engine registry.
pub const MAX_MARKETS: usize = 24;
/// Shortest allowed delay between proposing and applying a config change.
#[cfg(not(feature = "devnet"))]
pub const MIN_TIMELOCK_SECS: u32 = 86_400;
#[cfg(feature = "devnet")]
pub const MIN_TIMELOCK_SECS: u32 = 60;
/// BPF Upgradeable Loader (`BPFLoaderUpgradeab1e11111111111111111111111`).
pub const BPF_LOADER_UPGRADEABLE_ID: [u8; 32] =
    pinocchio_pubkey::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
pub const VAULT_SEED: &[u8] = b"prime_vault";
pub const MARGIN_SEED: &[u8] = b"margin";
pub const PHOENIX_TRADER_AUTHORITY_SEED: &[u8] = b"phoenix_authority";
/// USDC SPL mint the vault accepts. Mainnet: `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`.
/// `--features devnet` builds use Circle's devnet USDC (`4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`).
#[cfg(not(feature = "devnet"))]
pub const MAINNET_USDC_MINT: [u8; 32] =
    pinocchio_pubkey::pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
#[cfg(feature = "devnet")]
pub const MAINNET_USDC_MINT: [u8; 32] =
    pinocchio_pubkey::pubkey!("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
/// SPL Token Program ID (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`).
pub const SPL_TOKEN_PROGRAM_ID: [u8; 32] =
    pinocchio_pubkey::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

/// Supported execution venues in the Prime Broker network.
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
#[borsh(use_discriminant = true)]
pub enum VenueCode {
    Phoenix = 0,
    Pacifica = 1,
    Backpack = 2,
    Imperial = 3,
}

impl VenueCode {
    pub fn from_u8(val: u8) -> Result<Self, ProgramError> {
        match val {
            0 => Ok(Self::Phoenix),
            1 => Ok(Self::Pacifica),
            2 => Ok(Self::Backpack),
            3 => Ok(Self::Imperial),
            _ => Err(PrimeError::InvalidVenueCode.into()),
        }
    }
}

/// Global Prime Broker vault configuration PDA (`[b"prime_vault"]`).
#[derive(Debug, Clone, BorshSerialize, BorshDeserialize, PartialEq, Eq)]
pub struct PrimeVaultConfig {
    pub initialized: bool,
    pub admin: [u8; 32],
    /// Authorized off-chain Prime Broker keeper/attester for omnibus fills.
    pub keeper: [u8; 32],
    /// Vault PDA bump used to sign Phoenix Perps CPI calls.
    pub phoenix_authority_bump: u8,
    /// Directional initial margin requirement in bps (e.g., 1000 = 10% / 10x leverage).
    pub initial_margin_bps: u16,
    /// Directional maintenance margin requirement in bps (e.g., 500 = 5%).
    pub maintenance_margin_bps: u16,
    /// Cross-venue basis/legging buffer on offsetting hedged notional in bps (e.g., 150 = 1.5%).
    pub hedge_basis_buffer_bps: u16,
    /// Liquidation penalty in bps (e.g., 250 = 2.5%, split 50/50 insurance fund + liquidator).
    pub liquidation_penalty_bps: u16,
    /// Total unified USDC deposits tracked by the vault (6 decimals).
    pub total_deposits_usdc: u64,
    /// Protocol insurance fund accumulated from liquidations (6 decimals).
    pub insurance_fund_usdc: u64,
    /// Can pause the vault and cancel a pending change immediately; cannot change config.
    pub guardian: [u8; 32],
    /// While paused: no deposits, fills or Phoenix orders. Withdrawals and liquidations still work.
    pub paused: bool,
    /// Delay (seconds) every config change must wait between proposal and application.
    pub timelock_secs: u32,
    /// Largest realized PnL (6 decimals, absolute) a single keeper attestation may credit or debit.
    pub max_attested_pnl_usdc: u64,
    /// Config change waiting out the timelock, if any.
    pub pending: Option<PendingConfig>,
}

/// A proposed replacement for every mutable config field, applied atomically after `eta`.
#[derive(Debug, Clone, BorshSerialize, BorshDeserialize, PartialEq, Eq)]
pub struct ConfigProposal {
    pub admin: [u8; 32],
    pub keeper: [u8; 32],
    pub guardian: [u8; 32],
    pub initial_margin_bps: u16,
    pub maintenance_margin_bps: u16,
    pub hedge_basis_buffer_bps: u16,
    pub liquidation_penalty_bps: u16,
    pub timelock_secs: u32,
    pub max_attested_pnl_usdc: u64,
}

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize, PartialEq, Eq)]
pub struct PendingConfig {
    pub proposal: ConfigProposal,
    /// Unix timestamp after which anyone may apply the change.
    pub eta: i64,
}

/// Per-market 4-venue position state for a single user.
/// Signed base sizes use 1e6 fixed-point units (+ = long, - = short).
/// Mark & entry prices use 1e6 fixed-point USD units.
#[derive(Debug, Clone, Copy, Default, BorshSerialize, BorshDeserialize, PartialEq, Eq)]
pub struct MarketExposure {
    /// Market ID (0..23 matching SUPPORTED_MARKETS)
    pub market_id: u16,
    pub active: bool,
    /// Signed base positions across all 4 integrated venues (1e6 units).
    pub phoenix_base_e6: i64,
    pub pacifica_base_e6: i64,
    pub backpack_base_e6: i64,
    pub imperial_base_e6: i64,
    /// Average entry prices across all 4 venues (1e6 USD).
    pub phoenix_entry_e6: u64,
    pub pacifica_entry_e6: u64,
    pub backpack_entry_e6: u64,
    pub imperial_entry_e6: u64,
    /// Latest oracle/mark price (1e6 USD).
    pub last_mark_e6: u64,
}

impl MarketExposure {
    pub fn apply_venue_fill(
        &mut self,
        venue: VenueCode,
        base_delta_e6: i64,
        fill_price_e6: u64,
    ) -> Result<(), ProgramError> {
        match venue {
            VenueCode::Phoenix => {
                self.phoenix_base_e6 = self
                    .phoenix_base_e6
                    .checked_add(base_delta_e6)
                    .ok_or(PrimeError::ArithmeticOverflow)?;
                self.phoenix_entry_e6 = fill_price_e6;
            }
            VenueCode::Pacifica => {
                self.pacifica_base_e6 = self
                    .pacifica_base_e6
                    .checked_add(base_delta_e6)
                    .ok_or(PrimeError::ArithmeticOverflow)?;
                self.pacifica_entry_e6 = fill_price_e6;
            }
            VenueCode::Backpack => {
                self.backpack_base_e6 = self
                    .backpack_base_e6
                    .checked_add(base_delta_e6)
                    .ok_or(PrimeError::ArithmeticOverflow)?;
                self.backpack_entry_e6 = fill_price_e6;
            }
            VenueCode::Imperial => {
                self.imperial_base_e6 = self
                    .imperial_base_e6
                    .checked_add(base_delta_e6)
                    .ok_or(PrimeError::ArithmeticOverflow)?;
                self.imperial_entry_e6 = fill_price_e6;
            }
        }
        self.last_mark_e6 = fill_price_e6;
        Ok(())
    }
}

/// Per-user unified cross-venue margin account PDA (`[b"margin", owner]`).
/// Uses heap-allocated `Vec<MarketExposure>` (capped at `MAX_MARKETS = 24`) to stay
/// well within Solana's 4096-byte sBPF stack frame limit.
#[derive(Debug, Clone, BorshSerialize, BorshDeserialize, PartialEq, Eq)]
pub struct UserMarginAccount {
    pub initialized: bool,
    pub owner: [u8; 32],
    /// Unified USDC collateral balance (6 decimals, 1 USDC = 1_000_000).
    pub collateral_usdc: i64,
    /// Realized PnL accumulated across all 4 venues (6 decimals).
    pub realized_pnl_usdc: i64,
    /// Monotonic nonce for keeper attestations (replay protection).
    pub pacifica_attestation_nonce: u64,
    pub positions: Vec<MarketExposure>,
}

impl UserMarginAccount {
    pub fn new(owner: [u8; 32]) -> Self {
        Self {
            initialized: true,
            owner,
            collateral_usdc: 0,
            realized_pnl_usdc: 0,
            pacifica_attestation_nonce: 0,
            positions: Vec::new(),
        }
    }

    pub fn get_or_create_market_mut(
        &mut self,
        market_id: u16,
    ) -> Result<&mut MarketExposure, ProgramError> {
        if let Some(idx) = self
            .positions
            .iter()
            .position(|p| p.active && p.market_id == market_id)
        {
            return Ok(&mut self.positions[idx]);
        }
        if let Some(idx) = self.positions.iter().position(|p| !p.active) {
            self.positions[idx] = MarketExposure {
                market_id,
                active: true,
                ..Default::default()
            };
            return Ok(&mut self.positions[idx]);
        }
        if self.positions.len() >= MAX_MARKETS {
            return Err(PrimeError::MaxMarketsExceeded.into());
        }
        self.positions.push(MarketExposure {
            market_id,
            active: true,
            ..Default::default()
        });
        Ok(self.positions.last_mut().unwrap())
    }
}
