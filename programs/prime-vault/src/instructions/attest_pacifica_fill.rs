use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::{ProgramResult, msg};

use crate::error::PrimeError;
use crate::instructions::deposit_withdraw::write_borsh;
use crate::margin::compute_margin_summary;
use crate::state::{MARGIN_SEED, PrimeVaultConfig, UserMarginAccount, VAULT_SEED};

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct AttestPacificaFillParams {
    pub market_id: u16,
    /// Signed base delta filled on Pacifica omnibus account (1e6 units).
    pub base_delta_e6: i64,
    /// Fill / mark price in 1e6 USD.
    pub fill_price_e6: u64,
    /// Realized PnL delta from closing/reducing a Pacifica leg (1e6 USD).
    pub realized_pnl_delta_e6: i64,
    /// Strictly increasing attestation nonce to prevent replay.
    pub nonce: u64,
}

/// Records an off-chain Pacifica omnibus fill attested by the authorized Prime Broker keeper
/// and enforces cross-venue net-delta margin on Solana.
///
/// Accounts:
/// 0. `[signer]` keeper
/// 1. `[]` vault_config PDA
/// 2. `[writable]` user_margin PDA
pub fn process(accounts: &[AccountInfo], params: &AttestPacificaFillParams) -> ProgramResult {
    if accounts.len() < 3 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let keeper = &accounts[0];
    let vault_acc = &accounts[1];
    let margin_acc = &accounts[2];

    if !keeper.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }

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
    pos.pacifica_base_e6 = pos
        .pacifica_base_e6
        .checked_add(params.base_delta_e6)
        .ok_or(PrimeError::ArithmeticOverflow)?;
    pos.pacifica_entry_e6 = params.fill_price_e6;
    pos.last_mark_e6 = params.fill_price_e6;

    let summary = compute_margin_summary(&config, &account)?;
    if summary.free_collateral_e6 < 0 {
        return Err(PrimeError::InsufficientMargin.into());
    }

    write_borsh(&account, &mut margin_data)?;
    msg!("prime-vault: Pacifica omnibus fill attested & cross-venue margin updated");
    Ok(())
}
