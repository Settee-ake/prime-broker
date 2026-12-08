import test from "node:test";
import assert from "node:assert/strict";
import {
  computeBorrowAprPct,
  computePrimeCreditSummary,
  createDefaultCollateralBalances,
} from "./credit.js";

test("Multi-collateral JitoSOL + USDC applies 85% LTV haircut and accrues staking yield", () => {
  const balances = createDefaultCollateralBalances(10_000);
  // 25 JitoSOL @ (100 * 1.145) = $2,862.50 market value -> 85% LTV = $2,433.13 margin weight
  const summary = computePrimeCreditSummary({
    balances,
    borrowedUsdc: 0,
    marks: { SOL: 100, BTC: 90_000, ETH: 3_000 },
  });

  const jito = summary.assets.find((a) => a.asset === "JitoSOL")!;
  assert.equal(jito.amount, 25);
  assert.equal(jito.marketValueUsd, 2862.5);
  assert.equal(jito.marginWeightUsd, 2433.13);
  assert.equal(summary.weightedCollateralUsd, 12433.13);
  assert.ok(summary.annualCollateralYieldUsd > 700); // 5.2% USDC + 7.85% JitoSOL
  assert.ok(summary.availableCreditUsd > 9900);
});

test("Prime Credit borrow/repay respects credit limit and kinked borrow APR curve", () => {
  assert.equal(computeBorrowAprPct(0), 4.5);
  assert.equal(computeBorrowAprPct(0.5), 8.5);
  assert.ok(computeBorrowAprPct(0.9) > 15);

  const balances = createDefaultCollateralBalances(10_000);
  balances.JitoSOL = 0;
  const summary = computePrimeCreditSummary({
    balances,
    borrowedUsdc: 4_000,
    marks: { SOL: 100 },
  });

  assert.equal(summary.maxBorrowableUsdc, 8_000);
  assert.equal(summary.availableCreditUsd, 4_000);
  assert.equal(summary.creditUtilizationPct, 50);
  assert.equal(summary.netCollateralUsd, 6_000);
});
