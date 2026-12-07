use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program::{invoke, invoke_signed};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::{ProgramResult, msg, seeds};

use crate::error::PrimeError;
use crate::instructions::init_vault::{MARGIN_ACCOUNT_SPACE, create_pda_if_needed};
use crate::margin::compute_margin_summary;
use crate::state::{
    MARGIN_SEED, PrimeVaultConfig, SPL_TOKEN_PROGRAM_ID, UserMarginAccount, VAULT_SEED,
};

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct CollateralParams {
    pub amount_usdc: u64,
}

/// Encodes SPL Token `Transfer` instruction data: `[3u8, amount_u64_le...]`.
pub fn encode_spl_transfer(amount: u64) -> [u8; 9] {
    let mut data = [0u8; 9];
    data[0] = 3; // spl_token::instruction::TokenInstruction::Transfer
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    data
}

/// Deposits unified USDC collateral into the user's Prime Vault margin PDA.
///
/// Accounts:
/// 0. `[signer, writable]` owner
/// 1. `[writable]` vault_config PDA (`[b"prime_vault"]`)
/// 2. `[writable]` user_margin PDA (`[b"margin", owner]`)
/// 3. `[]` system_program (required on first deposit to allocate PDA)
/// Optional Mainnet SPL USDC custody accounts (pass all 3 to transfer real SPL USDC):
/// 4. `[writable]` user_usdc_ata
/// 5. `[writable]` vault_usdc_ata (owned by `vault_config` PDA)
/// 6. `[]` spl_token_program (`TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`)
pub fn process_deposit(accounts: &[AccountInfo], params: &CollateralParams) -> ProgramResult {
    let (owner, vault_acc, margin_acc, _vault_bump, margin_bump) = validate_accounts(accounts)?;

    if margin_acc.lamports() == 0 {
        if accounts.len() < 4 {
            return Err(ProgramError::NotEnoughAccountKeys);
        }
        let bump = [margin_bump];
        let margin_seeds = seeds!(MARGIN_SEED, owner.key(), &bump);
        create_pda_if_needed(
            owner,
            margin_acc,
            &accounts[3],
            MARGIN_ACCOUNT_SPACE,
            &margin_seeds,
        )?;
    }

    // Real SPL Token USDC transfer CPI when Mainnet/Devnet token accounts are provided.
    if accounts.len() >= 7 {
        let user_usdc_ata = &accounts[4];
        let vault_usdc_ata = &accounts[5];
        let token_program = &accounts[6];
        if token_program.key() != &SPL_TOKEN_PROGRAM_ID {
            return Err(PrimeError::InvalidProgramId.into());
        }
        let ix_data = encode_spl_transfer(params.amount_usdc);
        let metas = [
            AccountMeta::writable(user_usdc_ata.key()),
            AccountMeta::writable(vault_usdc_ata.key()),
            AccountMeta::readonly_signer(owner.key()),
        ];
        let ix = Instruction {
            program_id: &SPL_TOKEN_PROGRAM_ID,
            accounts: &metas,
            data: &ix_data,
        };
        invoke(&ix, &[user_usdc_ata, vault_usdc_ata, owner])?;
    }

    let mut config: PrimeVaultConfig = read_borsh(&vault_acc.try_borrow_data()?)?;
    let mut margin_data = margin_acc.try_borrow_mut_data()?;
    let mut account = match read_borsh::<UserMarginAccount>(&margin_data) {
        Ok(existing) if existing.initialized => existing,
        _ => UserMarginAccount::new(*owner.key()),
    };

    if &account.owner != owner.key() {
        return Err(PrimeError::UnauthorizedAuthority.into());
    }

    let delta = i64::try_from(params.amount_usdc).map_err(|_| PrimeError::ArithmeticOverflow)?;
    account.collateral_usdc = account
        .collateral_usdc
        .checked_add(delta)
        .ok_or(PrimeError::ArithmeticOverflow)?;
    config.total_deposits_usdc = config
        .total_deposits_usdc
        .checked_add(params.amount_usdc)
        .ok_or(PrimeError::ArithmeticOverflow)?;

    write_borsh(&config, &mut vault_acc.try_borrow_mut_data()?)?;
    write_borsh(&account, &mut margin_data)?;

    msg!("prime-vault: deposited unified USDC collateral");
    Ok(())
}

/// Withdraws free USDC collateral after enforcing cross-venue net-delta initial margin.
///
/// Accounts:
/// 0. `[signer, writable]` owner
/// 1. `[writable]` vault_config PDA
/// 2. `[writable]` user_margin PDA
/// Optional Mainnet SPL USDC custody accounts (pass all 3 to transfer real SPL USDC):
/// 3. `[writable]` user_usdc_ata
/// 4. `[writable]` vault_usdc_ata (owned by `vault_config` PDA)
/// 5. `[]` spl_token_program
pub fn process_withdraw(accounts: &[AccountInfo], params: &CollateralParams) -> ProgramResult {
    let (owner, vault_acc, margin_acc, vault_bump, _) = validate_accounts(accounts)?;

    let mut config: PrimeVaultConfig = read_borsh(&vault_acc.try_borrow_data()?)?;
    let mut margin_data = margin_acc.try_borrow_mut_data()?;
    let mut account: UserMarginAccount = read_borsh(&margin_data)?;

    if !account.initialized || &account.owner != owner.key() {
        return Err(PrimeError::UnauthorizedAuthority.into());
    }

    let delta = i64::try_from(params.amount_usdc).map_err(|_| PrimeError::ArithmeticOverflow)?;
    if account.collateral_usdc < delta {
        return Err(PrimeError::InsufficientCollateral.into());
    }

    account.collateral_usdc -= delta;
    let summary = compute_margin_summary(&config, &account)?;
    if summary.free_collateral_e6 < 0 {
        return Err(PrimeError::InsufficientMargin.into());
    }

    // Real PDA-signed SPL Token USDC transfer CPI back to user when token accounts are passed.
    if accounts.len() >= 6 {
        let user_usdc_ata = &accounts[3];
        let vault_usdc_ata = &accounts[4];
        let token_program = &accounts[5];
        if token_program.key() != &SPL_TOKEN_PROGRAM_ID {
            return Err(PrimeError::InvalidProgramId.into());
        }
        let ix_data = encode_spl_transfer(params.amount_usdc);
        let metas = [
            AccountMeta::writable(vault_usdc_ata.key()),
            AccountMeta::writable(user_usdc_ata.key()),
            AccountMeta::readonly_signer(vault_acc.key()),
        ];
        let ix = Instruction {
            program_id: &SPL_TOKEN_PROGRAM_ID,
            accounts: &metas,
            data: &ix_data,
        };
        let bump = [vault_bump];
        let vault_seeds = seeds!(VAULT_SEED, &bump);
        invoke_signed(
            &ix,
            &[vault_usdc_ata, user_usdc_ata, vault_acc],
            &[Signer::from(&vault_seeds)],
        )?;
    }

    config.total_deposits_usdc = config
        .total_deposits_usdc
        .saturating_sub(params.amount_usdc);

    write_borsh(&config, &mut vault_acc.try_borrow_mut_data()?)?;
    write_borsh(&account, &mut margin_data)?;

    msg!("prime-vault: withdrew USDC collateral after net-delta margin check");
    Ok(())
}

fn validate_accounts<'a>(
    accounts: &'a [AccountInfo],
) -> Result<(&'a AccountInfo, &'a AccountInfo, &'a AccountInfo, u8, u8), ProgramError> {
    if accounts.len() < 3 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let owner = &accounts[0];
    let vault_acc = &accounts[1];
    let margin_acc = &accounts[2];

    if !owner.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let (expected_vault, vault_bump) = find_program_address(&[VAULT_SEED], &crate::ID);
    if vault_acc.key() != &expected_vault {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }
    let (expected_margin, margin_bump) =
        find_program_address(&[MARGIN_SEED, owner.key()], &crate::ID);
    if margin_acc.key() != &expected_margin {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }
    Ok((owner, vault_acc, margin_acc, vault_bump, margin_bump))
}

pub fn read_borsh<T: BorshDeserialize>(src: &[u8]) -> Result<T, ProgramError> {
    let mut slice = src;
    T::deserialize(&mut slice).map_err(|_| PrimeError::InvalidAccountData.into())
}

pub fn write_borsh<T: BorshSerialize>(val: &T, dst: &mut [u8]) -> ProgramResult {
    let bytes = borsh::to_vec(val).map_err(|_| PrimeError::InvalidAccountData)?;
    if bytes.len() > dst.len() {
        return Err(ProgramError::AccountDataTooSmall);
    }
    dst[..bytes.len()].copy_from_slice(&bytes);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_spl_token_transfer_instruction() {
        let encoded = encode_spl_transfer(1_500_000_000); // 1,500 USDC
        assert_eq!(encoded[0], 3);
        let decoded = u64::from_le_bytes(encoded[1..9].try_into().unwrap());
        assert_eq!(decoded, 1_500_000_000);
    }
}
