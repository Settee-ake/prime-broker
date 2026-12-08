pub mod error;
pub mod governance;
pub mod instructions;
pub mod margin;
pub mod state;

use borsh::BorshDeserialize;
use phoenix_rise::ix::constants::compute_discriminant;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, entrypoint, msg};

use crate::error::PrimeError;
use crate::instructions::{
    attest_pacifica_fill::{self, AttestPacificaFillParams},
    attest_venue_fill::{self, AttestVenueFillParams},
    deposit_withdraw::{self, CollateralParams},
    execute_phoenix_cpi::{self, ExecutePhoenixOrderParams},
    governance::{self as gov_ix, SetPausedParams},
    init_vault::{self, InitVaultParams},
    liquidate::{self, LiquidateParams},
};
use crate::state::ConfigProposal;

pinocchio_pubkey::declare_id!("4Xq62F6CTHKGELMntrtNB6wmRVzqVorWb5k1gdRyMr7h");

entrypoint!(process_instruction);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrimeInstruction {
    InitVault,
    Deposit,
    Withdraw,
    ExecutePhoenixOrder,
    AttestPacificaFill,
    AttestVenueFill,
    Liquidate,
    ProposeConfig,
    ApplyConfig,
    CancelConfig,
    SetPaused,
}

impl PrimeInstruction {
    pub fn from_tag(tag: &[u8]) -> Option<Self> {
        if tag == compute_discriminant("global:init_vault") {
            return Some(Self::InitVault);
        }
        if tag == compute_discriminant("global:deposit") {
            return Some(Self::Deposit);
        }
        if tag == compute_discriminant("global:withdraw") {
            return Some(Self::Withdraw);
        }
        if tag == compute_discriminant("global:execute_phoenix_order") {
            return Some(Self::ExecutePhoenixOrder);
        }
        if tag == compute_discriminant("global:attest_pacifica_fill") {
            return Some(Self::AttestPacificaFill);
        }
        if tag == compute_discriminant("global:attest_venue_fill") {
            return Some(Self::AttestVenueFill);
        }
        if tag == compute_discriminant("global:liquidate") {
            return Some(Self::Liquidate);
        }
        if tag == compute_discriminant("global:propose_config") {
            return Some(Self::ProposeConfig);
        }
        if tag == compute_discriminant("global:apply_config") {
            return Some(Self::ApplyConfig);
        }
        if tag == compute_discriminant("global:cancel_config") {
            return Some(Self::CancelConfig);
        }
        if tag == compute_discriminant("global:set_paused") {
            return Some(Self::SetPaused);
        }
        None
    }
}

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    if program_id != &ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    if instruction_data.len() < 8 {
        return Err(PrimeError::InvalidInstructionData.into());
    }

    let (tag, payload) = instruction_data.split_at(8);
    let ix = PrimeInstruction::from_tag(tag).ok_or_else(|| {
        msg!("prime-vault: unknown instruction discriminator");
        ProgramError::from(PrimeError::InvalidInstructionData)
    })?;

    match ix {
        PrimeInstruction::InitVault => {
            let params = InitVaultParams::try_from_slice(payload)
                .map_err(|_| PrimeError::InvalidInstructionData)?;
            init_vault::process(accounts, &params)
        }
        PrimeInstruction::Deposit => {
            let params = CollateralParams::try_from_slice(payload)
                .map_err(|_| PrimeError::InvalidInstructionData)?;
            deposit_withdraw::process_deposit(accounts, &params)
        }
        PrimeInstruction::Withdraw => {
            let params = CollateralParams::try_from_slice(payload)
                .map_err(|_| PrimeError::InvalidInstructionData)?;
            deposit_withdraw::process_withdraw(accounts, &params)
        }
        PrimeInstruction::ExecutePhoenixOrder => {
            let params = ExecutePhoenixOrderParams::try_from_slice(payload)
                .map_err(|_| PrimeError::InvalidInstructionData)?;
            execute_phoenix_cpi::process(accounts, &params)
        }
        PrimeInstruction::AttestPacificaFill => {
            let params = AttestPacificaFillParams::try_from_slice(payload)
                .map_err(|_| PrimeError::InvalidInstructionData)?;
            attest_pacifica_fill::process(accounts, &params)
        }
        PrimeInstruction::AttestVenueFill => {
            let params = AttestVenueFillParams::try_from_slice(payload)
                .map_err(|_| PrimeError::InvalidInstructionData)?;
            attest_venue_fill::process(accounts, &params)
        }
        PrimeInstruction::Liquidate => {
            let params = LiquidateParams::try_from_slice(payload)
                .map_err(|_| PrimeError::InvalidInstructionData)?;
            liquidate::process(accounts, &params)
        }
        PrimeInstruction::ProposeConfig => {
            let proposal = ConfigProposal::try_from_slice(payload)
                .map_err(|_| PrimeError::InvalidInstructionData)?;
            gov_ix::process_propose(accounts, proposal)
        }
        PrimeInstruction::ApplyConfig => gov_ix::process_apply(accounts),
        PrimeInstruction::CancelConfig => gov_ix::process_cancel(accounts),
        PrimeInstruction::SetPaused => {
            let params = SetPausedParams::try_from_slice(payload)
                .map_err(|_| PrimeError::InvalidInstructionData)?;
            gov_ix::process_set_paused(accounts, &params)
        }
    }
}
