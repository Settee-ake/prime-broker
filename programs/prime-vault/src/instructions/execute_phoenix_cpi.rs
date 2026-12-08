use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise::ix;
use phoenix_rise::ix::types::{OrderFlags, SelfTradeBehavior, Side};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::{ProgramResult, msg, seeds};
use solana_pubkey::Pubkey as SolanaPubkey;

use crate::error::PrimeError;
use crate::instructions::deposit_withdraw::write_borsh;
use crate::margin::compute_margin_summary;
use crate::state::{
    MARGIN_SEED, PHOENIX_TRADER_AUTHORITY_SEED, PrimeVaultConfig, UserMarginAccount, VAULT_SEED,
};

const MAX_CPI_ACCOUNTS: usize = 16;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct ExecutePhoenixOrderParams {
    pub market_id: u16,
    /// Signed base delta in 1e6 units (+ long, - short) for the user's cross-venue ledger.
    pub base_delta_e6: i64,
    /// Execution / mark price in 1e6 USD.
    pub mark_price_e6: u64,
    /// Phoenix CPI order parameters.
    pub is_bid: bool,
    pub price_in_ticks: Option<u64>,
    pub num_base_lots: u64,
    pub num_quote_lots: Option<u64>,
    pub min_base_lots_to_fill: u64,
    pub min_quote_lots_to_fill: u64,
    pub match_limit: Option<u64>,
    pub client_order_id: u128,
    pub last_valid_slot: Option<u64>,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

/// Executes a Phoenix Perps market order via Pinocchio PDA-signed CPI (`phoenix-rise`),
/// reads on-chain Phoenix margin via `hawkeye::ViewMargin`, updates the user's cross-venue
/// position ledger, and enforces unified net-delta initial margin.
///
/// Fixed accounts (12):
/// 0. `[signer]` user_or_keeper
/// 1. `[]` vault_config PDA
/// 2. `[writable]` user_margin PDA
/// 3. `[]` phoenix_authority PDA (`[b"phoenix_authority"]` - signs Phoenix CPI)
/// 4. `[]` phoenix_program
/// 5. `[]` hawkeye_program
/// 6. `[]` log_authority
/// 7. `[writable]` global_config
/// 8. `[writable]` phoenix_trader_account
/// 9. `[]` perp_asset_map
/// 10. `[writable]` orderbook
/// 11. `[writable]` spline_collection
/// Tail accounts:
/// - `global_trader_index[..global_trader_index_count]`
/// - `active_trader_buffer[..active_trader_buffer_count]`
pub fn process(accounts: &[AccountInfo], params: &ExecutePhoenixOrderParams) -> ProgramResult {
    const FIXED: usize = 12;
    let gti_end = FIXED + params.global_trader_index_count as usize;
    let total = gti_end + params.active_trader_buffer_count as usize;
    if accounts.len() < total {
        return Err(ProgramError::NotEnoughAccountKeys);
    }

    let caller = &accounts[0];
    let vault_acc = &accounts[1];
    let margin_acc = &accounts[2];
    let phoenix_authority = &accounts[3];
    let phoenix_program = &accounts[4];
    let hawkeye_program = &accounts[5];
    let log_authority = &accounts[6];
    let global_config = &accounts[7];
    let trader_account = &accounts[8];
    let perp_asset_map = &accounts[9];
    let orderbook = &accounts[10];
    let spline_collection = &accounts[11];
    let global_trader_index = &accounts[FIXED..gti_end];
    let active_trader_buffer = &accounts[gti_end..total];

    if !caller.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if SolanaPubkey::new_from_array(*phoenix_program.key()) != *ix::PHOENIX_PROGRAM_ID
        || SolanaPubkey::new_from_array(*hawkeye_program.key()) != ix::HAWKEYE_PROGRAM_ID
    {
        return Err(PrimeError::InvalidProgramId.into());
    }

    let (expected_vault, _) = find_program_address(&[VAULT_SEED], &crate::ID);
    if vault_acc.key() != &expected_vault {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }
    let config = PrimeVaultConfig::deserialize(&mut &vault_acc.try_borrow_data()?[..])
        .map_err(|_| PrimeError::InvalidAccountData)?;

    let mut margin_data = margin_acc.try_borrow_mut_data()?;
    let mut account = UserMarginAccount::deserialize(&mut &margin_data[..])
        .map_err(|_| PrimeError::InvalidAccountData)?;

    let (expected_margin, _) = find_program_address(&[MARGIN_SEED, &account.owner], &crate::ID);
    if margin_acc.key() != &expected_margin {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }
    if caller.key() != &account.owner && caller.key() != &config.keeper {
        return Err(PrimeError::UnauthorizedAuthority.into());
    }
    crate::governance::ensure_not_paused(&config)?;

    let (expected_phx_auth, phx_bump) =
        find_program_address(&[PHOENIX_TRADER_AUTHORITY_SEED], &crate::ID);
    if phoenix_authority.key() != &expected_phx_auth {
        return Err(PrimeError::InvalidPdaSeeds.into());
    }

    // 1. Update user's Phoenix leg and verify cross-venue net-delta margin BEFORE CPI.
    let pos = account.get_or_create_market_mut(params.market_id)?;
    pos.phoenix_base_e6 = pos
        .phoenix_base_e6
        .checked_add(params.base_delta_e6)
        .ok_or(PrimeError::ArithmeticOverflow)?;
    pos.phoenix_entry_e6 = params.mark_price_e6;
    pos.last_mark_e6 = params.mark_price_e6;

    let summary = compute_margin_summary(&config, &account)?;
    if summary.free_collateral_e6 < 0 {
        return Err(PrimeError::InsufficientMargin.into());
    }

    // 2. Invoke Phoenix Perps PlaceMarketOrder via PDA-signed Pinocchio CPI.
    let bump_slice = [phx_bump];
    let signer_seeds = seeds!(PHOENIX_TRADER_AUTHORITY_SEED, &bump_slice);
    let market_order = ix::cpi::phoenix::PlaceMarketOrder {
        phoenix_program,
        log_authority,
        global_config,
        trader: phoenix_authority,
        trader_account,
        perp_asset_map,
        global_trader_index,
        active_trader_buffer,
        orderbook,
        spline_collection,
    };
    let mut scratch = ix::cpi::CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { ix::cpi::phoenix::PlaceMarketOrder::MAX_DATA_LEN },
    >::new(phoenix_program);
    market_order.invoke_signed(
        ix::cpi::phoenix::PlaceMarketOrderArgs {
            side: if params.is_bid { Side::Bid } else { Side::Ask },
            price_in_ticks: params.price_in_ticks,
            num_base_lots: params.num_base_lots,
            num_quote_lots: params.num_quote_lots,
            min_base_lots_to_fill: params.min_base_lots_to_fill,
            min_quote_lots_to_fill: params.min_quote_lots_to_fill,
            self_trade_behavior: SelfTradeBehavior::CancelProvide,
            match_limit: params.match_limit,
            client_order_id: params.client_order_id,
            last_valid_slot: params.last_valid_slot,
            order_flags: OrderFlags::None,
            cancel_existing: false,
        },
        &[Signer::from(&signer_seeds)],
        &mut scratch,
    )?;

    // 3. Verify live Phoenix omnibus margin on-chain via Hawkeye CPI.
    let view_margin = ix::cpi::hawkeye::ViewMargin {
        hawkeye_program,
        phoenix_program,
        global_config,
        global_trader_index,
        active_trader_buffer,
        perp_asset_map,
        trader: trader_account,
    };
    let mut margin_scratch = ix::cpi::CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { ix::cpi::hawkeye::ViewMargin::DATA_LEN },
    >::new(hawkeye_program);
    let phx_margin = view_margin.invoke_and_decode(&mut margin_scratch)?;
    if phx_margin.is_liquidatable != 0 {
        return Err(PrimeError::InsufficientMargin.into());
    }

    write_borsh(&account, &mut margin_data)?;
    msg!("prime-vault: Phoenix CPI executed & verified via Hawkeye ViewMargin");
    Ok(())
}
