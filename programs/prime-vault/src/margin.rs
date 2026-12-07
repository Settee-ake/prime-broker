use pinocchio::program_error::ProgramError;

use crate::error::PrimeError;
use crate::state::{PrimeVaultConfig, UserMarginAccount};

const BPS_DENOM: i128 = 10_000;
const SCALE_E6: i128 = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MarginSummary {
    /// Total equity (collateral + unrealized PnL across both venues), 1e6 USD.
    pub equity_e6: i64,
    /// Sum of gross notional across both venues, 1e6 USD.
    pub gross_notional_e6: u64,
    /// Sum of net directional notional across venues, 1e6 USD.
    pub net_notional_e6: u64,
    /// Offsetting hedged notional across Phoenix & Pacifica, 1e6 USD.
    pub hedged_notional_e6: u64,
    /// Initial margin required if traded in isolated venue accounts, 1e6 USD.
    pub isolated_initial_margin_e6: u64,
    /// Initial margin required under Prime Broker net-delta netting, 1e6 USD.
    pub unified_initial_margin_e6: u64,
    /// Maintenance margin required under Prime Broker net-delta netting, 1e6 USD.
    pub unified_maintenance_margin_e6: u64,
    /// Free collateral available for new positions or withdrawals, 1e6 USD.
    pub free_collateral_e6: i64,
    /// Margin saved compared to isolated venue accounts, 1e6 USD.
    pub capital_saved_e6: u64,
    pub is_liquidatable: bool,
}

/// Deterministic cross-venue net-delta margin calculation.
///
/// For each active market:
/// - `phoenix_notional = phoenix_base * mark`
/// - `pacifica_notional = pacifica_base * mark`
/// - `gross = |phoenix_notional| + |pacifica_notional|`
/// - `net   = |phoenix_notional + pacifica_notional|`
/// - `hedged = (gross - net) / 2` (the offsetting leg pair across venues)
///
/// Isolated IM = `gross * initial_margin_bps / 10_000`
/// Unified IM  = `net * initial_margin_bps / 10_000 + hedged * hedge_basis_buffer_bps / 10_000`
pub fn compute_margin_summary(
    config: &PrimeVaultConfig,
    account: &UserMarginAccount,
) -> Result<MarginSummary, ProgramError> {
    let mut total_upnl: i128 = 0;
    let mut total_gross: i128 = 0;
    let mut total_net: i128 = 0;
    let mut total_hedged: i128 = 0;

    for pos in account.positions.iter().filter(|p| p.active) {
        let mark = pos.last_mark_e6 as i128;

        let phx_notional = (pos.phoenix_base_e6 as i128)
            .checked_mul(mark)
            .ok_or(PrimeError::ArithmeticOverflow)?
            / SCALE_E6;
        let pac_notional = (pos.pacifica_base_e6 as i128)
            .checked_mul(mark)
            .ok_or(PrimeError::ArithmeticOverflow)?
            / SCALE_E6;

        let phx_upnl = (pos.phoenix_base_e6 as i128)
            .checked_mul(mark - pos.phoenix_entry_e6 as i128)
            .ok_or(PrimeError::ArithmeticOverflow)?
            / SCALE_E6;
        let pac_upnl = (pos.pacifica_base_e6 as i128)
            .checked_mul(mark - pos.pacifica_entry_e6 as i128)
            .ok_or(PrimeError::ArithmeticOverflow)?
            / SCALE_E6;

        total_upnl = total_upnl
            .checked_add(phx_upnl)
            .and_then(|v| v.checked_add(pac_upnl))
            .ok_or(PrimeError::ArithmeticOverflow)?;

        let gross = phx_notional.abs() + pac_notional.abs();
        let net = (phx_notional + pac_notional).abs();
        let hedged = (gross - net) / 2;

        total_gross += gross;
        total_net += net;
        total_hedged += hedged;
    }

    let im_bps = config.initial_margin_bps as i128;
    let mm_bps = config.maintenance_margin_bps as i128;
    let basis_bps = config.hedge_basis_buffer_bps as i128;

    let isolated_im = (total_gross * im_bps) / BPS_DENOM;
    let unified_im = (total_net * im_bps + total_hedged * basis_bps) / BPS_DENOM;
    let unified_mm = (total_net * mm_bps + total_hedged * (basis_bps / 2)) / BPS_DENOM;

    let equity = (account.collateral_usdc as i128)
        .checked_add(total_upnl)
        .ok_or(PrimeError::ArithmeticOverflow)?;
    let free_collateral = equity - unified_im;
    let capital_saved = isolated_im.saturating_sub(unified_im);

    Ok(MarginSummary {
        equity_e6: equity as i64,
        gross_notional_e6: total_gross as u64,
        net_notional_e6: total_net as u64,
        hedged_notional_e6: total_hedged as u64,
        isolated_initial_margin_e6: isolated_im as u64,
        unified_initial_margin_e6: unified_im as u64,
        unified_maintenance_margin_e6: unified_mm as u64,
        free_collateral_e6: free_collateral as i64,
        capital_saved_e6: capital_saved as u64,
        is_liquidatable: equity < unified_mm && total_gross > 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_config() -> PrimeVaultConfig {
        PrimeVaultConfig {
            initialized: true,
            admin: [1u8; 32],
            keeper: [2u8; 32],
            phoenix_authority_bump: 255,
            initial_margin_bps: 1000,     // 10% (10x)
            maintenance_margin_bps: 500,  // 5%
            hedge_basis_buffer_bps: 150,  // 1.5% on offsetting cross-venue legs
            total_deposits_usdc: 0,
        }
    }

    #[test]
    fn delta_neutral_cross_venue_hedge_saves_margin() {
        let cfg = default_config();
        let mut acct = UserMarginAccount::new([9u8; 32]);
        acct.collateral_usdc = 5_000_000_000; // $5,000 USDC

        // Long 100 SOL on Phoenix @ $60 + Short 100 SOL on Pacifica @ $60
        // Gross notional = $12,000 ($6k + $6k). Net notional = $0. Hedged = $6,000.
        let pos = acct.get_or_create_market_mut(0).unwrap();
        pos.phoenix_base_e6 = 100_000_000;
        pos.phoenix_entry_e6 = 60_000_000;
        pos.pacifica_base_e6 = -100_000_000;
        pos.pacifica_entry_e6 = 60_000_000;
        pos.last_mark_e6 = 60_000_000;

        let summary = compute_margin_summary(&cfg, &acct).unwrap();

        assert_eq!(summary.gross_notional_e6, 12_000_000_000); // $12,000
        assert_eq!(summary.net_notional_e6, 0);
        assert_eq!(summary.hedged_notional_e6, 6_000_000_000); // $6,000
        // Isolated IM = 10% of $12,000 = $1,200
        assert_eq!(summary.isolated_initial_margin_e6, 1_200_000_000);
        // Unified IM = 0 + 1.5% of $6,000 = $90
        assert_eq!(summary.unified_initial_margin_e6, 90_000_000);
        // Capital saved = $1,110 (92.5% margin reduction!)
        assert_eq!(summary.capital_saved_e6, 1_110_000_000);
        assert!(!summary.is_liquidatable);
    }

    #[test]
    fn directional_split_order_matches_isolated_margin() {
        let cfg = default_config();
        let mut acct = UserMarginAccount::new([9u8; 32]);
        acct.collateral_usdc = 2_000_000_000; // $2,000

        // Long 60 SOL on Phoenix + Long 40 SOL on Pacifica @ $60
        let pos = acct.get_or_create_market_mut(0).unwrap();
        pos.phoenix_base_e6 = 60_000_000;
        pos.phoenix_entry_e6 = 60_000_000;
        pos.pacifica_base_e6 = 40_000_000;
        pos.pacifica_entry_e6 = 60_000_000;
        pos.last_mark_e6 = 60_000_000;

        let summary = compute_margin_summary(&cfg, &acct).unwrap();

        assert_eq!(summary.gross_notional_e6, 6_000_000_000);
        assert_eq!(summary.net_notional_e6, 6_000_000_000);
        assert_eq!(summary.hedged_notional_e6, 0);
        assert_eq!(summary.isolated_initial_margin_e6, 600_000_000);
        assert_eq!(summary.unified_initial_margin_e6, 600_000_000);
        assert_eq!(summary.capital_saved_e6, 0);
    }

    #[test]
    fn liquidation_triggers_when_equity_drops_below_mm() {
        let cfg = default_config();
        let mut acct = UserMarginAccount::new([9u8; 32]);
        acct.collateral_usdc = 400_000_000; // $400

        // Long 100 SOL @ $60 ($6,000 notional), mark drops to $58 -> -$200 uPnL -> $200 equity
        // MM = 5% of $5,800 = $290 -> liquidatable!
        let pos = acct.get_or_create_market_mut(0).unwrap();
        pos.phoenix_base_e6 = 100_000_000;
        pos.phoenix_entry_e6 = 60_000_000;
        pos.last_mark_e6 = 58_000_000;

        let summary = compute_margin_summary(&cfg, &acct).unwrap();
        assert_eq!(summary.equity_e6, 200_000_000);
        assert!(summary.is_liquidatable);
    }
}
