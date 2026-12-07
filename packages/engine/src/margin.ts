import {
  type CrossVenuePosition,
  type MarginSummary,
  type MarketSymbol,
  MARKET_IDS,
  SUPPORTED_MARKETS,
} from "./types.js";

/** Mirrors `programs/prime-vault/src/margin.rs` parameters */
export const MARGIN_CONFIG = {
  initialMarginBps: 1000,     // 10% (10x leverage)
  maintenanceMarginBps: 500,  // 5%
  hedgeBasisBufferBps: 150,   // 1.5% on offsetting cross-venue hedged legs
};

export function createEmptyPositions(): Record<MarketSymbol, CrossVenuePosition> {
  return Object.fromEntries(
    SUPPORTED_MARKETS.map((symbol) => [
      symbol,
      {
        symbol,
        marketId: MARKET_IDS[symbol],
        phoenixBase: 0,
        pacificaBase: 0,
        phoenixEntry: 0,
        pacificaEntry: 0,
        markPrice: 0,
        netBase: 0,
        hedgedBase: 0,
        unrealizedPnlUsd: 0,
      },
    ])
  ) as Record<MarketSymbol, CrossVenuePosition>;
}

/**
 * Exact TypeScript mirror of the on-chain Solana `compute_margin_summary` function.
 */
export function computeMarginSummary(
  collateralUsd: number,
  realizedPnlUsd: number,
  positions: Record<MarketSymbol, CrossVenuePosition>,
  marks: Partial<Record<MarketSymbol, number>>
): MarginSummary {
  let unrealizedPnlUsd = 0;
  let grossNotionalUsd = 0;
  let netNotionalUsd = 0;
  let hedgedNotionalUsd = 0;

  for (const symbol of SUPPORTED_MARKETS) {
    const pos = positions[symbol];
    const mark = marks[symbol] ?? pos.markPrice;
    pos.markPrice = mark;

    const phxNotional = pos.phoenixBase * mark;
    const pacNotional = pos.pacificaBase * mark;

    const phxUpnl =
      pos.phoenixBase !== 0 ? pos.phoenixBase * (mark - pos.phoenixEntry) : 0;
    const pacUpnl =
      pos.pacificaBase !== 0 ? pos.pacificaBase * (mark - pos.pacificaEntry) : 0;

    pos.netBase = pos.phoenixBase + pos.pacificaBase;
    const gross = Math.abs(phxNotional) + Math.abs(pacNotional);
    const net = Math.abs(phxNotional + pacNotional);
    const hedged = (gross - net) / 2;
    pos.hedgedBase = mark > 0 ? hedged / mark : 0;
    pos.unrealizedPnlUsd = phxUpnl + pacUpnl;

    unrealizedPnlUsd += pos.unrealizedPnlUsd;
    grossNotionalUsd += gross;
    netNotionalUsd += net;
    hedgedNotionalUsd += hedged;
  }

  const imRate = MARGIN_CONFIG.initialMarginBps / 10_000;
  const mmRate = MARGIN_CONFIG.maintenanceMarginBps / 10_000;
  const basisRate = MARGIN_CONFIG.hedgeBasisBufferBps / 10_000;

  const isolatedInitialMarginUsd = grossNotionalUsd * imRate;
  const unifiedInitialMarginUsd =
    netNotionalUsd * imRate + hedgedNotionalUsd * basisRate;
  const unifiedMaintenanceMarginUsd =
    netNotionalUsd * mmRate + hedgedNotionalUsd * (basisRate / 2);

  const equityUsd = collateralUsd + unrealizedPnlUsd;
  const freeCollateralUsd = equityUsd - unifiedInitialMarginUsd;
  const capitalSavedUsd = Math.max(
    0,
    isolatedInitialMarginUsd - unifiedInitialMarginUsd
  );
  const capitalSavedPct =
    isolatedInitialMarginUsd > 0
      ? (capitalSavedUsd / isolatedInitialMarginUsd) * 100
      : 0;
  const marginUtilizationPct =
    equityUsd > 0 ? (unifiedInitialMarginUsd / equityUsd) * 100 : 0;

  return {
    collateralUsd,
    realizedPnlUsd,
    unrealizedPnlUsd,
    equityUsd,
    grossNotionalUsd,
    netNotionalUsd,
    hedgedNotionalUsd,
    isolatedInitialMarginUsd,
    unifiedInitialMarginUsd,
    unifiedMaintenanceMarginUsd,
    freeCollateralUsd,
    capitalSavedUsd,
    capitalSavedPct,
    marginUtilizationPct,
    isLiquidatable: equityUsd < unifiedMaintenanceMarginUsd && grossNotionalUsd > 0,
  };
}
