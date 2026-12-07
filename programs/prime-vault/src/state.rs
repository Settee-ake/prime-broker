use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::program_error::ProgramError;

use crate::error::PrimeError;

pub const MAX_MARKETS: usize = 8;
pub const VAULT_SEED: &[u8] = b"prime_vault";
pub const MARGIN_SEED: &[u8] = b"margin";
pub const PHOENIX_TRADER_AUTHORITY_SEED: &[u8] = b"phoenix_authority";
/// Solana Mainnet USDC SPL mint (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`).
pub const MAINNET_USDC_MINT: [u8; 32] =
    pinocchio_pubkey::pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
/// SPL Token Program ID (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`).
pub const SPL_TOKEN_PROGRAM_ID: [u8; 32] =
    pinocchio_pubkey::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

/// Global Prime Broker vault configuration PDA (`[b"prime_vault"]`).
#[derive(Debug, Clone, BorshSerialize, BorshDeserialize, PartialEq, Eq)]
pub struct PrimeVaultConfig {
    pub initialized: bool,
    pub admin: [u8; 32],
    /// Authorized off-chain Prime Broker keeper/attester for Pacifica omnibus fills.
    pub keeper: [u8; 32],
    /// Vault PDA bump used to sign Phoenix Perps CPI calls.
    pub phoenix_authority_bump: u8,
    /// Directional initial margin requirement in bps (e.g., 1000 = 10% / 10x leverage).
    pub initial_margin_bps: u16,
    /// Directional maintenance margin requirement in bps (e.g., 500 = 5%).
    pub maintenance_margin_bps: u16,
    /// Cross-venue basis/legging buffer on offsetting hedged notional in bps (e.g., 150 = 1.5%).
    pub hedge_basis_buffer_bps: u16,
    /// Total unified USDC deposits tracked by the vault (6 decimals).
    pub total_deposits_usdc: u64,
}

/// Per-market cross-venue position state for a single user.
/// Signed base sizes use 1e6 fixed-point units (+ = long, - = short).
/// Mark & entry prices use 1e6 fixed-point USD units.
#[derive(Debug, Clone, Copy, Default, BorshSerialize, BorshDeserialize, PartialEq, Eq)]
pub struct MarketExposure {
    /// Market ID (0 = SOL-PERP, 1 = BTC-PERP, 2 = ETH-PERP, etc.)
    pub market_id: u16,
    pub active: bool,
    /// Signed base position on Phoenix Perps (1e6 units).
    pub phoenix_base_e6: i64,
    /// Signed base position on Pacifica (1e6 units).
    pub pacifica_base_e6: i64,
    /// Average entry price on Phoenix (1e6 USD).
    pub phoenix_entry_e6: u64,
    /// Average entry price on Pacifica (1e6 USD).
    pub pacifica_entry_e6: u64,
    /// Latest oracle/mark price (1e6 USD).
    pub last_mark_e6: u64,
}

/// Per-user unified cross-venue margin account PDA (`[b"margin", owner]`).
#[derive(Debug, Clone, BorshSerialize, BorshDeserialize, PartialEq, Eq)]
pub struct UserMarginAccount {
    pub initialized: bool,
    pub owner: [u8; 32],
    /// Unified USDC collateral balance (6 decimals, 1 USDC = 1_000_000).
    pub collateral_usdc: i64,
    /// Realized PnL accumulated across venues (6 decimals).
    pub realized_pnl_usdc: i64,
    /// Monotonic nonce for Pacifica keeper attestations (replay protection).
    pub pacifica_attestation_nonce: u64,
    pub positions: [MarketExposure; MAX_MARKETS],
}

impl UserMarginAccount {
    pub fn new(owner: [u8; 32]) -> Self {
        Self {
            initialized: true,
            owner,
            collateral_usdc: 0,
            realized_pnl_usdc: 0,
            pacifica_attestation_nonce: 0,
            positions: [MarketExposure::default(); MAX_MARKETS],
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
        Err(PrimeError::MaxMarketsExceeded.into())
    }
}
