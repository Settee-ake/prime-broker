export type VenueId = "phoenix" | "pacifica";
export type Side = "buy" | "sell";
export type MarketSymbol =
  | "SOL"
  | "BTC"
  | "ETH"
  | "HYPE"
  | "SUI"
  | "AAVE"
  | "DOGE"
  | "XRP";

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StressTestResult {
  shockPct: number;
  unified: {
    equityUsd: number;
    maintenanceMarginUsd: number;
    freeCollateralUsd: number;
    liquidated: boolean;
  };
  isolated: {
    phoenixEquityUsd: number;
    phoenixMmUsd: number;
    phoenixLiquidated: boolean;
    pacificaEquityUsd: number;
    pacificaMmUsd: number;
    pacificaLiquidated: boolean;
    anyLiquidated: boolean;
  };
}

export interface OrderbookLevel {
  price: number;
  size: number;
  venue: VenueId;
  effectivePrice: number;
  orders?: number;
}

export interface VenueBookSnapshot {
  venue: VenueId;
  symbol: MarketSymbol;
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  slotOrSeq: number | null;
  latencyMs: number;
  updatedAt: number;
  healthy: boolean;
  error?: string;
}

export interface UnifiedBook {
  symbol: MarketSymbol;
  bids: OrderbookLevel[];
  asks: OrderbookLevel[];
  bestBid: OrderbookLevel | null;
  bestAsk: OrderbookLevel | null;
  midPrice: number;
  spreadUsd: number;
  spreadBps: number;
  arbEdgeBps: number;
  venues: Record<VenueId, VenueBookSnapshot>;
  updatedAt: number;
}

export interface RouteLeg {
  venue: VenueId;
  side: Side;
  size: number;
  notionalUsd: number;
  avgRawPrice: number;
  avgEffectivePrice: number;
  feeBps: number;
  feeUsd: number;
  sharePct: number;
  executionPath: "solana-pinocchio-cpi" | "pacifica-agent-key-omnibus";
}

export interface VenueComparison {
  venue: VenueId;
  fillable: boolean;
  avgEffectivePrice: number | null;
  slippageBps: number | null;
}

export interface RoutePlan {
  symbol: MarketSymbol;
  side: Side;
  requestedSize: number;
  filledSize: number;
  legs: RouteLeg[];
  avgRawPrice: number;
  avgEffectivePrice: number;
  totalNotionalUsd: number;
  totalFeeUsd: number;
  midPrice: number;
  slippageBps: number;
  singleVenue: Record<VenueId, VenueComparison>;
  savingsVsBestSingleBps: number;
  savingsVsBestSingleUsd: number;
}

export interface CrossVenuePosition {
  symbol: MarketSymbol;
  marketId: number;
  phoenixBase: number;
  pacificaBase: number;
  phoenixEntry: number;
  pacificaEntry: number;
  markPrice: number;
  netBase: number;
  hedgedBase: number;
  unrealizedPnlUsd: number;
}

export interface MarginSummary {
  collateralUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  equityUsd: number;
  grossNotionalUsd: number;
  netNotionalUsd: number;
  hedgedNotionalUsd: number;
  isolatedInitialMarginUsd: number;
  unifiedInitialMarginUsd: number;
  unifiedMaintenanceMarginUsd: number;
  freeCollateralUsd: number;
  capitalSavedUsd: number;
  capitalSavedPct: number;
  marginUtilizationPct: number;
  isLiquidatable: boolean;
}

export interface FundingArbOpportunity {
  symbol: string;
  phoenixMark: number;
  pacificaMark: number;
  markSpreadBps: number;
  phoenixHourlyPct: number;
  phoenixAprPct: number;
  pacificaHourlyPct: number;
  pacificaAprPct: number;
  spreadAprPct: number;
  longVenue: VenueId;
  shortVenue: VenueId;
  isolatedRoeAprPct: number;
  unifiedPrimeRoeAprPct: number;
  capitalEfficiencyMultiplier: number;
  pacificaVolume24hUsd: number;
  phoenixOpenInterestBase: number;
  timestampMs: number;
}

export interface ExecutionReceipt {
  id: string;
  timestamp: number;
  type: "sor-trade" | "cross-venue-hedge" | "deposit" | "withdraw";
  symbol?: MarketSymbol;
  summary: string;
  legs: RouteLeg[];
  solanaTx?: {
    signature: string;
    slot: number;
    explorerUrl: string;
    programId: string;
    pda: string;
    cluster: string;
  };
  phoenixCpiInstruction?: {
    programId: string;
    discriminator: string;
    pdaAuthoritySeed: string;
    hawkeyeMarginVerified: boolean;
  };
  pacificaAttestation?: {
    nonce: number;
    agentSigned: boolean;
    network: "mainnet" | "testnet";
    liveMode?: "live_testnet" | "simulated_book";
    orderId?: string;
  };
}

export interface PrimeAccountState {
  owner: string;
  programId: string;
  vaultPda: string;
  marginPda: string;
  phoenixAuthorityPda: string;
  solanaConnected: boolean;
  solanaCluster: string;
  collateralUsd: number;
  realizedPnlUsd: number;
  pacificaNonce: number;
  positions: Record<MarketSymbol, CrossVenuePosition>;
  margin: MarginSummary;
  recentReceipts: ExecutionReceipt[];
}
