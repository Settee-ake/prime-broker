use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::clock::Clock;
use pinocchio::{ProgramResult, msg};

use crate::error::PrimeError;
use crate::governance;
use crate::instructions::deposit_withdraw::{read_borsh, write_borsh};
use crate::state::{ConfigProposal, PrimeVaultConfig, VAULT_SEED};

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct SetPausedParams {
    pub paused: bool,
}

/// Shared account layout: 0. `[signer]` authority, 1. `[writable]` vault_config PDA.
fn load<'a>(
    accounts: &'a [AccountInfo],
    need_signer: bool,
) -> Result<(&'a AccountInfo, &'a AccountInfo, PrimeVaultConfig), ProgramError> {
    if accounts.len() < 2 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let signer = &accounts[0];
    let vault_acc = &accounts[1];
    if need_signer && !signer.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let (expected_vault, _) = find_program_address(&[VAULT_SEED], &crate::ID);
    if vault_acc.key() != &expected_vault || !vault_acc.is_owned_by(&crate::ID) {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }
    let cfg: PrimeVaultConfig = read_borsh(&vault_acc.try_borrow_data()?)?;
    if !cfg.initialized {
        return Err(PrimeError::InvalidAccountData.into());
    }
    Ok((signer, vault_acc, cfg))
}

pub fn process_propose(accounts: &[AccountInfo], proposal: ConfigProposal) -> ProgramResult {
    let (signer, vault_acc, mut cfg) = load(accounts, true)?;
    let now = Clock::get()?.unix_timestamp;
    governance::propose(&mut cfg, signer.key(), proposal, now)?;
    write_borsh(&cfg, &mut vault_acc.try_borrow_mut_data()?)?;
    msg!("prime-vault: config change proposed (timelocked)");
    Ok(())
}

pub fn process_apply(accounts: &[AccountInfo]) -> ProgramResult {
    let (_, vault_acc, mut cfg) = load(accounts, false)?;
    let now = Clock::get()?.unix_timestamp;
    governance::apply(&mut cfg, now)?;
    write_borsh(&cfg, &mut vault_acc.try_borrow_mut_data()?)?;
    msg!("prime-vault: config change applied");
    Ok(())
}

pub fn process_cancel(accounts: &[AccountInfo]) -> ProgramResult {
    let (signer, vault_acc, mut cfg) = load(accounts, true)?;
    governance::cancel(&mut cfg, signer.key())?;
    write_borsh(&cfg, &mut vault_acc.try_borrow_mut_data()?)?;
    msg!("prime-vault: pending config change cancelled");
    Ok(())
}

pub fn process_set_paused(accounts: &[AccountInfo], params: &SetPausedParams) -> ProgramResult {
    let (signer, vault_acc, mut cfg) = load(accounts, true)?;
    governance::set_paused(&mut cfg, signer.key(), params.paused)?;
    write_borsh(&cfg, &mut vault_acc.try_borrow_mut_data()?)?;
    msg!(if params.paused {
        "prime-vault: paused"
    } else {
        "prime-vault: unpaused"
    });
    Ok(())
}
