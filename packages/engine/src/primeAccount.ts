import type { StoredUserLedger } from "./accountStore.js";
import { computePrimeCreditSummary, createDefaultCollateralBalances, type PrimeCreditSummary } from "./credit.js";
import { computeMarginSummary } from "./margin.js";
import type { MarketSymbol } from "./types.js";

type Marks = Partial<Record<MarketSymbol, number>>;

/**
 * Single source of truth for a prime account's balance sheet.
 *
 *   cash USDC      = ledger.collateralUsd  (includes borrowed proceeds, fees and realized PnL)
 *   debt           = ledger.borrowedUsdc   (Prime Credit line)
 *   own USDC       = cash - debt           (what the user actually owns in USDC)
 *   margin collat. = own USDC + LTV-weighted JitoSOL/SOL/BTC/ETH
 *   equity         = margin collat. + unrealized PnL
 *
 * Borrowing therefore never creates equity: it raises cash and debt by the same amount.
 */
export function ensureCreditFields(ledger: StoredUserLedger) {
  if (!ledger.collateralBalances) {
    ledger.collateralBalances = createDefaultCollateralBalances(ledger.collateralUsd);
  }
  if (typeof ledger.borrowedUsdc !== "number") ledger.borrowedUsdc = 0;
  // USDC in the credit view is the user's own USDC, net of what they borrowed.
  ledger.collateralBalances.USDC = Math.max(0, Number((ledger.collateralUsd - ledger.borrowedUsdc).toFixed(2)));
}

export function nonUsdcCollateralWeightUsd(ledger: StoredUserLedger, marks: Marks): number {
  ensureCreditFields(ledger);
  const credit = computePrimeCreditSummary({
    balances: ledger.collateralBalances!,
    borrowedUsdc: 0,
    marks,
  });
  return credit.assets.filter((a) => a.asset !== "USDC").reduce((s, a) => s + a.marginWeightUsd, 0);
}

/** Collateral that backs perp margin: own USDC (cash - debt) + weighted non-USDC collateral. */
export function marginCollateralUsd(ledger: StoredUserLedger, marks: Marks): number {
  ensureCreditFields(ledger);
  const cashNetOfDebt = ledger.collateralUsd - (ledger.borrowedUsdc ?? 0);
  return Number((cashNetOfDebt + nonUsdcCollateralWeightUsd(ledger, marks)).toFixed(2));
}

export function primeMargin(ledger: StoredUserLedger, marks: Marks) {
  return computeMarginSummary(marginCollateralUsd(ledger, marks), ledger.realizedPnlUsd, ledger.positions, marks);
}

export function primeCredit(ledger: StoredUserLedger, marks: Marks): PrimeCreditSummary {
  ensureCreditFields(ledger);
  const margin = primeMargin(ledger, marks);
  return computePrimeCreditSummary({
    balances: ledger.collateralBalances!,
    borrowedUsdc: ledger.borrowedUsdc!,
    marks,
    usedPerpMarginUsd: margin.unifiedInitialMarginUsd,
  });
}
