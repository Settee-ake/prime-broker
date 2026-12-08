use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::{ProgramResult, msg};

use crate::error::PrimeError;
use crate::instructions::deposit_withdraw::write_borsh;
use crate::margin::compute_margin_summary;
use crate::state::{MARGIN_SEED, PrimeVaultConfig, UserMarginAccount, VAULT_SEED, VenueCode};

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct AttestVenueFillParams {
    pub market_id: u16,
    /// VenueCode u8: 0 = Phoenix, 1 = Pacifica, 2 = Backpack, 3 = Imperial.
    pub venue_code: u8,
    /// Signed base delta filled on the venue omnibus account (1e6 units).
    pub base_delta_e6: i64,
    /// Fill / mark price in 1e6 USD.
    pub fill_price_e6: u64,
    /// Realized PnL delta from closing/reducing a venue leg (1e6 USD).
    pub realized_pnl_delta_e6: i64,
    /// Strictly increasing attestation nonce to prevent replay.
    pub nonce: u64,
}

/// Records an off-chain venue omnibus fill (Pacifica, Backpack, or Imperial) attested
/// by the authorized Prime Broker keeper and enforces 4-venue net-delta margin on Solana.
///
/// Accounts:
/// 0. `[signer]` keeper
/// 1. `[]` vault_config PDA
/// 2. `[writable]` user_margin PDA
pub fn process(accounts: &[AccountInfo], params: &AttestVenueFillParams) -> ProgramResult {
    if accounts.len() < 3 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let keeper = &accounts[0];
    let vault_acc = &accounts[1];
    let margin_acc = &accounts[2];

    if !keeper.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }

    let venue = VenueCode::from_u8(params.venue_code)?;
    let (expected_vault, _) = find_program_address(&[VAULT_SEED], &crate::ID);
    if vault_acc.key() != &expected_vault {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }
    let config = PrimeVaultConfig::deserialize(&mut &vault_acc.try_borrow_data()?[..])
        .map_err(|_| PrimeError::InvalidAccountData)?;
    if keeper.key() != &config.keeper {
        return Err(PrimeError::UnauthorizedKeeper.into());
    }
    crate::governance::ensure_not_paused(&config)?;
    crate::governance::ensure_attestation_within_limit(&config, params.realized_pnl_delta_e6)?;

    let mut margin_data = margin_acc.try_borrow_mut_data()?;
    let mut account = UserMarginAccount::deserialize(&mut &margin_data[..])
        .map_err(|_| PrimeError::InvalidAccountData)?;
    let (expected_margin, _) = find_program_address(&[MARGIN_SEED, &account.owner], &crate::ID);
    if margin_acc.key() != &expected_margin {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }
    if params.nonce <= account.pacifica_attestation_nonce {
        return Err(PrimeError::InvalidInstructionData.into());
    }

    account.pacifica_attestation_nonce = params.nonce;
    account.realized_pnl_usdc = account
        .realized_pnl_usdc
        .checked_add(params.realized_pnl_delta_e6)
        .ok_or(PrimeError::ArithmeticOverflow)?;
    account.collateral_usdc = account
        .collateral_usdc
        .checked_add(params.realized_pnl_delta_e6)
        .ok_or(PrimeError::ArithmeticOverflow)?;

    let pos = account.get_or_create_market_mut(params.market_id)?;
    pos.apply_venue_fill(venue, params.base_delta_e6, params.fill_price_e6)?;

    let summary = compute_margin_summary(&config, &account)?;
    if summary.free_collateral_e6 < 0 {
        return Err(PrimeError::InsufficientMargin.into());
    }

    write_borsh(&account, &mut margin_data)?;
    msg!("prime-vault: 4-venue omnibus fill attested & cross-venue margin verified");
    Ok(())
}
