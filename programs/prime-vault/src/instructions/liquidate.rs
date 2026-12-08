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
pub struct LiquidateParams {
    /// Latest verified mark prices applied before evaluating health (market_id, mark_e6).
    pub market_id: u16,
    pub mark_price_e6: u64,
}

/// Deterministic liquidation accounting helper (unit-testable without BPF runtime).
pub fn execute_liquidation_accounting(
    config: &mut PrimeVaultConfig,
    account: &mut UserMarginAccount,
    market_id: u16,
    mark_price_e6: u64,
) -> Result<(u64, u64), ProgramError> {
    if mark_price_e6 > 0 {
        if let Some(pos) = account
            .positions
            .iter_mut()
            .find(|p| p.active && p.market_id == market_id)
        {
            pos.last_mark_e6 = mark_price_e6;
        }
    }

    let summary = compute_margin_summary(config, account)?;
    if !summary.is_liquidatable {
        return Err(PrimeError::AccountNotLiquidatable.into());
    }

    // Liquidation penalty on gross notional, capped at remaining positive equity.
    let raw_penalty =
        ((summary.gross_notional_e6 as u128) * (config.liquidation_penalty_bps as u128)) / 10_000;
    let remaining_equity = summary.equity_e6.max(0) as u64;
    let penalty_usdc = (raw_penalty as u64).min(remaining_equity);
    let insurance_share = penalty_usdc / 2;
    let liquidator_bounty = penalty_usdc - insurance_share;

    // Settle account equity minus penalty and flatten all 4-venue exposures.
    account.collateral_usdc = (remaining_equity - penalty_usdc) as i64;
    account.positions.clear();
    config.insurance_fund_usdc = config
        .insurance_fund_usdc
        .checked_add(insurance_share)
        .ok_or(PrimeError::ArithmeticOverflow)?;

    Ok((insurance_share, liquidator_bounty))
}

/// Cross-venue liquidation. Anyone may liquidate against the marks already stored on the
/// account; only the keeper may supply a fresh mark price (otherwise a caller could pick a
/// price that makes any account liquidatable).
/// When equity < unified maintenance margin, flattens all 4-venue exposures and splits
/// the liquidation penalty 50/50 between the protocol Insurance Fund and the liquidator.
///
/// Accounts:
/// 0. `[signer]` liquidator (keeper or permissionless searcher)
/// 1. `[writable]` vault_config PDA
/// 2. `[writable]` user_margin PDA
pub fn process(accounts: &[AccountInfo], params: &LiquidateParams) -> ProgramResult {
    if accounts.len() < 3 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let liquidator = &accounts[0];
    let vault_acc = &accounts[1];
    let margin_acc = &accounts[2];

    if !liquidator.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }

    let (expected_vault, _) = find_program_address(&[VAULT_SEED], &crate::ID);
    if vault_acc.key() != &expected_vault {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }

    let mut vault_data = vault_acc.try_borrow_mut_data()?;
    let mut config = PrimeVaultConfig::deserialize(&mut &vault_data[..])
        .map_err(|_| PrimeError::InvalidAccountData)?;

    let mut margin_data = margin_acc.try_borrow_mut_data()?;
    let mut account = UserMarginAccount::deserialize(&mut &margin_data[..])
        .map_err(|_| PrimeError::InvalidAccountData)?;

    let (expected_margin, _) = find_program_address(&[MARGIN_SEED, &account.owner], &crate::ID);
    if margin_acc.key() != &expected_margin {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }

    if params.mark_price_e6 > 0 && liquidator.key() != &config.keeper {
        return Err(PrimeError::UnauthorizedKeeper.into());
    }

    execute_liquidation_accounting(
        &mut config,
        &mut account,
        params.market_id,
        params.mark_price_e6,
    )?;

    write_borsh(&config, &mut vault_data)?;
    write_borsh(&account, &mut margin_data)?;
    msg!("prime-vault: cross-venue liquidation executed & insurance fund credited");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::VenueCode;

    #[test]
    fn liquidates_unhealthy_account_and_credits_insurance_fund() {
        let mut cfg = PrimeVaultConfig {
            initialized: true,
            admin: [1u8; 32],
            keeper: [2u8; 32],
            phoenix_authority_bump: 255,
            initial_margin_bps: 1000,
            maintenance_margin_bps: 500,
            hedge_basis_buffer_bps: 150,
            liquidation_penalty_bps: 250,
            total_deposits_usdc: 400_000_000,
            insurance_fund_usdc: 0,
            guardian: [3u8; 32],
            paused: false,
            timelock_secs: crate::state::MIN_TIMELOCK_SECS,
            max_attested_pnl_usdc: 50_000_000_000,
            pending: None,
        };
        let mut acct = UserMarginAccount::new([9u8; 32]);
        acct.collateral_usdc = 400_000_000; // $400

        let pos = acct.get_or_create_market_mut(0).unwrap();
        pos.apply_venue_fill(VenueCode::Phoenix, 100_000_000, 60_000_000)
            .unwrap();

        // Healthy at $60 -> liquidation must be rejected
        assert!(execute_liquidation_accounting(&mut cfg, &mut acct, 0, 60_000_000).is_err());

        // Drops to $58 -> $200 equity < $290 MM -> liquidation succeeds!
        let (ins, bounty) =
            execute_liquidation_accounting(&mut cfg, &mut acct, 0, 58_000_000).unwrap();
        assert!(ins > 0 && bounty > 0);
        assert_eq!(cfg.insurance_fund_usdc, ins);
        assert_eq!(acct.positions.iter().filter(|p| p.active).count(), 0);
        assert!(acct.collateral_usdc < 200_000_000);
    }
}
