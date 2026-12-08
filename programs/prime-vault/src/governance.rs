//! Admin hardening: every config change is proposed by the admin (intended to be a
//! Squads multisig vault), waits out a timelock, and can be vetoed by the guardian.
//! The guardian can also pause new risk instantly. Pure functions so they are unit-testable.

use pinocchio::program_error::ProgramError;

use crate::error::PrimeError;
use crate::state::{ConfigProposal, MIN_TIMELOCK_SECS, PendingConfig, PrimeVaultConfig};

pub fn validate_proposal(p: &ConfigProposal) -> Result<(), ProgramError> {
    let ok = p.maintenance_margin_bps > 0
        && p.initial_margin_bps > p.maintenance_margin_bps
        && p.initial_margin_bps <= 10_000
        && p.hedge_basis_buffer_bps <= p.initial_margin_bps
        && p.liquidation_penalty_bps <= 1_000
        && p.timelock_secs >= MIN_TIMELOCK_SECS
        && p.max_attested_pnl_usdc > 0
        && p.admin != [0u8; 32]
        && p.keeper != [0u8; 32]
        && p.guardian != [0u8; 32];
    if ok {
        Ok(())
    } else {
        Err(PrimeError::InvalidConfig.into())
    }
}

pub fn propose(
    cfg: &mut PrimeVaultConfig,
    signer: &[u8; 32],
    proposal: ConfigProposal,
    now: i64,
) -> Result<(), ProgramError> {
    if signer != &cfg.admin {
        return Err(PrimeError::UnauthorizedAuthority.into());
    }
    validate_proposal(&proposal)?;
    let eta = now
        .checked_add(cfg.timelock_secs as i64)
        .ok_or(PrimeError::ArithmeticOverflow)?;
    cfg.pending = Some(PendingConfig { proposal, eta });
    Ok(())
}

/// Permissionless once the timelock has elapsed.
pub fn apply(cfg: &mut PrimeVaultConfig, now: i64) -> Result<(), ProgramError> {
    let pending = cfg.pending.take().ok_or(PrimeError::NoPendingChange)?;
    if now < pending.eta {
        cfg.pending = Some(pending);
        return Err(PrimeError::TimelockNotElapsed.into());
    }
    let p = pending.proposal;
    cfg.admin = p.admin;
    cfg.keeper = p.keeper;
    cfg.guardian = p.guardian;
    cfg.initial_margin_bps = p.initial_margin_bps;
    cfg.maintenance_margin_bps = p.maintenance_margin_bps;
    cfg.hedge_basis_buffer_bps = p.hedge_basis_buffer_bps;
    cfg.liquidation_penalty_bps = p.liquidation_penalty_bps;
    cfg.timelock_secs = p.timelock_secs;
    cfg.max_attested_pnl_usdc = p.max_attested_pnl_usdc;
    Ok(())
}

pub fn cancel(cfg: &mut PrimeVaultConfig, signer: &[u8; 32]) -> Result<(), ProgramError> {
    if signer != &cfg.admin && signer != &cfg.guardian {
        return Err(PrimeError::UnauthorizedAuthority.into());
    }
    if cfg.pending.take().is_none() {
        return Err(PrimeError::NoPendingChange.into());
    }
    Ok(())
}

/// Admin or guardian may pause; only the admin may unpause.
pub fn set_paused(
    cfg: &mut PrimeVaultConfig,
    signer: &[u8; 32],
    paused: bool,
) -> Result<(), ProgramError> {
    let allowed = if paused {
        signer == &cfg.admin || signer == &cfg.guardian
    } else {
        signer == &cfg.admin
    };
    if !allowed {
        return Err(PrimeError::UnauthorizedAuthority.into());
    }
    cfg.paused = paused;
    Ok(())
}

pub fn ensure_not_paused(cfg: &PrimeVaultConfig) -> Result<(), ProgramError> {
    if cfg.paused {
        Err(PrimeError::VaultPaused.into())
    } else {
        Ok(())
    }
}

pub fn ensure_attestation_within_limit(
    cfg: &PrimeVaultConfig,
    realized_pnl_delta_e6: i64,
) -> Result<(), ProgramError> {
    if realized_pnl_delta_e6.unsigned_abs() > cfg.max_attested_pnl_usdc {
        return Err(PrimeError::AttestationLimitExceeded.into());
    }
    Ok(())
}

/// Reads the upgrade authority from a BPF Upgradeable Loader `ProgramData` account:
/// `[u32 tag = 3][u64 slot][u8 option][32 authority]`.
pub fn upgrade_authority_from_program_data(data: &[u8]) -> Option<[u8; 32]> {
    if data.len() < 45 || data[0..4] != 3u32.to_le_bytes() || data[12] != 1 {
        return None;
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&data[13..45]);
    Some(out)
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn cfg() -> PrimeVaultConfig {
        PrimeVaultConfig {
            initialized: true,
            admin: [1u8; 32],
            keeper: [2u8; 32],
            phoenix_authority_bump: 255,
            initial_margin_bps: 1000,
            maintenance_margin_bps: 500,
            hedge_basis_buffer_bps: 150,
            liquidation_penalty_bps: 250,
            total_deposits_usdc: 0,
            insurance_fund_usdc: 0,
            guardian: [3u8; 32],
            paused: false,
            timelock_secs: MIN_TIMELOCK_SECS,
            max_attested_pnl_usdc: 50_000_000_000,
            pending: None,
        }
    }

    fn proposal() -> ConfigProposal {
        ConfigProposal {
            admin: [9u8; 32],
            keeper: [8u8; 32],
            guardian: [7u8; 32],
            initial_margin_bps: 2000,
            maintenance_margin_bps: 1000,
            hedge_basis_buffer_bps: 200,
            liquidation_penalty_bps: 300,
            timelock_secs: MIN_TIMELOCK_SECS,
            max_attested_pnl_usdc: 1_000_000,
        }
    }

    #[test]
    fn only_admin_can_propose_and_change_waits_for_timelock() {
        let mut c = cfg();
        assert!(propose(&mut c, &[2u8; 32], proposal(), 0).is_err());
        propose(&mut c, &[1u8; 32], proposal(), 1_000).unwrap();
        let eta = 1_000 + MIN_TIMELOCK_SECS as i64;
        assert!(apply(&mut c, eta - 1).is_err());
        assert_eq!(c.keeper, [2u8; 32]);
        assert!(c.pending.is_some());
        apply(&mut c, eta).unwrap();
        assert_eq!(c.admin, [9u8; 32]);
        assert_eq!(c.keeper, [8u8; 32]);
        assert_eq!(c.initial_margin_bps, 2000);
        assert!(c.pending.is_none());
    }

    #[test]
    fn guardian_can_veto_but_not_propose() {
        let mut c = cfg();
        assert!(propose(&mut c, &[3u8; 32], proposal(), 0).is_err());
        propose(&mut c, &[1u8; 32], proposal(), 0).unwrap();
        assert!(cancel(&mut c, &[2u8; 32]).is_err());
        cancel(&mut c, &[3u8; 32]).unwrap();
        assert!(apply(&mut c, i64::MAX / 2).is_err());
    }

    #[test]
    fn rejects_unsafe_proposals() {
        let mut c = cfg();
        let mut p = proposal();
        p.timelock_secs = MIN_TIMELOCK_SECS - 1;
        assert!(propose(&mut c, &[1u8; 32], p, 0).is_err());
        let mut p = proposal();
        p.maintenance_margin_bps = p.initial_margin_bps;
        assert!(propose(&mut c, &[1u8; 32], p, 0).is_err());
        let mut p = proposal();
        p.keeper = [0u8; 32];
        assert!(propose(&mut c, &[1u8; 32], p, 0).is_err());
    }

    #[test]
    fn guardian_pauses_only_admin_unpauses() {
        let mut c = cfg();
        set_paused(&mut c, &[3u8; 32], true).unwrap();
        assert!(ensure_not_paused(&c).is_err());
        assert!(set_paused(&mut c, &[3u8; 32], false).is_err());
        assert!(set_paused(&mut c, &[2u8; 32], true).is_err());
        set_paused(&mut c, &[1u8; 32], false).unwrap();
        assert!(ensure_not_paused(&c).is_ok());
    }

    #[test]
    fn caps_attested_pnl() {
        let c = cfg();
        assert!(ensure_attestation_within_limit(&c, 50_000_000_000).is_ok());
        assert!(ensure_attestation_within_limit(&c, -50_000_000_001).is_err());
    }

    #[test]
    fn parses_program_data_upgrade_authority() {
        let mut d = vec![0u8; 45];
        d[0..4].copy_from_slice(&3u32.to_le_bytes());
        d[12] = 1;
        d[13..45].copy_from_slice(&[5u8; 32]);
        assert_eq!(upgrade_authority_from_program_data(&d), Some([5u8; 32]));
        d[12] = 0; // immutable program: no authority
        assert_eq!(upgrade_authority_from_program_data(&d), None);
    }

    #[test]
    fn config_with_pending_change_fits_account() {
        let mut c = cfg();
        propose(&mut c, &[1u8; 32], proposal(), 0).unwrap();
        let bytes = borsh::to_vec(&c).unwrap();
        assert!(bytes.len() <= crate::instructions::init_vault::VAULT_ACCOUNT_SPACE);
    }
}
