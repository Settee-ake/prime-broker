import type { MarketSymbol } from "./types.js";

export type CollateralAsset = "USDC" | "JitoSOL" | "SOL" | "BTC" | "ETH";

export interface CollateralAssetConfig {
  asset: CollateralAsset;
  name: string;
  ltvPct: number; // e.g. 85 = 85% margin weight (15% haircut)
  haircutPct: number;
  nativeYieldAprPct: number; // e.g. JitoSOL staking APY
  mintLabel: string;
  accent: string;
  priceSource: MarketSymbol | "USD";
  priceMultiplier?: number; // JitoSOL trades at ~1.14x SOL
}

export const COLLATERAL_CONFIGS: Record<CollateralAsset, CollateralAssetConfig> = {
  USDC: {
    asset: "USDC",
    name: "USD Coin",
    ltvPct: 100,
    haircutPct: 0,
    nativeYieldAprPct: 5.2,
    mintLabel: "EPjFWd…TDt1v",
    accent: "#2775CA",
    priceSource: "USD",
  },
  JitoSOL: {
    asset: "JitoSOL",
    name: "Jito Staked SOL",
    ltvPct: 85,
    haircutPct: 15,
    nativeYieldAprPct: 7.85,
    mintLabel: "J1toso…j4d7",
    accent: "#00C278",
    priceSource: "SOL",
    priceMultiplier: 1.145,
  },
  SOL: {
    asset: "SOL",
    name: "Solana",
    ltvPct: 80,
    haircutPct: 20,
    nativeYieldAprPct: 0,
    mintLabel: "So1111…1112",
    accent: "#9945FF",
    priceSource: "SOL",
  },
  BTC: {
    asset: "BTC",
    name: "Wrapped Bitcoin",
    ltvPct: 85,
    haircutPct: 15,
    nativeYieldAprPct: 0,
    mintLabel: "3NZ9JMV…8B9A",
    accent: "#F7931A",
    priceSource: "BTC",
  },
  ETH: {
    asset: "ETH",
    name: "Wrapped Ether",
    ltvPct: 85,
    haircutPct: 15,
    nativeYieldAprPct: 3.1,
    mintLabel: "7vfCXTU…5B2c",
    accent: "#627EEA",
    priceSource: "ETH",
  },
};

export const COLLATERAL_ASSETS: CollateralAsset[] = ["USDC", "JitoSOL", "SOL", "BTC", "ETH"];

export type CollateralBalances = Record<CollateralAsset, number>;

export function createDefaultCollateralBalances(usdcUsd = 10_000): CollateralBalances {
  // Live mode never seeds anything: collateral only comes from on-chain deposits.
  const paper = process.env.PRIME_EXECUTION_MODE !== "live";
  return {
    USDC: usdcUsd,
    JitoSOL: paper ? 25 : 0, // Paper demo: pre-seeded JitoSOL to show multi-collateral margin
    SOL: 0,
    BTC: 0,
    ETH: 0,
  };
}

export interface CollateralPositionView {
  asset: CollateralAsset;
  name: string;
  amount: number;
  markPriceUsd: number;
  marketValueUsd: number;
  ltvPct: number;
  haircutPct: number;
  marginWeightUsd: number;
  nativeYieldAprPct: number;
  annualYieldUsd: number;
  accent: string;
  mintLabel: string;
}

export interface PrimeCreditSummary {
  assets: CollateralPositionView[];
  totalCollateralMarketUsd: number;
  weightedCollateralUsd: number;
  borrowedUsdc: number;
  netCollateralUsd: number;
  maxBorrowableUsdc: number;
  availableCreditUsd: number;
  creditUtilizationPct: number;
  borrowAprPct: number;
  blendedCollateralYieldAprPct: number;
  netCarryAprPct: number;
  annualCollateralYieldUsd: number;
  annualBorrowCostUsd: number;
  poolTotalLiquidityUsd: number;
}

const POOL_TOTAL_LIQUIDITY_USD = 2_500_000;

export function resolveCollateralPrice(
  asset: CollateralAsset,
  marks: Partial<Record<MarketSymbol, number>>
): number {
  const cfg = COLLATERAL_CONFIGS[asset];
  if (cfg.priceSource === "USD") return 1;
  const fallbacks: Record<string, number> = { SOL: 150, BTC: 90_000, ETH: 3_000 };
  const base = marks[cfg.priceSource] ?? fallbacks[cfg.priceSource] ?? 100;
  return Number((base * (cfg.priceMultiplier ?? 1)).toFixed(4));
}

/**
 * Dynamic kinked borrow interest rate model (Solana institutional credit curve):
 * - 0%..80% utilization: 4.5% base + 8% slope
 * - >80% utilization: steep jump to incentivize repayments
 */
export function computeBorrowAprPct(utilizationRatio: number): number {
  const u = Math.max(0, Math.min(1, utilizationRatio));
  if (u <= 0.8) {
    return Number((4.5 + u * 8.0).toFixed(2));
  }
  return Number((4.5 + 0.8 * 8.0 + (u - 0.8) * 65.0).toFixed(2));
}

export function computePrimeCreditSummary(params: {
  balances: CollateralBalances;
  borrowedUsdc: number;
  marks: Partial<Record<MarketSymbol, number>>;
  usedPerpMarginUsd?: number;
}): PrimeCreditSummary {
  const usedPerpMarginUsd = Math.max(0, params.usedPerpMarginUsd ?? 0);
  const assets: CollateralPositionView[] = COLLATERAL_ASSETS.map((asset) => {
    const cfg = COLLATERAL_CONFIGS[asset];
    const amount = Math.max(0, params.balances[asset] ?? 0);
    const markPriceUsd = resolveCollateralPrice(asset, params.marks);
    const marketValueUsd = Number((amount * markPriceUsd).toFixed(2));
    const marginWeightUsd = Number(((marketValueUsd * cfg.ltvPct) / 100).toFixed(2));
    const annualYieldUsd = Number(((marketValueUsd * cfg.nativeYieldAprPct) / 100).toFixed(2));
    return {
      asset,
      name: cfg.name,
      amount,
      markPriceUsd,
      marketValueUsd,
      ltvPct: cfg.ltvPct,
      haircutPct: cfg.haircutPct,
      marginWeightUsd,
      nativeYieldAprPct: cfg.nativeYieldAprPct,
      annualYieldUsd,
      accent: cfg.accent,
      mintLabel: cfg.mintLabel,
    };
  });

  const totalCollateralMarketUsd = Number(
    assets.reduce((s, a) => s + a.marketValueUsd, 0).toFixed(2)
  );
  const weightedCollateralUsd = Number(
    assets.reduce((s, a) => s + a.marginWeightUsd, 0).toFixed(2)
  );
  const borrowedUsdc = Number(Math.max(0, params.borrowedUsdc).toFixed(2));
  const netCollateralUsd = Number((weightedCollateralUsd - borrowedUsdc).toFixed(2));

  // Borrow limit: up to 80% of weighted collateral minus active perp margin requirement
  const maxBorrowableUsdc = Number(
    Math.max(0, weightedCollateralUsd * 0.8 - usedPerpMarginUsd).toFixed(2)
  );
  const availableCreditUsd = Number(Math.max(0, maxBorrowableUsdc - borrowedUsdc).toFixed(2));
  const creditUtilizationPct =
    maxBorrowableUsdc > 0 ? Number(((borrowedUsdc / maxBorrowableUsdc) * 100).toFixed(2)) : 0;

  // Pool utilization blends baseline institutional demand (32%) + user borrow
  const poolUtil = Math.min(0.98, 0.32 + borrowedUsdc / POOL_TOTAL_LIQUIDITY_USD);
  const borrowAprPct = computeBorrowAprPct(poolUtil);

  const annualCollateralYieldUsd = Number(
    assets.reduce((s, a) => s + a.annualYieldUsd, 0).toFixed(2)
  );
  const annualBorrowCostUsd = Number(((borrowedUsdc * borrowAprPct) / 100).toFixed(2));
  const blendedCollateralYieldAprPct =
    totalCollateralMarketUsd > 0
      ? Number(((annualCollateralYieldUsd / totalCollateralMarketUsd) * 100).toFixed(2))
      : 0;
  const netCarryAprPct =
    totalCollateralMarketUsd > 0
      ? Number(
          (((annualCollateralYieldUsd - annualBorrowCostUsd) / totalCollateralMarketUsd) * 100).toFixed(2)
        )
      : 0;

  return {
    assets,
    totalCollateralMarketUsd,
    weightedCollateralUsd,
    borrowedUsdc,
    netCollateralUsd,
    maxBorrowableUsdc,
    availableCreditUsd,
    creditUtilizationPct,
    borrowAprPct,
    blendedCollateralYieldAprPct,
    netCarryAprPct,
    annualCollateralYieldUsd,
    annualBorrowCostUsd,
    poolTotalLiquidityUsd: POOL_TOTAL_LIQUIDITY_USD,
  };
}
