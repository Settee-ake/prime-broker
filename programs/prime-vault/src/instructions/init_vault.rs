use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program::invoke_signed;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::rent::Rent;
use pinocchio::{ProgramResult, msg, seeds};

use crate::error::PrimeError;
use crate::governance::{upgrade_authority_from_program_data, validate_proposal};
use crate::state::{
    BPF_LOADER_UPGRADEABLE_ID, ConfigProposal, PHOENIX_TRADER_AUTHORITY_SEED, PrimeVaultConfig,
    VAULT_SEED,
};

pub const VAULT_ACCOUNT_SPACE: usize = 512;
pub const MARGIN_ACCOUNT_SPACE: usize = 2048;
const SYSTEM_PROGRAM_ID: Pubkey = [0u8; 32];

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct InitVaultParams {
    pub keeper: [u8; 32],
    pub initial_margin_bps: u16,
    pub maintenance_margin_bps: u16,
    pub hedge_basis_buffer_bps: u16,
    /// Config admin; use a Squads multisig vault address on mainnet.
    pub admin: [u8; 32],
    /// Pause/veto key; a separate hot-ish key or a smaller multisig.
    pub guardian: [u8; 32],
    pub timelock_secs: u32,
    pub max_attested_pnl_usdc: u64,
}

/// Helper to create a program-owned PDA via System Program `CreateAccount` CPI.
pub fn create_pda_if_needed(
    payer: &AccountInfo,
    pda: &AccountInfo,
    system_program: &AccountInfo,
    space: usize,
    signer_seeds: &[pinocchio::instruction::Seed],
) -> ProgramResult {
    if pda.lamports() > 0 {
        return Ok(());
    }
    let rent = Rent::get()?;
    let lamports = rent.minimum_balance(space);

    // SystemInstruction::CreateAccount = discriminator 0 (u32 LE) + lamports (u64 LE) + space (u64 LE) + owner (32 bytes)
    let mut data = [0u8; 52];
    data[0..4].copy_from_slice(&0u32.to_le_bytes());
    data[4..12].copy_from_slice(&lamports.to_le_bytes());
    data[12..20].copy_from_slice(&(space as u64).to_le_bytes());
    data[20..52].copy_from_slice(&crate::ID);

    let accounts = [
        AccountMeta::writable_signer(payer.key()),
        AccountMeta::writable_signer(pda.key()),
    ];
    let ix = Instruction {
        program_id: &SYSTEM_PROGRAM_ID,
        accounts: &accounts,
        data: &data,
    };
    invoke_signed(
        &ix,
        &[payer, pda, system_program],
        &[Signer::from(signer_seeds)],
    )
}

/// Only the program's upgrade authority can initialize, so nobody can front-run the
/// first init after deploy and claim the vault. The config admin it sets can (and on
/// mainnet should) be a different key: a Squads multisig vault.
///
/// Accounts:
/// 0. `[signer, writable]` upgrade authority (fee payer)
/// 1. `[writable]` vault_config PDA (`[b"prime_vault"]`)
/// 2. `[]` system_program
/// 3. `[]` this program's ProgramData account (BPF Upgradeable Loader)
pub fn process(accounts: &[AccountInfo], params: &InitVaultParams) -> ProgramResult {
    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let admin = &accounts[0];
    let vault_config_acc = &accounts[1];
    let program_data = &accounts[3];

    if !admin.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let (expected_program_data, _) =
        find_program_address(&[&crate::ID], &BPF_LOADER_UPGRADEABLE_ID);
    if program_data.key() != &expected_program_data
        || !program_data.is_owned_by(&BPF_LOADER_UPGRADEABLE_ID)
    {
        return Err(PrimeError::InvalidProgramId.into());
    }
    match upgrade_authority_from_program_data(&program_data.try_borrow_data()?) {
        Some(authority) if &authority == admin.key() => {}
        _ => return Err(PrimeError::UnauthorizedAuthority.into()),
    }
    validate_proposal(&ConfigProposal {
        admin: params.admin,
        keeper: params.keeper,
        guardian: params.guardian,
        initial_margin_bps: params.initial_margin_bps,
        maintenance_margin_bps: params.maintenance_margin_bps,
        hedge_basis_buffer_bps: params.hedge_basis_buffer_bps,
        liquidation_penalty_bps: 250,
        timelock_secs: params.timelock_secs,
        max_attested_pnl_usdc: params.max_attested_pnl_usdc,
    })?;

    let (expected_vault, vault_bump) = find_program_address(&[VAULT_SEED], &crate::ID);
    if vault_config_acc.key() != &expected_vault {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }

    if vault_config_acc.lamports() == 0 {
        let bump = [vault_bump];
        let vault_seeds = seeds!(VAULT_SEED, &bump);
        create_pda_if_needed(
            admin,
            vault_config_acc,
            &accounts[2],
            VAULT_ACCOUNT_SPACE,
            &vault_seeds,
        )?;
    }

    let (_, phoenix_authority_bump) =
        find_program_address(&[PHOENIX_TRADER_AUTHORITY_SEED], &crate::ID);

    let mut data = vault_config_acc.try_borrow_mut_data()?;
    if let Ok(existing) = PrimeVaultConfig::deserialize(&mut &data[..])
        && existing.initialized
    {
        return Err(PrimeError::AlreadyInitialized.into());
    }

    let config = PrimeVaultConfig {
        initialized: true,
        admin: params.admin,
        keeper: params.keeper,
        phoenix_authority_bump,
        initial_margin_bps: params.initial_margin_bps,
        maintenance_margin_bps: params.maintenance_margin_bps,
        hedge_basis_buffer_bps: params.hedge_basis_buffer_bps,
        liquidation_penalty_bps: 250,
        total_deposits_usdc: 0,
        insurance_fund_usdc: 0,
        guardian: params.guardian,
        paused: false,
        timelock_secs: params.timelock_secs,
        max_attested_pnl_usdc: params.max_attested_pnl_usdc,
        pending: None,
    };

    let serialized = borsh::to_vec(&config).map_err(|_| PrimeError::InvalidAccountData)?;
    if serialized.len() > data.len() {
        return Err(ProgramError::AccountDataTooSmall);
    }
    data[..serialized.len()].copy_from_slice(&serialized);

    msg!("prime-vault: initialized global config & Phoenix PDA authority");
    Ok(())
}
